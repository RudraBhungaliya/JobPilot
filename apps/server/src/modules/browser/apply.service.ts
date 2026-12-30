import type { BrowserContext, Page } from "playwright";
import browserPool from "./browser.manager.js";
import browserSessions, { siteOf } from "./browser-session.service.js";
import browserProfiles, { ProfileInUseError } from "./browser-profile.js";
import everydayBrowsers, { EverydayBrowserError, type BrowserName } from "./everyday-browser.js";
import { REMOTE_VIEWPORT, capture, keepOutOfPrivateNetwork, perform, type FocusedField, type RemoteInput } from "./remote-browser.js";
import { getEnv } from "../../config/env.js";
import { findFormRoot } from "./form/form-scanner.js";
import { readSignInState, type SignInState } from "./form/page-state.js";
import formTool from "../agent/tools/form.tool.js";
import logger from "../../core/logger/logger.js";
import atsAdapterFactory from "../ats/adapters/adapter.factory.js";
import type { ATSExecutionContext, ATSExecutionResult } from "../ats/adapters/base.adapter.js";

interface OpenPage {
    context: BrowserContext;
    page: Page;
    /** The tabs that belong to this application, oldest first. */
    pages: () => Page[];
    /** A visible window that the candidate is using. */
    live: boolean;
    /** A tab in the candidate's own browser. */
    everyday?: boolean;
    openedAt: Date;
    close: () => Promise<void>;
}

type LiveWindow = Pick<OpenPage, "context" | "page" | "pages" | "close" | "everyday"> & { adopted?: boolean };

interface HeldPage extends OpenPage {
    userId: string;
    timer: NodeJS.Timeout;
}

/** A one-time code belongs to the page that asked for it, and an approval to the form that was filled in, so that page stays open. */
const HOLD_PAGE_MS = 10 * 60_000;
const HOLD_LIVE_MS = 30 * 60_000;
/** After the last thing that the candidate did in a window on the server. */
const HOLD_REMOTE_MS = 15 * 60_000;
const SIGN_IN_POLL_MS = 1_000;

export class LiveBrowserUnavailableError extends Error {
    /** `canUseSeparateWindow`: only the candidate's own browser is not available. */
    constructor(message: string, readonly canUseSeparateWindow = false) { super(message); }
}

class ApplyService {
    private readonly held = new Map<string, HeldPage>();
    /** Windows that are starting and not held yet. */
    private opening = 0;

    async applyWithAdapter(context: ATSExecutionContext): Promise<ATSExecutionResult> {
        const adapter = atsAdapterFactory.getAdapterForUrl(context.url);
        const id = context.applicationId ?? "";
        const reused = this.take(id);
        const open = reused ?? await this.openPage(context.userId, context.url);
        let hold = false;
        try {
            const result = await adapter.execute(open.page, { ...context, pageIsOpen: reused !== null });
            const waiting = result.status === "WAITING_FOR_USER";
            hold = waiting && (open.live || /2FA_OTP|EMAIL_VERIFICATION|SUBMISSION_APPROVAL/.test(result.verificationType ?? ""));
            // A filled field behind the sign-in shows that the session has an account.
            const saved = result.stop === "sign_in"
                ? browserSessions.invalidate(context.userId, context.url, open.live ? new Date() : open.openedAt)
                : browserSessions.save(context.userId, context.url, open, (result.metadata?.filledCount ?? 0) > 0 ? true : undefined);
            await saved
                .catch((error) => logger.warn("Browser session could not be updated", { error: String(error).slice(0, 200) }));
            return result;
        } catch (error) {
            hold = open.live;
            throw error;
        } finally {
            if (hold) await this.hold(id, context.userId, open);
            else await open.close();
        }
    }

    private async openPage(userId: string, jobUrl: string): Promise<OpenPage> {
        const openedAt = new Date();
        const acquired = await browserPool.acquire();
        try {
            const state = await browserSessions.load(userId, jobUrl);
            if (state) await acquired.context.setStorageState(state);
            const page = await acquired.context.newPage();
            return { context: acquired.context, page, pages: () => acquired.context.pages(), live: false, openedAt, close: () => acquired.release() };
        } catch (error) {
            await acquired.release();
            throw error;
        }
    }

    /**
     * Opens the employer's page for the candidate, so that they can sign in or
     * solve a challenge: in a window on this computer, or shown inside JobPilot
     * when it runs on a server. The application then continues on the same page.
     * `browser` is the one that JobPilot is open in; without it, a separate
     * window is opened. A tab that already shows the job is used as it is.
     */
    async openLiveBrowser(input: { userId: string; applicationId: string; jobUrl: string; url: string; signIn?: boolean; browser?: BrowserName }): Promise<{ adopted: boolean }> {
        const existing = this.held.get(input.applicationId);
        if (existing?.live) {
            const current = existing.pages().at(-1);
            if (current) {
                await current.bringToFront();
                return { adopted: true };
            }
            // On a Mac the browser keeps running after its last window is closed.
            this.take(input.applicationId);
        }
        const opened = this.isRemote() ? await this.openRemoteWindow(input) : await this.openLocalWindow(input);
        if (opened.adopted) await opened.page.bringToFront().catch(() => {});
        await this.useWindow(input, opened);
        return { adopted: opened.adopted === true };
    }

    /**
     * Takes over the tab in which the candidate signed in by themselves.
     * Returns whether there is a page to continue in.
     */
    async adoptOpenTab(input: { userId: string; applicationId: string; jobUrl: string; browser: BrowserName }): Promise<boolean> {
        if (this.isRemote()) return false;
        const existing = this.held.get(input.applicationId);
        if (existing?.live && existing.pages().length > 0) return true;
        const opened = await everydayBrowsers.adoptTab(input.browser, input.jobUrl).catch((error) => {
            throw error instanceof EverydayBrowserError ? new LiveBrowserUnavailableError(error.message, true) : error;
        });
        if (!opened) return false;
        await this.useWindow({ ...input, url: input.jobUrl, signIn: true }, opened);
        return true;
    }

    private async useWindow(input: { userId: string; applicationId: string; jobUrl: string; url: string; signIn?: boolean }, opened: LiveWindow): Promise<void> {
        const { context, pages, close, everyday } = opened;
        let page = opened.page;
        const openedAt = new Date();
        try {
            // Loading it again could lose what the candidate has done there.
            if (!opened.adopted) await page.goto(input.url, { waitUntil: "domcontentloaded", timeout: 45_000 });
            // The employer asks for the account only after "Apply", so go there right away.
            if (input.signIn) page = await formTool.openForm(page).catch(() => page);
            const headless = this.take(input.applicationId);
            await headless?.close();
            await this.hold(input.applicationId, input.userId, { context, page, pages, live: true, everyday, openedAt, close });
            context.on("close", () => {
                if (this.held.get(input.applicationId)?.pages === pages) this.take(input.applicationId);
            });
            if (input.signIn) this.watchSignIn(input, opened, await this.readState(page).catch(() => "unknown" as const) === "signed_out" || opened.adopted === true);
        } catch (error) {
            await close();
            throw error;
        }
    }

    /** Shown inside JobPilot. Nothing of it stays on the server except the employer's session. */
    private async openRemoteWindow(input: { userId: string; jobUrl: string }): Promise<LiveWindow> {
        await this.makeRoom(input.userId);
        const { chromium } = await import("playwright");
        this.opening++;
        const browser = await chromium.launch({ headless: true }).finally(() => { this.opening--; });
        try {
            const context = await browser.newContext({ storageState: await browserSessions.load(input.userId, input.jobUrl) ?? undefined, viewport: REMOTE_VIEWPORT, acceptDownloads: false });
            if (getEnv().NODE_ENV !== "test") await keepOutOfPrivateNetwork(context);
            return { context, page: await context.newPage(), pages: () => context.pages(), close: () => browser.close() };
        } catch (error) {
            await browser.close();
            throw error;
        }
    }

    /** On this computer: a tab in the candidate's own browser, or a window that remembers their Google account. */
    private async openLocalWindow(input: { userId: string; jobUrl: string; browser?: BrowserName }): Promise<LiveWindow> {
        if (input.browser) {
            // It has its own, newer sign-ins, so the saved session is not put into it.
            return everydayBrowsers.openWindow(input.browser, input.jobUrl).catch((error) => {
                throw error instanceof EverydayBrowserError ? new LiveBrowserUnavailableError(error.message, true) : error;
            });
        }
        const opened = await browserProfiles.openWindow(input.userId).catch((error) => {
            throw error instanceof ProfileInUseError ? new LiveBrowserUnavailableError(error.message) : error;
        });
        try {
            const state = await browserSessions.load(input.userId, input.jobUrl);
            if (state) await opened.context.addCookies(state.cookies);
            return opened;
        } catch (error) {
            await opened.close();
            throw error;
        }
    }

    /**
     * Keeps the session as soon as the candidate has signed in, so that it is
     * not lost when they close the window before continuing in JobPilot. The
     * application itself waits for the candidate to continue it.
     */
    private watchSignIn(input: { userId: string; applicationId: string; jobUrl: string }, opened: LiveWindow, wasSignedOut: boolean): void {
        const { pages } = opened;
        const isOpen = () => this.held.get(input.applicationId)?.pages === pages;
        const check = async (): Promise<boolean> => {
            const page = pages().at(-1);
            if (!page) {
                this.take(input.applicationId);
                return true;
            }
            const state = await this.readState(page);
            if (state === "signed_out") wasSignedOut = true;
            // Halfway through a single sign-on the page belongs to another site.
            if (state !== "signed_in" || !wasSignedOut || siteOf(page.url()) !== siteOf(input.jobUrl) || !isOpen()) return false;
            await browserSessions.save(input.userId, input.jobUrl, opened, true);
            return true;
        };
        const next = () => {
            setTimeout(() => {
                if (!isOpen()) return;
                // The page may be navigating; look again.
                void check().catch(() => false).then((done) => { if (!done) next(); });
            }, SIGN_IN_POLL_MS).unref();
        };
        next();
    }

    private readState(page: Page): Promise<SignInState> {
        return readSignInState(page, async () => (await findFormRoot(page)).fields.length);
    }

    /** What the candidate is told about the sign-in. Never contains the session itself. */
    async describeSignIn(input: { userId: string; applicationId: string; jobUrl: string }): Promise<{ domain: string; windowOpen: boolean; signedIn: boolean }> {
        const held = this.held.get(input.applicationId);
        return {
            domain: new URL(input.jobUrl).hostname.replace(/^www\./, ""),
            windowOpen: held?.live === true && held.pages().length > 0,
            signedIn: await browserSessions.isSignedIn(input.userId, input.jobUrl),
        };
    }

    /**
     * Whether JobPilot itself is signed in at the employer's site. A window that
     * the candidate has just used is checked, and its session kept at once.
     */
    async isSignedIn(input: { userId: string; applicationId: string; jobUrl: string }): Promise<boolean> {
        const held = this.held.get(input.applicationId);
        const page = held?.live ? held.pages().at(-1) : undefined;
        if (!held || !page) return browserSessions.isSignedIn(input.userId, input.jobUrl);
        await page.waitForLoadState("domcontentloaded", { timeout: 10_000 }).catch(() => {});
        const state = await this.readState(page);
        if (state === "signed_in") await browserSessions.save(input.userId, input.jobUrl, held, true);
        if (state === "signed_out") await browserSessions.invalidate(input.userId, input.jobUrl, new Date());
        return state === "signed_in";
    }

    /** On a server nobody sees a window, so the page is shown inside JobPilot. */
    isRemote(): boolean {
        return getEnv().NODE_ENV === "production" || getEnv().REMOTE_BROWSER;
    }

    /** One window per candidate, and no more than the server can carry. */
    private async makeRoom(userId: string): Promise<void> {
        for (const [id, held] of this.held) {
            if (held.live && held.userId === userId) await this.take(id)?.close();
        }
        const open = [...this.held.values()].filter((held) => held.live).length + this.opening;
        if (open >= getEnv().REMOTE_BROWSER_MAX) throw new LiveBrowserUnavailableError("Too many people are signing in right now. Please try again in a few minutes.");
    }

    /** The page that this candidate has open on the server. */
    private remotePage(userId: string, applicationId: string): Page | null {
        const held = this.held.get(applicationId);
        return held?.live && held.userId === userId && this.isRemote() ? held.pages().at(-1) ?? null : null;
    }

    async captureRemote(userId: string, applicationId: string): Promise<Buffer | null> {
        const page = this.remotePage(userId, applicationId);
        return page && capture(page);
    }

    /** `undefined` when the page is not open any more. */
    async performRemote(userId: string, applicationId: string, input: RemoteInput): Promise<FocusedField | undefined> {
        const page = this.remotePage(userId, applicationId);
        if (!page) return undefined;
        this.held.get(applicationId)?.timer.refresh();
        return perform(page, input);
    }

    async closeRemote(userId: string, applicationId: string): Promise<void> {
        if (this.remotePage(userId, applicationId)) await this.take(applicationId)?.close();
    }

    isHeld(applicationId: string): boolean {
        return this.held.has(applicationId);
    }

    private take(applicationId: string): HeldPage | null {
        const held = this.held.get(applicationId);
        if (!held) return null;
        clearTimeout(held.timer);
        this.held.delete(applicationId);
        // Signing in often opens or closes tabs; continue in the newest one.
        const page = held.pages().at(-1);
        if (!page) {
            void held.close().catch(() => {});
            return null;
        }
        return { ...held, page };
    }

    private async hold(applicationId: string, userId: string, open: OpenPage): Promise<void> {
        // Always leave a pooled browser free for other applications.
        const pooled = [...this.held.values()].filter((held) => !held.live).length;
        if (!applicationId || (!open.live && pooled >= getEnv().BROWSER_POOL_MAX - 1)) {
            await open.close();
            return;
        }
        const timer = setTimeout(() => {
            const expired = this.take(applicationId);
            void expired?.close().catch(() => {});
        }, !open.live ? HOLD_PAGE_MS : this.isRemote() ? HOLD_REMOTE_MS : HOLD_LIVE_MS);
        timer.unref();
        this.held.set(applicationId, { ...open, userId, timer });
    }

    async closeHeld(): Promise<void> {
        await Promise.all([...this.held.keys()].map((id) => this.take(id)?.close().catch(() => {})));
    }
}

export const applyService = new ApplyService();
export default applyService;
