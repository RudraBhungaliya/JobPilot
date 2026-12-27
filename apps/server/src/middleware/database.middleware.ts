import type { NextFunction, Request, Response } from "express";
import { isDatabaseConnected } from "@jobpilot/database";

export const DATABASE_DOWN_MESSAGE = process.env.NODE_ENV === "production"
    ? "JobPilot is briefly unavailable. Please try again in a minute."
    : "The JobPilot database is not running, so nothing can be loaded or saved. Start PostgreSQL and try again.";

/** A working database is checked again after this long, a missing one on every request. */
const RECHECK_MS = 5_000;
/**
 * Says so when the database is down. Without this, each route reports the
 * failure in its own words, for example as an unreadable resume.
 */
export function createDatabaseGuard(isConnected: () => Promise<boolean>) {
    let connectedAt = 0;
    let running: Promise<boolean> | null = null;

    const isAvailable = async (): Promise<boolean> => {
        if (Date.now() - connectedAt < RECHECK_MS) return true;
        running ??= isConnected().finally(() => { running = null; });
        const connected = await running;
        connectedAt = connected ? Date.now() : 0;
        return connected;
    };

    return async (_req: Request, res: Response, next: NextFunction): Promise<void> => {
        if (await isAvailable()) return next();
        res.status(503).json({
            success: false,
            message: DATABASE_DOWN_MESSAGE,
            error: { code: "DATABASE_UNAVAILABLE", message: DATABASE_DOWN_MESSAGE },
        });
    };
}

export const requireDatabase = createDatabaseGuard(isDatabaseConnected);
