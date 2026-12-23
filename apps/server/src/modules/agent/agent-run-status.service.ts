import { prisma, Prisma } from "@jobpilot/database";
import type { AgentRunStatus, ApplicationStatus } from "@jobpilot/database";
import logger from "../../core/logger/logger.js";

const NEEDS_CANDIDATE: ApplicationStatus[] = ["WAITING_FOR_USER", "VERIFICATION_PENDING", "REVIEW_REQUIRED"];
const IN_PROGRESS: ApplicationStatus[] = ["PENDING", "QUEUED", "RUNNING", "TAILORING", "RESUMED", "READY_TO_SUBMIT", "SUBMITTING", "RETRYING"];
const OPEN: AgentRunStatus[] = ["WAITING_FOR_USER", "RUNNING"];

/** The applications named in the state that a run saved when it stopped. */
function savedApplicationIds(snapshot: Prisma.JsonValue): string[] {
    const state = (snapshot as { state?: { application?: { id?: unknown }; applications?: unknown } } | null)?.state;
    const listed = Array.isArray(state?.applications) ? state.applications : [];
    return [state?.application, ...listed]
        .map((application) => (application as { id?: unknown } | undefined)?.id)
        .filter((id): id is string => typeof id === "string");
}

/**
 * A run that stops for the candidate is over as far as the agent is concerned:
 * its applications go on through the application queue. This keeps the status of
 * the run in line with them.
 */
class AgentRunStatusService {
    /** Updates every open run that contains this application. */
    async syncForApplication(applicationId: string): Promise<void> {
        try {
            const runs = await prisma.agentRun.findMany({
                where: {
                    status: { in: OPEN },
                    OR: [
                        { humanActions: { some: { applicationId } } },
                        { stateSnapshot: { path: ["state", "application", "id"], equals: applicationId } },
                        { stateSnapshot: { path: ["state", "applications"], array_contains: [{ id: applicationId }] } },
                    ],
                },
                select: { threadId: true },
            });
            for (const { threadId } of runs) await this.syncRun(threadId);
        } catch (error) {
            // An application must never fail because of the run that started it.
            logger.warn("Agent run status could not be updated", { applicationId, error: error instanceof Error ? error.message : String(error) });
        }
    }

    /** Returns the status of the run after the update, or null when there is nothing to go by. */
    async syncRun(threadId: string): Promise<AgentRunStatus | null> {
        const run = await prisma.agentRun.findUnique({
            where: { threadId },
            select: { id: true, status: true, errors: true, stateSnapshot: true, humanActions: { select: { applicationId: true } } },
        });
        if (!run) return null;
        if (!OPEN.includes(run.status)) return run.status;

        const ids = [...new Set([...savedApplicationIds(run.stateSnapshot), ...run.humanActions.map((action) => action.applicationId)])];
        if (ids.length === 0) return null;
        // Deleted applications are missing here and no longer hold up the run.
        const applications = await prisma.application.findMany({ where: { id: { in: ids } }, select: { status: true, failureReason: true } });

        const failed = applications.filter((application) => application.status === "FAILED");
        const status: AgentRunStatus = applications.some((application) => NEEDS_CANDIDATE.includes(application.status)) ? "WAITING_FOR_USER"
            : applications.some((application) => IN_PROGRESS.includes(application.status)) ? "RUNNING"
            : applications.length > 0 && failed.length === applications.length ? "FAILED"
            : "COMPLETED";
        if (status === run.status) return status;

        const finished = status === "COMPLETED" || status === "FAILED";
        const reasons = status === "FAILED" ? failed.map((application) => application.failureReason ?? "Application failed.") : [];
        await prisma.agentRun.updateMany({
            where: { id: run.id, status: { in: OPEN } },
            data: { status, errors: [...run.errors, ...reasons], ...(finished ? { stateSnapshot: Prisma.JsonNull } : {}) },
        });
        if (finished) {
            await prisma.queueJob.updateMany({
                where: { runId: threadId, status: "WAITING_FOR_USER" },
                data: { status, completedAt: new Date(), ...(status === "FAILED" ? { error: reasons.join("; ") } : {}) },
            });
        }
        return status;
    }
}

export default new AgentRunStatusService();
