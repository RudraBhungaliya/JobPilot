import type { Response } from "express";
import jwt from "jsonwebtoken";

export const SESSION_COOKIE = "jobpilot_session";

const options = () => ({ httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax" as const, path: "/" });

export function setSessionCookie(res: Response, token: string): void {
    const { exp } = jwt.decode(token) as { exp: number };
    res.cookie(SESSION_COOKIE, token, { ...options(), expires: new Date(exp * 1000) });
}

export function clearSessionCookie(res: Response): void {
    res.clearCookie(SESSION_COOKIE, options());
}
