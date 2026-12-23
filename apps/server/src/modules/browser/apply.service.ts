import type { BrowserContext, Page } from "playwright";
import browserPool from "./browser.manager.js";
import browserSessions from "./browser-session.service.js";
import { getEnv } from "../../config/env.js";
import logger from "../../core/logger/logger.js";
import atsAdapterFactory from "../ats/adapters/adapter.factory.js";
import type { ATSExecutionContext, ATSExecutionResult } from "../ats/adapters/base.adapter.js";

interface OpenPage {
    context: BrowserContext;
    page: Page;
    /** A visible window that the candidate is using. */
    live: boolean;
    close: () => Promise<void>;
}

interface HeldPage extends OpenPage {
    userId: string;
    timer: NodeJS.Timeout;
}

/** A one-time code belongs to the page that asked for it, so that page stays open. */
const HOLD_FOR_CODE_MS = 10 * 60_000;
const HOLD_LIVE_MS = 30 * 60_000;

export class LiveBrowserUnavailableError extends Error {}

class ApplyService {
    private readonly held = new Map<string, HeldPage>();

    async applyWithAdapter(context: ATSExecutionContext): Promise<ATSExecutionResult> {
        const adapter = atsAdapterFactory.getAdapterForUrl(context.url);
        const id = context.applicationId ?? "";
        const reused = this.take(id);
        const open = reused ?? await this.openPage(context.userId, context.url);
        let hold = false;
        try {
            const result = await adapter.execute(open.page, { ...context, pageIsOpen: reused !== null });
            const waiting = result.status === "WAITING_FOR_USER";
            hold = waiting && (open.live || /2FA_OTP|EMAIL_VERIFICATION/.test(result.verificationType ?? ""));
            await browserSessions.save(context.userId, context.url, open.context)
                .catch((error) => logger.warn("Browser session could not be saved", { error: String(error).slice(0, 200) }));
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
        const acquired = await browserPool.acquire();
        try {
            const state = await browserSessions.load(userId, jobUrl);
            if (state) await acquired.context.setStorageState(state);
            const page = await acquired.context.newPage();
            return { context: acquired.context, page, live: false, close: () => acquired.release() };
        } catch (error) {
            await acquired.release();
            throw error;
        }
    }

    /**
     * Opens the employer's page in a visible window on this computer, so that
     * the candidate can sign in or solve a challenge. The application then
     * continues in the same window.
     */
    async openLiveBrowser(input: { userId: string; applicationId: string; jobUrl: string; url: string }): Promise<void> {
        if (!this.canOpenLiveBrowser()) throw new LiveBrowserUnavailableError("A browser window can only be opened when JobPilot runs on your own computer.");
        const existing = this.held.get(input.applicationId);
        if (existing?.live) {
            await existing.page.bringToFront();
            return;
        }
        const { chromium } = await import("playwright");
        const browser = await chromium.launch({ headless: getEnv().NODE_ENV === "test" });
        try {
            const context = await browser.newContext({ storageState: await browserSessions.load(input.userId, input.jobUrl) ?? undefined, viewport: null });
            const page = await context.newPage();
            await page.goto(input.url, { waitUntil: "domcontentloaded", timeout: 45_000 });
            const headless = this.take(input.applicationId);
            await headless?.close();
            await this.hold(input.applicationId, input.userId, { context, page, live: true, close: () => browser.close() });
            browser.on("disconnected", () => {
                if (this.held.get(input.applicationId)?.context === context) this.take(input.applicationId);
            });
        } catch (error) {
            await browser.close();
            throw error;
        }
    }

    canOpenLiveBrowser(): boolean {
        return getEnv().NODE_ENV !== "production";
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
        const page = held.context.pages().at(-1);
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
        }, open.live ? HOLD_LIVE_MS : HOLD_FOR_CODE_MS);
        timer.unref();
        this.held.set(applicationId, { ...open, userId, timer });
    }

    async closeHeld(): Promise<void> {
        await Promise.all([...this.held.keys()].map((id) => this.take(id)?.close().catch(() => {})));
    }
}

export const applyService = new ApplyService();
export default applyService;
