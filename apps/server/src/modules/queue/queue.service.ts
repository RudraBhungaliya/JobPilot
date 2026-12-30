import { prisma } from "@jobpilot/database";

import logger from "../../core/logger/logger.js";
import type { EnqueueAgentRunInput, QueueJob } from "./queue.types.js";

function toQueueJob(row: {
    id: string; type: string; status: string; userId: string; query: string;
    resumeId: string | null; runId: string | null; attempts: number; maxAttempts: number;
    error: string | null; createdAt: Date; startedAt: Date | null; completedAt: Date | null;
}): QueueJob {
    return {
        id: row.id, type: row.type as QueueJob["type"], status: row.status as QueueJob["status"],
        userId: row.userId, query: row.query, resumeId: row.resumeId ?? undefined,
        runId: row.runId ?? undefined, attempts: row.attempts, maxAttempts: row.maxAttempts,
        error: row.error ?? undefined, createdAt: row.createdAt,
        startedAt: row.startedAt ?? undefined, completedAt: row.completedAt ?? undefined,
    };
}

// Queue state is durable. Database failures must reach the caller so a run is
// never reported as queued when it exists only in process memory.
class QueueService {
    async enqueueAgentRun(input: EnqueueAgentRunInput): Promise<QueueJob> {
        if (input.runId) {
            const existing = await prisma.queueJob.findFirst({
                where: { runId: input.runId, status: { notIn: ["COMPLETED", "FAILED"] } },
            });
            if (existing) return toQueueJob(existing);
        }
        const row = await prisma.queueJob.create({
            data: {
                type: "AGENT_RUN", userId: input.userId, query: input.query,
                resumeId: input.resumeId, runId: input.runId, maxAttempts: input.maxAttempts ?? 3,
            },
        });
        return toQueueJob(row);
    }

    async getJob(id: string): Promise<QueueJob | null> {
        const row = await prisma.queueJob.findUnique({ where: { id } });
        return row ? toQueueJob(row) : null;
    }

    async getJobByRunId(runId: string): Promise<QueueJob | null> {
        const row = await prisma.queueJob.findFirst({
            where: { runId, status: { notIn: ["COMPLETED", "FAILED"] } },
        });
        return row ? toQueueJob(row) : null;
    }

    async getPendingJobs(): Promise<QueueJob[]> {
        const rows = await prisma.queueJob.findMany({
            where: { status: "QUEUED" }, orderBy: { createdAt: "asc" },
        });
        return rows.map(toQueueJob);
    }

    /** `active` are the runs of this process. They can take longer than that, and are not stale. */
    async reclaimStaleRunningJobs(maxAgeMs = 5 * 60 * 1000, active: string[] = []): Promise<number> {
        try {
            const staleThreshold = new Date(Date.now() - maxAgeMs);
            const staleRows = await prisma.queueJob.findMany({
                where: {
                    status: "RUNNING",
                    id: { notIn: active },
                    OR: [
                        { startedAt: null },
                        { startedAt: { lt: staleThreshold } },
                    ],
                },
            });

            let reclaimed = 0;
            for (const row of staleRows) {
                if (row.attempts >= row.maxAttempts) {
                    await this.markFailed(row.id, row.error ?? "Worker interrupted after maximum retry attempts.");
                } else {
                    await prisma.queueJob.update({
                        where: { id: row.id },
                        data: { status: "QUEUED", startedAt: null, completedAt: null },
                    });
                    reclaimed++;
                }
            }
            return reclaimed;
        } catch (err) {
            logger.warn({ err }, "Stale agent runs could not be released");
            return 0;
        }
    }

    async markRunning(id: string): Promise<QueueJob | null> {
        const row = await prisma.queueJob.update({
            where: { id }, data: { status: "RUNNING", attempts: { increment: 1 }, startedAt: new Date() },
        });
        return toQueueJob(row);
    }

    async markCompleted(id: string): Promise<QueueJob | null> {
        const row = await prisma.queueJob.update({ where: { id }, data: { status: "COMPLETED", completedAt: new Date() } });
        return toQueueJob(row);
    }

    async markFailed(id: string, error: string): Promise<QueueJob | null> {
        const row = await prisma.queueJob.update({ where: { id }, data: { status: "FAILED", error, completedAt: new Date() } });
        return toQueueJob(row);
    }

    async markWaitingForUser(id: string): Promise<QueueJob | null> {
        const row = await prisma.queueJob.update({ where: { id }, data: { status: "WAITING_FOR_USER" } });
        return toQueueJob(row);
    }

    async resumeJob(id: string): Promise<QueueJob | null> {
        const existing = await prisma.queueJob.findUnique({ where: { id } });
        if (!existing || existing.status !== "WAITING_FOR_USER") return null;
        const row = await prisma.queueJob.update({
            where: { id }, data: { status: "QUEUED", startedAt: null, completedAt: null },
        });
        return toQueueJob(row);
    }

    async requeue(id: string): Promise<QueueJob | null> {
        const existing = await prisma.queueJob.findUnique({ where: { id } });
        if (!existing) return null;
        if (existing.attempts >= existing.maxAttempts) {
            return this.markFailed(id, existing.error ?? "Maximum retry attempts reached.");
        }
        const row = await prisma.queueJob.update({
            where: { id }, data: { status: "QUEUED", startedAt: null, completedAt: null },
        });
        return toQueueJob(row);
    }
}

export default new QueueService();
