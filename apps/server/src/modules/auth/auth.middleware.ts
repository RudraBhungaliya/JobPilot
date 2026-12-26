import type { NextFunction, Request, Response } from "express";
import { prisma } from "@jobpilot/database";

import { AppError } from "../../core/errors/AppError.js";
import { SESSION_COOKIE } from "./auth.cookies.js";
import { verifyAccessToken } from "./auth.tokens.js";
import type { AuthUser } from "./auth.types.js";

declare global {
    namespace Express {
        interface Request {
            user: AuthUser;
        }
    }
}

export const DEV_USER_ID = "usr_dev_candidate_default";

/** Uses one local account without a sign-in. Only for development, and only when asked for. */
export function isDevAuthEnabled(): boolean {
    return process.env.NODE_ENV !== "production" && process.env.DEV_AUTH_ENABLED === "true";
}

async function getDevUser(): Promise<AuthUser> {
    const user = await prisma.user.upsert({
        where: { id: DEV_USER_ID },
        update: {},
        // No password matches this value, so nobody can sign in with it.
        create: { id: DEV_USER_ID, email: "candidate@jobpilot.io", password: "!" },
    });
    return { id: user.id, email: user.email, role: user.role };
}

function readToken(req: Request): string | undefined {
    const header = req.headers.authorization;
    return header?.startsWith("Bearer ") ? header.slice(7) : req.cookies?.[SESSION_COOKIE];
}

/** The account of a valid session. An account that is gone or has a new password ends its sessions. */
async function findSessionUser(token: string): Promise<AuthUser | null> {
    let payload;
    try { payload = verifyAccessToken(token); } catch { return null; }
    const user = await prisma.user.findUnique({ where: { id: payload.userId }, select: { id: true, email: true, role: true, sessionVersion: true } });
    if (!user || user.sessionVersion !== (payload.sessionVersion ?? 0)) return null;
    return { id: user.id, email: user.email, role: user.role };
}

async function authenticate(req: Request): Promise<AuthUser | null> {
    const token = readToken(req);
    if (token) return findSessionUser(token);
    return isDevAuthEnabled() ? getDevUser() : null;
}

export default async function authMiddleware(req: Request, _res: Response, next: NextFunction) {
    try {
        const user = await authenticate(req);
        if (!user) return next(new AppError("Please sign in.", 401, "UNAUTHORIZED"));
        req.user = user;
        next();
    } catch (error) {
        next(error);
    }
}

/** For pages that also open with a link from an email. */
export async function optionalAuthMiddleware(req: Request, _res: Response, next: NextFunction) {
    try {
        const user = await authenticate(req);
        if (user) req.user = user;
        next();
    } catch (error) {
        next(error);
    }
}

export function requireAdmin(req: Request, _res: Response, next: NextFunction) {
    next(req.user?.role === "ADMIN" ? undefined : new AppError("Only an administrator can do this.", 403, "FORBIDDEN"));
}
