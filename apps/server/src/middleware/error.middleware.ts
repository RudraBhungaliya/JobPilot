import type {
    Request,
    Response,
    NextFunction,
} from "express";

import { ZodError } from "zod";

import { AppError } from "../core/errors/index.js";
import logger from "../core/logger/logger.js";

const UNKNOWN_ADDRESS = "This address does not exist.";

/** The API answers in JSON, also when there is nothing at an address. */
export function notFoundMiddleware(_req: Request, res: Response): void {
    res.status(404).json({ success: false, message: UNKNOWN_ADDRESS, error: { code: "NOT_FOUND", message: UNKNOWN_ADDRESS } });
}

export function errorMiddleware(
    err : Error,
    req : Request,
    res : Response,
    next : NextFunction,
) : void {
    if(res.headersSent){
        next(err);
        return;
    }

    if(err instanceof AppError){
        res.status(err.statusCode).json({
            success : false,
            message : err.message,
            error : {
                code : err.code,
                message : err.message,
            },
        });
        return;
    }

    if (err instanceof ZodError) {
        const message = err.issues[0]?.message ?? "The request is not valid.";
        res.status(400).json({ success: false, message, error: { code: "INVALID_REQUEST", message } });
        return;
    }

    // Raised by Express itself, for example for a body that is too large or not JSON.
    const status = (err as { status?: unknown }).status;
    if (typeof status === "number" && status >= 400 && status < 500) {
        res.status(status).json({ success: false, message: err.message, error: { code: "INVALID_REQUEST", message: err.message } });
        return;
    }

    logger.error("Unexpected error", { requestId: req.id, method: req.method, path: req.path, err });

    res.status(500).json({
        success : false,
        message : "Something went wrong. Please try again.",
        error : {
            code : "INTERNAL_ERROR",
            message : 
            process.env.NODE_ENV === "production"
            ? "Something went wrong."
            : err.message,
        },
        requestId : req.id,
    });
}

export default errorMiddleware;