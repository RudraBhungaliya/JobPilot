import { prisma } from "@jobpilot/database";
import type { QueueStatus } from "@jobpilot/database";
import ApplicationStateMachine from "../application/application-state-machine.js";
import jobGate, { JobNotEligibleError } from "../matching/job-gate.service.js";
import logger from "../../core/logger/logger.js";

export interface EnqueueApplicationInput {
    applicationId: string;
    userId: string;
    priority?: number;
    maxAttempts?: number;
    availableAt?: Date;
    /** The score that the search loop asks for, when a loop queues the job. */
    minimumScore?: number;
}

/** Lock owners are named "worker-<process id>-<start>" or "direct-<process id>". */
function isLockOwnerRunning(lockedBy: string | null): boolean {
    const pid = Number(lockedBy?.match(/^(?:worker|direct)-(\d+)/)?.[1]);
    // An owner of another kind is left to the lease.
    if (!pid) return lockedBy !== null;
    // This process has only just started, so an equal id belongs to an earlier one.
    if (pid === process.pid) return false;
    try {
        process.kill(pid, 0);
        return true;
    } catch (error) {
        return (error as NodeJS.ErrnoException).code === "EPERM";
    }
}

export class ApplicationQueueService {
    private readonly DEFAULT_LEASE_DURATION_MS = 5 * 60 * 1000; // 5 minute lock lease

    /**
     * Enqueue an application to the database-backed queue table.
     * Prevents duplicate queue items idempotently.
     * Throws JobNotEligibleError when the job is closed, not on a supported
     * board or not a real match for the candidate.
     */
    async enqueue(input: EnqueueApplicationInput) {
        try {
            const existing = await prisma.applicationQueue.findUnique({
                where: { applicationId: input.applicationId },
            });

            if (existing) {
                // A waiting application continues only through resumeWaitingJob, after the candidate acts.
                if (existing.status === "QUEUED" || existing.status === "PROCESSING" || existing.status === "COMPLETED" || existing.status === "WAITING_FOR_USER") {
                    return existing;
                }

                await jobGate.assertQueueable(input.userId, input.applicationId, input.minimumScore);
                // Failed or cancelled before. It starts over, with all its attempts.
                await prisma.applicationQueue.updateMany({
                    where: { id: existing.id, status: { not: "PROCESSING" } },
                    data: {
                        // It enters the queue again, so it counts towards today's limit.
                        createdAt: new Date(),
                        availableAt: input.availableAt || new Date(),
                        attempts: 0,
                        completedAt: null,
                        lastError: null,
                        priority: input.priority ?? existing.priority,
                    },
                });
                // This also releases the entry to the workers. An application that stayed archived or
                // withdrawn would be cancelled again as soon as a worker looked at it.
                await ApplicationStateMachine.transition({
                    applicationId: input.applicationId,
                    newStatus: "QUEUED",
                    reason: "Application added to the queue again",
                    actor: "SYSTEM",
                });
                return await prisma.applicationQueue.findUnique({ where: { id: existing.id } });
            }

            await jobGate.assertQueueable(input.userId, input.applicationId, input.minimumScore);

            // First, because a worker can claim the record as soon as it exists
            try {
                await ApplicationStateMachine.transition({
                    applicationId: input.applicationId,
                    newStatus: "QUEUED",
                    reason: "Application added to persistent execution queue",
                    actor: "SYSTEM",
                });
            } catch (transitionErr) {
                logger.warn({ err: transitionErr, applicationId: input.applicationId }, "State machine transition failed during enqueue");
            }

            // Create new persistent database queue record
            const queueRecord = await prisma.applicationQueue.create({
                data: {
                    applicationId: input.applicationId,
                    userId: input.userId,
                    status: "QUEUED",
                    priority: input.priority ?? 0,
                    maxAttempts: input.maxAttempts ?? 3,
                    availableAt: input.availableAt || new Date(),
                },
            });

            return queueRecord;
        } catch (err) {
            if (err instanceof JobNotEligibleError) throw err;
            // Two requests at the same moment: the other one has queued it.
            if ((err as { code?: string }).code === "P2002") return prisma.applicationQueue.findUnique({ where: { applicationId: input.applicationId } });
            logger.error({ err, applicationId: input.applicationId }, "Application could not be queued");
            return null;
        }
    }

    /**
     * Reclaims stale / orphaned locks from crashed or restarted worker instances.
     */
    async reclaimStaleLocks(maxAgeMs = this.DEFAULT_LEASE_DURATION_MS): Promise<number> {
        try {
            const staleThreshold = new Date(Date.now() - maxAgeMs);
            const result = await prisma.applicationQueue.updateMany({
                where: {
                    status: "PROCESSING",
                    OR: [
                        { lockedAt: null },
                        { lockedAt: { lt: staleThreshold } },
                    ],
                },
                data: {
                    status: "QUEUED",
                    lockedAt: null,
                    lockedBy: null,
                },
            });
            if (result.count > 0) {
                logger.info(`[ApplicationQueueService] Reclaimed ${result.count} stale queue lock(s)`);
            }
            return result.count;
        } catch (err) {
            logger.warn({ err }, "Stale queue locks could not be released");
            return 0;
        }
    }

    /**
     * Releases what a stopped process on this computer left locked, without
     * waiting for the lease. Work of a server that still runs is not touched.
     */
    async releaseAbandonedLocks(): Promise<number> {
        const locked = await prisma.applicationQueue.findMany({ where: { status: "PROCESSING" }, select: { id: true, lockedBy: true } });
        const abandoned = locked.filter(({ lockedBy }) => !isLockOwnerRunning(lockedBy));
        let released = 0;
        for (const { id, lockedBy } of abandoned) {
            const { count } = await prisma.applicationQueue.updateMany({
                where: { id, status: "PROCESSING", lockedBy },
                data: { status: "QUEUED", lockedAt: null, lockedBy: null },
            });
            released += count;
        }
        if (released > 0) logger.info(`[ApplicationQueueService] Released ${released} lock(s) of stopped workers`);
        return released;
    }

    /**
     * Transactionally claim the next available job for processing.
     * Reclaims stale locks automatically to ensure crash-recovery.
     */
    async claimNext(workerId: string, leaseDurationMs = this.DEFAULT_LEASE_DURATION_MS) {
        try {
            const now = new Date();
            const staleThreshold = new Date(now.getTime() - leaseDurationMs);

            // 1. Reclaim any stale / abandoned locks from crashed workers
            await prisma.applicationQueue.updateMany({
                where: {
                    status: "PROCESSING",
                    lockedAt: { lt: staleThreshold },
                },
                data: {
                    status: "QUEUED",
                    lockedAt: null,
                    lockedBy: null,
                },
            });

            // 2. Find highest priority available job (including due RETRYING jobs)
            const candidate = await prisma.applicationQueue.findFirst({
                where: {
                    status: { in: ["QUEUED", "RETRYING"] },
                    availableAt: { lte: now },
                    OR: [{ lockedAt: null }, { lockedAt: { lt: staleThreshold } }],
                },
                orderBy: [{ priority: "desc" }, { createdAt: "asc" }],
                include: {
                    application: {
                        include: {
                            job: { include: { company: true } },
                            resume: true,
                            user: { include: { profile: true } },
                        },
                    },
                },
            });

            if (!candidate) {
                return null;
            }

            // 3. Atomically lock and claim candidate job
            const claimed = await prisma.applicationQueue.updateMany({
                where: {
                    id: candidate.id,
                    status: { in: ["QUEUED", "RETRYING"] },
                },
                data: {
                    status: "PROCESSING",
                    lockedAt: now,
                    lockedBy: workerId,
                    startedAt: candidate.startedAt || now,
                    attempts: { increment: 1 },
                },
            });

            if (claimed.count === 0) {
                // Contention: claimed by another concurrent worker instance
                return null;
            }

            return await prisma.applicationQueue.findUnique({
                where: { id: candidate.id },
                include: {
                    application: {
                        include: {
                            job: { include: { company: true } },
                            resume: true,
                            user: { include: { profile: true } },
                        },
                    },
                },
            });
        } catch (err) {
            logger.error({ err }, "The next application could not be taken from the queue");
            return null;
        }
    }

    /** Claims one application, unless something else is already working on it. */
    async claim(applicationId: string, workerId: string) {
        const claimed = await prisma.applicationQueue.updateMany({
            where: { applicationId, status: { in: ["QUEUED", "RETRYING"] } },
            data: { status: "PROCESSING", lockedAt: new Date(), lockedBy: workerId, startedAt: new Date(), attempts: { increment: 1 } },
        });
        return claimed.count === 0 ? null : prisma.applicationQueue.findUnique({ where: { applicationId } });
    }

    async extendLock(applicationId: string): Promise<void> {
        await prisma.applicationQueue.updateMany({ where: { applicationId, status: "PROCESSING" }, data: { lockedAt: new Date() } })
            .catch((error) => logger.warn("Queue lock could not be extended", { applicationId, error: String(error).slice(0, 200) }));
    }

    /** Marks the application as sent. Returns null, and changes nothing, when that cannot be proven or saved. */
    async markCompleted(id: string, metadata?: Record<string, any>) {
        try {
            const { applicationId } = await prisma.applicationQueue.findUniqueOrThrow({ where: { id }, select: { applicationId: true } });
            await ApplicationStateMachine.transition({
                applicationId,
                newStatus: "APPLIED",
                reason: "Application workflow completed successfully",
                metadata,
                actor: "QUEUE_WORKER",
            });
            return await prisma.applicationQueue.update({
                where: { id },
                data: { status: "COMPLETED", completedAt: new Date(), lockedAt: null, lockedBy: null, lastError: null },
            });
        } catch (error) {
            logger.error("Application could not be marked as sent", { queueId: id, error: String(error).slice(0, 300) });
            return null;
        }
    }

    /**
     * Mark queue item as waiting for user intervention (CAPTCHA, 2FA, questions)
     */
    async markWaitingForUser(id: string, reason: string, metadata?: Record<string, any>) {
        try {
            const queueRecord = await prisma.applicationQueue.update({
                where: { id },
                data: {
                    status: "WAITING_FOR_USER",
                    lockedAt: null,
                    lockedBy: null,
                    lastError: reason,
                },
            });

            try {
                await ApplicationStateMachine.transition({
                    applicationId: queueRecord.applicationId,
                    newStatus: "WAITING_FOR_USER",
                    reason,
                    metadata,
                    actor: "QUEUE_WORKER",
                });
            } catch (stateErr) {
                logger.error({ err: stateErr, applicationId: queueRecord.applicationId }, "Application could not be marked as waiting for the candidate");
            }

            return queueRecord;
        } catch (err) {
            logger.error({ err, queueId: id }, "Queue entry could not be marked as waiting");
            return null;
        }
    }

    /**
     * Resume a WAITING_FOR_USER job once user clears checkpoint
     */
    async resumeWaitingJob(applicationId: string, metadata?: Record<string, any>) {
        try {
            const queueRecord = await prisma.applicationQueue.findUnique({
                where: { applicationId },
            });

            if (!queueRecord) {
                const application = await prisma.application.findUnique({ where: { id: applicationId }, select: { userId: true } });
                return application && await prisma.applicationQueue.create({ data: { applicationId, userId: application.userId, status: "QUEUED" } });
            }

            // A worker may have claimed it already, and must not be interrupted.
            await prisma.applicationQueue.updateMany({
                where: { id: queueRecord.id, status: { not: "PROCESSING" } },
                data: {
                    status: "QUEUED",
                    availableAt: new Date(),
                    lockedAt: null,
                    lockedBy: null,
                    lastError: null,
                    attempts: 0,
                },
            });

            // Also clear failureReason on Application table
            await prisma.application.update({
                where: { id: applicationId },
                data: { failureReason: null },
            }).catch(() => null);

            const current = await prisma.application.findUnique({ where: { id: applicationId }, select: { status: true } });
            try {
                if (current?.status !== "RESUMED") await ApplicationStateMachine.transition({
                    applicationId,
                    newStatus: "RESUMED",
                    reason: "User verification cleared; resuming submission pipeline.",
                    metadata,
                    actor: "USER",
                });
            } catch (stateErr) {
                logger.error({ err: stateErr, applicationId }, "Application could not be marked as resumed");
            }

            return await prisma.applicationQueue.findUnique({ where: { id: queueRecord.id } });
        } catch (err) {
            logger.error({ err, applicationId }, "Application could not be resumed");
            return null;
        }
    }

    /**
     * Handle job failure with retry backoff or permanent failure marking
     */
    async markFailed(id: string, error: string, isTransient = true) {
        try {
            const queueRecord = await prisma.applicationQueue.findUnique({
                where: { id },
            });

            if (!queueRecord) return null;

            const canRetry = isTransient && queueRecord.attempts < queueRecord.maxAttempts;

            if (canRetry) {
                // Exponential backoff: 30s, 2m, 8m
                const backoffSeconds = Math.pow(4, queueRecord.attempts) * 30;
                const nextAvailable = new Date(Date.now() + backoffSeconds * 1000);

                const updated = await prisma.applicationQueue.update({
                    where: { id },
                    data: {
                        status: "RETRYING",
                        availableAt: nextAvailable,
                        lockedAt: null,
                        lockedBy: null,
                        lastError: error,
                    },
                });

                try {
                    await ApplicationStateMachine.transition({
                        applicationId: queueRecord.applicationId,
                        newStatus: "RETRYING",
                        reason: `Transient failure: ${error}. Retrying at ${nextAvailable.toLocaleTimeString()}`,
                        metadata: { attempt: queueRecord.attempts, nextAvailable },
                        actor: "QUEUE_WORKER",
                    });
                } catch (stateErr) {
                    logger.error({ err: stateErr, applicationId: queueRecord.applicationId }, "Application could not be marked for a retry");
                }

                return updated;
            }

            // Permanent failure
            const updated = await prisma.applicationQueue.update({
                where: { id },
                data: {
                    status: "FAILED",
                    completedAt: new Date(),
                    lockedAt: null,
                    lockedBy: null,
                    lastError: error,
                },
            });

            try {
                await ApplicationStateMachine.transition({
                    applicationId: queueRecord.applicationId,
                    newStatus: "FAILED",
                    reason: error,
                    actor: "QUEUE_WORKER",
                });
            } catch (stateErr) {
                logger.error({ err: stateErr, applicationId: queueRecord.applicationId }, "Application could not be marked as failed");
            }

            return updated;
        } catch (err) {
            logger.error({ err, queueId: id }, "Queue entry could not be marked as failed");
            return null;
        }
    }

    /**
     * Fetch user's queue records and current status
     */
    async getUserQueue(userId: string) {
        return prisma.applicationQueue.findMany({
            where: { userId },
            include: {
                application: {
                    include: {
                        job: { include: { company: true } },
                    },
                },
            },
            orderBy: { createdAt: "desc" },
        });
    }
}

export const applicationQueueService = new ApplicationQueueService();

export default applicationQueueService;
