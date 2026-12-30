import { randomUUID } from "node:crypto";
import type { NextFunction, Request, Response } from "express";
import logger from "../core/logger/logger.js";

declare global {
    namespace Express {
        interface Request {
            /** Found in the log, in the answer and in error messages. */
            id: string;
        }
    }
}

/** Asked for every few seconds, so they would hide everything else. */
const QUIET = /^\/(api\/v1\/)?health(\/|$)|\/live-browser\/frame$/;
const VALID_ID = /^[\w.-]{8,100}$/;

/** Without the query: it can hold the token of a checkpoint link or what somebody searches for. */
const pathOf = (req: Request) => req.originalUrl.split("?")[0]!;

/** Writes one line per request, and gives it an id that support can look up. */
export function requestLogger(req: Request, res: Response, next: NextFunction): void {
    const started = performance.now();
    const given = req.get("x-request-id");
    req.id = given && VALID_ID.test(given) ? given : randomUUID();
    res.setHeader("X-Request-Id", req.id);

    // "close" also comes when the visitor leaves before the answer is complete.
    res.once("close", () => {
        const path = pathOf(req);
        if (QUIET.test(path) && res.statusCode < 500) return;
        const entry = {
            requestId: req.id,
            method: req.method,
            path,
            status: res.statusCode,
            durationMs: Math.round(performance.now() - started),
            userId: req.user?.id,
            aborted: res.writableFinished ? undefined : true,
        };
        if (res.statusCode >= 500) logger.error("Request failed", entry);
        else logger.info("Request", entry);
    });
    next();
}

export default requestLogger;
