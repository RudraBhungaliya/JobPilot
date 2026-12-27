/**
 * Marks an application as unconfirmed when its "sent" turns out not to be proven.
 *
 *   pnpm --filter @jobpilot/server submission:retract <application id> "<reason>"
 */
import "dotenv/config";
import { prisma } from "@jobpilot/database";
import { retractSubmission } from "../src/modules/application/submission-retraction.js";

const [applicationId, reason] = process.argv.slice(2);
if (!applicationId || !reason?.trim()) {
    console.error('Usage: submission:retract <application id> "<reason>"');
    process.exit(1);
}
try {
    await retractSubmission(applicationId, reason.trim());
    console.log(`${applicationId} is now unconfirmed. The candidate is asked whether it arrived.`);
} catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
} finally {
    await prisma.$disconnect();
}
process.exit();
