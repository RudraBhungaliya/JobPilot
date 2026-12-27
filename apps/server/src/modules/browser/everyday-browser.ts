import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import type { Browser, BrowserContext, Page } from "playwright";
import type { ProfileWindow } from "./browser-profile.js";

export type BrowserName = "Brave" | "Chrome" | "Edge";

/** The browser asks the candidate whether JobPilot may connect. */
const CONSENT_MS = 60_000;

const DATA: Record<BrowserName, { darwin: string; win32: string; linux: string; scheme: string }> = {
    Brave: { darwin: "BraveSoftware/Brave-Browser", win32: "BraveSoftware/Brave-Browser/User Data", linux: "BraveSoftware/Brave-Browser", scheme: "brave" },
    Chrome: { darwin: "Google/Chrome", win32: "Google/Chrome/User Data", linux: "google-chrome", scheme: "chrome" },
    Edge: { darwin: "Microsoft Edge", win32: "Microsoft/Edge/User Data", linux: "microsoft-edge", scheme: "edge" },
};

function dataDirectory(name: BrowserName): string {
    const data = DATA[name];
    if (process.platform === "darwin") return path.join(homedir(), "Library/Application Support", data.darwin);
    if (process.platform === "win32") return path.join(process.env.LOCALAPPDATA ?? path.join(homedir(), "AppData/Local"), data.win32);
    return path.join(process.env.XDG_CONFIG_HOME ?? path.join(homedir(), ".config"), data.linux);
}

/**
 * The browser that JobPilot is open in, from its `Sec-CH-UA` header. Browsers
 * send it to https and localhost only, and Safari and Firefox never do.
 */
export function browserFrom(brands: string | undefined): BrowserName | undefined {
    if (!brands) return undefined;
    if (brands.includes('"Brave"')) return "Brave";
    if (brands.includes('"Microsoft Edge"')) return "Edge";
    if (brands.includes('"Google Chrome"')) return "Chrome";
    return undefined;
}

export class EverydayBrowserError extends Error {}

const decoded = (text: string) => { try { return decodeURIComponent(text); } catch { return text; } };

/**
 * Whether a tab shows this very job, its form, or the sign-in page that leads
 * back to it. Another job of the same employer does not count: JobPilot would
 * fill in the wrong application. When in doubt, it is not the same.
 */
export function showsJob(tabUrl: string, jobUrl: string): boolean {
    let tab: URL;
    let job: URL;
    try {
        tab = new URL(tabUrl);
        job = new URL(jobUrl);
    } catch {
        return false;
    }
    // Employers share "myworkdayjobs.com", so the whole host has to match.
    if (!/^https?:$/.test(tab.protocol) || tab.host !== job.host) return false;
    const segments = job.pathname.split("/").filter(Boolean).map(decoded);
    while (/^(apply|application)$/i.test(segments.at(-1) ?? "")) segments.pop();
    const name = segments.at(-1) ?? "";
    // Sign-in pages carry the address of the job in their query.
    const parts = decoded(tab.pathname + tab.search).split(/[/?&#=]/);
    if (/\d/.test(name)) return parts.includes(name);
    // The job is named by the query, such as "?gh_jid=123".
    const ids = [...job.searchParams].filter(([key, value]) => /\d/.test(value) && !/^utm_|src|source|ref/i.test(key));
    if (ids.length > 0) return ids.every(([key, value]) => tab.searchParams.get(key) === value);
    return segments.length > 0 && tab.pathname.replace(/\/$/, "") === job.pathname.replace(/\/$/, "");
}

/**
 * Opens tabs in the browser that the candidate already uses, where they are
 * signed in to Google. They have to allow it in that browser. JobPilot keeps to
 * the tabs that it opened and the one that already shows the job, and lets go
 * of the browser when those are done.
 */
export class EverydayBrowsers {
    private readonly connections = new Map<BrowserName, Promise<Browser>>();
    private readonly users = new Map<Promise<Browser>, number>();

    constructor(private readonly directoryOf: (name: BrowserName) => string = dataDirectory) {}

    /** Continues in the tab that shows `jobUrl`, if there is one, or else in a new tab. */
    async openWindow(name: BrowserName, jobUrl?: string): Promise<ProfileWindow> {
        return (await this.open(name, jobUrl, true))!;
    }

    /** Only the tab that the candidate has open for this job; `null` when there is none. */
    async adoptTab(name: BrowserName, jobUrl: string): Promise<ProfileWindow | null> {
        return this.open(name, jobUrl, false);
    }

    private async open(name: BrowserName, jobUrl: string | undefined, orNew: boolean): Promise<ProfileWindow | null> {
        const connection = this.connect(name);
        this.users.set(connection, (this.users.get(connection) ?? 0) + 1);
        const tabs: Page[] = [];
        const pages = () => tabs.filter((tab) => !tab.isClosed());
        let closed = false;
        let adopted: Page | undefined;
        const close = async () => {
            if (closed) return;
            closed = true;
            // What the candidate opened stays open, and so does what came out of it.
            if (!adopted) await Promise.all(pages().map((tab) => tab.close().catch(() => {})));
            await this.release(name, connection);
        };
        try {
            const context = (await connection).contexts()[0];
            if (!context) throw new EverydayBrowserError(`${name} has no window open. Open one and try again.`);
            const follow = (tab: Page) => {
                tabs.push(tab);
                tab.on("popup", follow);
            };
            adopted = jobUrl ? context.pages().findLast((tab) => showsJob(tab.url(), jobUrl)) : undefined;
            if (!adopted && !orNew) {
                await close();
                return null;
            }
            const page = adopted ?? await context.newPage();
            follow(page);
            return { context, page, pages, close, everyday: true, adopted: adopted !== undefined };
        } catch (error) {
            await close();
            throw error;
        }
    }

    private connect(name: BrowserName): Promise<Browser> {
        const running = this.connections.get(name);
        if (running) return running;
        const forget = () => { if (this.connections.get(name) === connecting) this.connections.delete(name); };
        const connecting = this.attach(name).then((browser) => {
            browser.on("disconnected", forget);
            return browser;
        });
        this.connections.set(name, connecting);
        connecting.catch(forget);
        return connecting;
    }

    private async attach(name: BrowserName): Promise<Browser> {
        const setup = `JobPilot may not open tabs in ${name} yet. Open ${DATA[name].scheme}://inspect/#remote-debugging in a new tab, turn on "Allow remote debugging for this browser instance", then try again and choose Allow when ${name} asks.`;
        // Written by the browser while the candidate allows connections.
        const [port, address] = (await readFile(path.join(this.directoryOf(name), "DevToolsActivePort"), "utf8").catch(() => "")).split("\n").map((line) => line.trim());
        if (!/^\d+$/.test(port ?? "") || !address?.startsWith("/devtools/")) throw new EverydayBrowserError(setup);
        const { chromium } = await import("playwright");
        let browser: Browser;
        try {
            browser = await chromium.connectOverCDP(`ws://127.0.0.1:${port}${address}`, { noDefaults: true, isLocal: true, timeout: CONSENT_MS });
        } catch (error) {
            // The file stays behind when the browser crashed.
            throw new EverydayBrowserError(/ECONNREFUSED/.test(String(error)) ? setup : `${name} did not let JobPilot connect. Try again and choose Allow when ${name} asks.`);
        }
        for (const context of browser.contexts()) this.leaveDialogsAlone(context);
        return browser;
    }

    /** Without a listener, Playwright would answer the dialogs of every tab, also the candidate's own. */
    private leaveDialogsAlone(context: BrowserContext): void {
        context.on("dialog", () => {});
    }

    private async release(name: BrowserName, connection: Promise<Browser>): Promise<void> {
        const left = (this.users.get(connection) ?? 1) - 1;
        if (left > 0) {
            this.users.set(connection, left);
            return;
        }
        this.users.delete(connection);
        if (this.connections.get(name) === connection) this.connections.delete(name);
        // Only disconnects: the browser was not started by JobPilot.
        await connection.then((browser) => browser.close()).catch(() => {});
    }
}

export default new EverydayBrowsers();
