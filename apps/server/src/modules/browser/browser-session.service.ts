import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";
import type { BrowserContext, Page } from "playwright";
import { prisma } from "@jobpilot/database";
import { getEnv } from "../../config/env.js";
import logger from "../../core/logger/logger.js";

export type StorageState = Awaited<ReturnType<BrowserContext["storageState"]>>;

const SESSION_DAYS = 14;

const GOOGLE = /(^|\.)(google(\.[a-z]{2,3}){1,2}|youtube\.com)$/i;

/** "careers.example.com" and "login.example.com" belong to the same site. */
export const siteOf = (url: string) => new URL(url).hostname.split(".").slice(-2).join(".");

/** "Continue with Google" also signs in to Google itself. That is the candidate's whole account, so it is never stored. */
export function withoutGoogle(state: StorageState, host: string): StorageState {
    if (GOOGLE.test(host)) return state;
    return {
        ...state,
        cookies: state.cookies.filter(({ domain }) => !GOOGLE.test(domain)),
        origins: state.origins.filter(({ origin }) => !GOOGLE.test(new URL(origin).hostname)),
    };
}

/**
 * What the employer's own pages can see, and nothing of the other sites that the
 * candidate is signed in to with their everyday browser.
 */
export async function stateOfSite(context: BrowserContext, jobUrl: string, pages: Page[]): Promise<StorageState> {
    const site = siteOf(jobUrl);
    const own = pages.filter((page) => /^https?:/.test(page.url()) && siteOf(page.url()) === site);
    const cookies = await context.cookies([jobUrl, ...own.map((page) => page.url())]);
    const origins = new Map<string, StorageState["origins"][number]>();
    for (const page of own) {
        const localStorage = await page.evaluate(() => Object.entries(window.localStorage).map(([name, value]) => ({ name, value: String(value) }))).catch(() => []);
        const { origin } = new URL(page.url());
        if (localStorage.length > 0) origins.set(origin, { origin, localStorage });
    }
    return { cookies, origins: [...origins.values()] };
}

/** Keeps candidates signed in at employers' sites between runs. */
class BrowserSessionService {
    private key(): Buffer {
        return Buffer.from(hkdfSync("sha256", getEnv().JWT_SECRET, "", "jobpilot-browser-session", 32));
    }

    private encrypt(text: string, context: string): string {
        const iv = randomBytes(12);
        const cipher = createCipheriv("aes-256-gcm", this.key(), iv).setAAD(Buffer.from(context));
        const data = Buffer.concat([cipher.update(text, "utf8"), cipher.final()]);
        return Buffer.concat([iv, cipher.getAuthTag(), data]).toString("base64");
    }

    private decrypt(value: string, context: string): string {
        const bytes = Buffer.from(value, "base64");
        const decipher = createDecipheriv("aes-256-gcm", this.key(), bytes.subarray(0, 12)).setAAD(Buffer.from(context));
        decipher.setAuthTag(bytes.subarray(12, 28));
        return Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString("utf8");
    }

    /** `signedIn` is left out when the run did not show whether there is an account. */
    async save(userId: string, jobUrl: string, { context, pages, everyday }: { context: BrowserContext; pages: () => Page[]; everyday?: boolean }, signedIn?: boolean): Promise<void> {
        const host = new URL(jobUrl).hostname;
        const state = withoutGoogle(everyday ? await stateOfSite(context, jobUrl, pages()) : await context.storageState({ indexedDB: true }), host);
        if (state.cookies.length === 0 && state.origins.length === 0) return;
        const data = {
            state: this.encrypt(JSON.stringify(state), `${userId}:${host}`),
            expiresAt: new Date(Date.now() + SESSION_DAYS * 86_400_000),
            ...(signedIn === undefined ? {} : { signedInAt: signedIn ? new Date() : null }),
        };
        await prisma.browserSession.upsert({ where: { userId_host: { userId, host } }, create: { userId, host, ...data }, update: data });
        await prisma.browserSession.deleteMany({ where: { expiresAt: { lt: new Date() } } });
    }

    /**
     * Forgets a session that the employer no longer accepts. One that was saved
     * after `openedAt` is kept: the candidate has signed in again meanwhile.
     */
    async invalidate(userId: string, jobUrl: string, openedAt: Date): Promise<void> {
        await prisma.browserSession.deleteMany({ where: { userId, host: new URL(jobUrl).hostname, updatedAt: { lte: openedAt } } });
    }

    async isSignedIn(userId: string, jobUrl: string): Promise<boolean> {
        const saved = await prisma.browserSession.findUnique({ where: { userId_host: { userId, host: new URL(jobUrl).hostname } } });
        return Boolean(saved?.signedInAt && saved.expiresAt > new Date());
    }

    async load(userId: string, jobUrl: string): Promise<StorageState | null> {
        const host = new URL(jobUrl).hostname;
        const saved = await prisma.browserSession.findUnique({ where: { userId_host: { userId, host } } });
        if (!saved || saved.expiresAt < new Date()) return null;
        try {
            return withoutGoogle(JSON.parse(this.decrypt(saved.state, `${userId}:${host}`)) as StorageState, host);
        } catch {
            // The secret has changed, so the candidate has to sign in again.
            logger.warn("Saved browser session could not be read", { host });
            return null;
        }
    }
}

export default new BrowserSessionService();
