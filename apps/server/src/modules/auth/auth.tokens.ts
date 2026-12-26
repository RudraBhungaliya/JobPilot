import jwt from "jsonwebtoken";

import type { JwtPayload } from "./auth.types.js";

function getAccessTokenSecret(): string {
    const secret = process.env.JWT_ACCESS_SECRET || process.env.JWT_SECRET;
    if (!secret || secret.length < 32) throw new Error("A JWT signing secret of at least 32 characters is required.");
    return secret;
}

/** How long a sign-in lasts. */
function getSessionExpiresIn(): string {
    return process.env.JWT_EXPIRES_IN || "7d";
}

export function generateAccessToken(payload: JwtPayload): string {
    return jwt.sign({ ...payload, purpose: "access" }, getAccessTokenSecret(), { algorithm: "HS256", expiresIn: getSessionExpiresIn() as any });
}

export function verifyAccessToken(token: string): JwtPayload {
    const payload = jwt.verify(token, getAccessTokenSecret(), { algorithms: ["HS256"] }) as any;
    if (payload.purpose !== "access" || !payload.userId) throw new Error("This token does not give access to an account.");
    return payload as JwtPayload;
}

/** Links in emails. They stop working once the password has changed. */
export type EmailTokenPurpose = "verify_email" | "reset_password";
export interface EmailTokenPayload {
    userId: string;
    email: string;
    sessionVersion: number;
}

export function generateEmailToken(purpose: EmailTokenPurpose, payload: EmailTokenPayload): string {
    return jwt.sign({ ...payload, purpose }, getAccessTokenSecret(), { algorithm: "HS256", expiresIn: purpose === "verify_email" ? "24h" : "30m" });
}

export function verifyEmailToken(purpose: EmailTokenPurpose, token: string): EmailTokenPayload {
    const payload = jwt.verify(token, getAccessTokenSecret(), { algorithms: ["HS256"] }) as any;
    if (payload.purpose !== purpose || !payload.userId) throw new Error("This link is for something else.");
    return payload as EmailTokenPayload;
}

export interface CheckpointTokenPayload {
    applicationId: string;
    userId: string;
    purpose: "checkpoint_access";
}

export function generateCheckpointToken(applicationId: string, userId: string): string {
    const payload: CheckpointTokenPayload = {
        applicationId,
        userId,
        purpose: "checkpoint_access",
    };
    return jwt.sign(payload, getAccessTokenSecret(), {
        expiresIn: "24h",
    });
}

export function verifyCheckpointToken(token: string): CheckpointTokenPayload {
    const payload = jwt.verify(token, getAccessTokenSecret()) as any;
    if (payload.purpose !== "checkpoint_access" || !payload.applicationId || !payload.userId) {
        throw new Error("Invalid checkpoint access token payload.");
    }
    return {
        applicationId: payload.applicationId,
        userId: payload.userId,
        purpose: "checkpoint_access",
    };
}
