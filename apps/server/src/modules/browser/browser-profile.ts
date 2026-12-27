import { mkdir } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import type { BrowserContext, Page } from "playwright";
import { getEnv } from "../../config/env.js";

export interface ProfileWindow {
    context: BrowserContext;
    page: Page;
    /** Only the tabs of this application; others may share the browser. */
    pages: () => Page[];
    close: () => Promise<void>;
    /** The candidate's own browser, which also holds sign-ins that are none of JobPilot's business. */
    everyday?: boolean;
    /** The candidate had this tab open already, so it is theirs to close. */
    adopted?: boolean;
}

interface OpenProfile {
    context: BrowserContext;
    /** The empty tab that the browser starts with. */
    blank?: Page;
}

export class ProfileInUseError extends Error {}

/**
 * A browser on this computer that remembers the candidate between sign-ins, so
 * "Continue with Google" offers the account they used before. It is JobPilot's
 * own profile, for when the candidate's everyday browser is not used.
 */
class BrowserProfiles {
    private readonly open = new Map<string, Promise<OpenProfile>>();
    private readonly users = new Map<string, number>();
    private readonly closing = new Map<string, Promise<void>>();

    async openWindow(userId: string): Promise<ProfileWindow> {
        this.users.set(userId, (this.users.get(userId) ?? 0) + 1);
        let released = false;
        const release = async () => {
            if (released) return;
            released = true;
            await this.release(userId);
        };
        try {
            const profile = await this.start(userId);
            const blank = profile.blank;
            profile.blank = undefined;
            const page = blank && !blank.isClosed() ? blank : await profile.context.newPage();
            const tabs: Page[] = [];
            const follow = (tab: Page) => {
                tabs.push(tab);
                tab.on("popup", follow);
            };
            follow(page);
            const pages = () => tabs.filter((tab) => !tab.isClosed());
            return {
                context: profile.context, page, pages,
                close: async () => {
                    // The last tabs are closed together with the browser, which also saves the profile.
                    if ((this.users.get(userId) ?? 0) > 1) await Promise.all(pages().map((tab) => tab.close().catch(() => {})));
                    await release();
                },
            };
        } catch (error) {
            await release();
            throw error;
        }
    }

    private start(userId: string): Promise<OpenProfile> {
        const running = this.open.get(userId);
        if (running) return running;
        const starting = (async () => {
            await this.closing.get(userId);
            const context = await this.launch(userId);
            context.on("close", () => { if (this.open.get(userId) === starting) this.open.delete(userId); });
            return { context, blank: context.pages()[0] };
        })();
        this.open.set(userId, starting);
        starting.catch(() => { if (this.open.get(userId) === starting) this.open.delete(userId); });
        return starting;
    }

    private async launch(userId: string): Promise<BrowserContext> {
        const directory = path.join(getEnv().BROWSER_PROFILE_DIR || path.join(homedir(), ".jobpilot", "browser"), userId);
        // It holds the candidate's sign-ins, so other people on this computer may not read it.
        await mkdir(directory, { recursive: true, mode: 0o700 });
        const { chromium } = await import("playwright");
        const test = getEnv().NODE_ENV === "test";
        const options = { headless: test, viewport: null, acceptDownloads: true };
        try {
            if (test) return await chromium.launchPersistentContext(directory, options);
            return await chromium.launchPersistentContext(directory, { ...options, channel: "chrome" }).catch((error) => {
                if (!/is not found|isn't installed|not installed/i.test(String(error))) throw error;
                // A profile belongs to one browser, so the bundled one gets its own.
                return chromium.launchPersistentContext(`${directory}-chromium`, options);
            });
        } catch (error) {
            if (/ProcessSingleton|existing browser session|already in use/i.test(String(error))) {
                throw new ProfileInUseError("A JobPilot sign-in window is still open. Close it and try again.");
            }
            throw error;
        }
    }

    private async release(userId: string): Promise<void> {
        const left = (this.users.get(userId) ?? 1) - 1;
        if (left > 0) {
            this.users.set(userId, left);
            return;
        }
        this.users.delete(userId);
        const profile = this.open.get(userId);
        if (!profile) return;
        this.open.delete(userId);
        const closing = profile.then(({ context }) => context.close()).catch(() => {});
        this.closing.set(userId, closing);
        await closing;
        if (this.closing.get(userId) === closing) this.closing.delete(userId);
    }
}

export default new BrowserProfiles();
