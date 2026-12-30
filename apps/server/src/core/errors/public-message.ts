import { ZodError } from "zod";
import logger from "../logger/logger.js";

/** Messages of the database and of Node describe the inside of the server. */
const INTERNAL = /^Prisma|^(Type|Reference|Range|Syntax)Error$/;

/** What a customer may read about an error. Internal ones are logged, and replaced by `fallback`. */
export function publicMessage(error: unknown, fallback: string): string {
    if (error instanceof ZodError) return error.issues[0]?.message ?? fallback;
    if (error instanceof Error && error.message && !INTERNAL.test(error.name) && !("code" in error && /^E[A-Z]+$/.test(String(error.code)))) return error.message;
    logger.error(fallback, { err: error instanceof Error ? error : new Error(String(error)) });
    return fallback;
}
