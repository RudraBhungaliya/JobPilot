/**
 * Gives the local development account a real sign-in, with everything in it:
 *
 *   pnpm --filter @jobpilot/server account:claim you@example.com
 *
 * Prints a link to choose the password.
 */
import dotenv from "dotenv";
dotenv.config({ path: [".env", "../../.env"], quiet: true });

const { prisma } = await import("@jobpilot/database");
const { DEV_USER_ID } = await import("../src/modules/auth/auth.middleware.js");
const { generateEmailToken } = await import("../src/modules/auth/auth.tokens.js");
const { getWebUrl } = await import("../src/modules/notification/email-recipient.js");

async function claim(): Promise<string> {
    const email = process.argv[2]?.trim().toLowerCase();
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error("Give the email address to sign in with.");
    const owner = await prisma.user.findUnique({ where: { email } });
    if (owner && owner.id !== DEV_USER_ID) throw new Error(`Another account (${owner.id}) already uses ${email}.`);
    const user = await prisma.user.update({ where: { id: DEV_USER_ID }, data: { email } });
    return `${getWebUrl()}/reset-password#token=${generateEmailToken("reset_password", { userId: user.id, email, sessionVersion: user.sessionVersion })}`;
}

try {
    console.log(`Open this link within 30 minutes to choose a password:\n${await claim()}`);
} catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
}
await prisma.$disconnect();
process.exit();
