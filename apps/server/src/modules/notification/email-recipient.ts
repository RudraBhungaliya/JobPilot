/**
 * Resolves the address that update emails go to: the confirmed address of the
 * account. Accounts without one, as in local development, use the address on
 * the profile. Anybody can enter a stranger's address there.
 */

/** Seeded by the development auth bypass; nobody reads these inboxes. */
const PLACEHOLDER_ADDRESSES = new Set([
    "candidate@jobpilot.io",
    "candidate@jobpilot.ai",
    "applicant@jobpilot.ai",
]);

const EMAIL_PATTERN = /^[^\s@<>,;"]+@[^\s@<>,;"]+\.[^\s@<>,;"]+$/;

export interface RecipientSource {
    email?: string | null;
    emailVerifiedAt?: Date | null;
    profile?: { email?: string | null } | null;
}

export function isDeliverableAddress(email?: string | null): email is string {
    const value = email?.trim();
    return Boolean(value && EMAIL_PATTERN.test(value) && !PLACEHOLDER_ADDRESSES.has(value.toLowerCase()));
}

export function resolveRecipient(user?: RecipientSource | null): string | null {
    const candidates = user?.emailVerifiedAt ? [user.email] : [user?.profile?.email, user?.email];
    for (const candidate of candidates) {
        if (isDeliverableAddress(candidate)) return candidate.trim();
    }
    return null;
}

export function resolveCandidateName(
    profile?: { firstName?: string | null; lastName?: string | null } | null,
): string {
    return [profile?.firstName, profile?.lastName].filter(Boolean).join(" ").trim() || "there";
}

export function getWebUrl(): string {
    const url =
        process.env.WEB_URL ||
        process.env.FRONTEND_URL ||
        process.env.NEXT_PUBLIC_APP_URL ||
        "http://localhost:3000";
    return url.replace(/\/+$/, "");
}
