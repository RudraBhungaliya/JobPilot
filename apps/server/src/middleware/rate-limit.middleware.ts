import type { Request } from "express";
import { ipKeyGenerator, rateLimit } from "express-rate-limit";

const MINUTE = 60_000;

function limiter(windowMs: number, limit: number, keyGenerator: (req: Request) => string, countFailuresOnly = false) {
    return rateLimit({
        windowMs, limit, keyGenerator,
        skipSuccessfulRequests: countFailuresOnly,
        standardHeaders: "draft-8",
        legacyHeaders: false,
        handler: (_req, res) => {
            const message = "Too many attempts. Please wait a few minutes and try again.";
            res.status(429).json({ success: false, message, error: { code: "TOO_MANY_REQUESTS", message } });
        },
    });
}

const byAddress = (req: Request) => ipKeyGenerator(req.ip ?? "unknown");
const byEmail = (req: Request) => `email:${String(req.body?.email ?? "").trim().toLowerCase()}`;

/** Wrong passwords, for one account and from one address. */
export const loginLimits = [limiter(15 * MINUTE, 10, byEmail, true), limiter(15 * MINUTE, 50, byAddress, true)];
/** Requests that create accounts or send emails. */
export const emailLimits = [limiter(60 * MINUTE, 5, byEmail), limiter(60 * MINUTE, 30, byAddress)];
/** Password checks of somebody who is signed in. */
export const passwordLimit = limiter(15 * MINUTE, 10, (req) => `password:${req.user.id}`, true);
/** Work that costs money or a browser: language model calls, uploads and page visits. */
export const expensiveLimit = limiter(MINUTE, 30, (req) => `user:${req.user.id}`);
