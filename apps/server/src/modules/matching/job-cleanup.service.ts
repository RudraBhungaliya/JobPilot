import { prisma } from "@jobpilot/database";
import type { ApplicationStatus } from "@jobpilot/database";
import logger from "../../core/logger/logger.js";
import type { CandidateContext } from "../agent/candidate/candidate.types.js";
import ApplicationStateMachine from "../application/application-state-machine.js";
import jobLiveness, { parseTrustedPosting } from "../sources/job-liveness.service.js";
import jobGate from "./job-gate.service.js";
import jobMatchingService from "./job-matching.service.js";

/** Nothing has been sent for these yet, so the job has to be open and suitable. */
const NOT_STARTED: ApplicationStatus[] = ["DISCOVERED", "SAVED", "MATCHED", "PENDING", "QUEUED", "RETRYING", "FAILED"];
/** The candidate already chose these, so they are removed only when the job is gone. */
const CHOSEN: ApplicationStatus[] = ["WAITING_FOR_USER"];
/** Without a queue entry no worker will ever continue these. */
const IN_PROGRESS: ApplicationStatus[] = ["TAILORING", "READY_TO_SUBMIT", "SUBMITTING", "RUNNING", "RESUMED"];
const STALLED_AFTER_MS = 24 * 60 * 60 * 1000;
const INTERVAL_MS = 6 * 60 * 60 * 1000;
const FIRST_RUN_MS = 60 * 1000;
const CONCURRENCY = 5;

export interface CleanupSummary {
    checked: number;
    closed: number;
    unsuitable: number;
    stalled: number;
    kept: number;
}

/**
 * Archives applications whose job is gone or does not fit the candidate.
 * Nothing is deleted: each one keeps its history and the reason.
 */
export class JobCleanupService {
    private timers: NodeJS.Timeout[] = [];
    private readonly running = new Map<string, Promise<CleanupSummary>>();

    /** Simultaneous calls for one candidate share a run. */
    cleanUser(userId: string): Promise<CleanupSummary> {
        const current = this.running.get(userId);
        if (current) return current;
        const run = this.runForUser(userId).finally(() => this.running.delete(userId));
        this.running.set(userId, run);
        return run;
    }

    private async runForUser(userId: string): Promise<CleanupSummary> {
        const stalledBefore = new Date(Date.now() - STALLED_AFTER_MS);
        const applications = await prisma.application.findMany({
            where: {
                userId,
                OR: [
                    { status: { in: [...NOT_STARTED, ...CHOSEN] } },
                    { status: { in: IN_PROGRESS }, queueRecord: null, updatedAt: { lt: stalledBefore } },
                ],
            },
            include: { job: { include: { company: true } }, checkpoint: { select: { submitAttempted: true } } },
        });
        const summary: CleanupSummary = { checked: applications.length, closed: 0, unsuitable: 0, stalled: 0, kept: 0 };
        // Without a complete profile only the state of the job itself can be judged.
        const candidate: CandidateContext | null = applications.length > 0 ? await jobMatchingService.getRealCandidateContext(userId).catch(() => null) : null;

        const inspect = async (application: (typeof applications)[number]): Promise<void> => {
            const { job } = application;
            const { opening, boardKey } = await jobGate.findOpening({ url: job.url, company: job.company.name });
            // Something may have been sent: the candidate still has to say what happened.
            if (application.checkpoint?.submitAttempted) return void summary.kept++;

            const liveness = await jobLiveness.check(job.url, boardKey);
            if (liveness === "closed" || (liveness === "unknown" && opening?.closedAt)) {
                if (await this.archive(application.id, "The employer has closed this job.")) summary.closed++;
                return;
            }
            if (CHOSEN.includes(application.status)) return void summary.kept++;
            if (IN_PROGRESS.includes(application.status)) {
                if (await this.archive(application.id, "It stopped before the employer confirmed anything. Check your email before applying again.")) summary.stalled++;
                return;
            }
            // Found by a search loop, but no employer lists it and its link is not a job posting that can be checked.
            // Jobs that the candidate added by hand are left alone.
            const foundByLoop = job.tags.some((tag) => tag.startsWith("score:"));
            if (foundByLoop && !opening && !parseTrustedPosting(job.url, boardKey)) {
                if (await this.archive(application.id, "No employer lists this job, so it could not be verified.")) summary.closed++;
                return;
            }
            if (candidate) {
                const scorecard = jobMatchingService.matchJob(candidate, {
                    ...job, company: job.company.name, description: opening?.description || job.description,
                    allLocations: opening?.allLocations, publishedAt: opening?.publishedAt,
                });
                await prisma.application.update({ where: { id: application.id }, data: { matchScore: scorecard.matchScore, scorecard: scorecard as object } });
                if (scorecard.unsuitable) {
                    if (await this.archive(application.id, scorecard.unsuitable.message)) summary.unsuitable++;
                    return;
                }
            }
            summary.kept++;
        };

        const pending = [...applications];
        await Promise.all(Array.from({ length: CONCURRENCY }, async () => {
            for (let next = pending.shift(); next; next = pending.shift()) {
                const { id } = next;
                await inspect(next).catch((error) => logger.warn("Application could not be checked", { applicationId: id, error: String(error).slice(0, 200) }));
            }
        }));
        if (summary.closed + summary.unsuitable + summary.stalled > 0) logger.info("Applications cleaned up", { userId, ...summary });
        return summary;
    }

    /** False when a worker is already processing the application. */
    private async archive(applicationId: string, reason: string): Promise<boolean> {
        const queued = await prisma.applicationQueue.findUnique({ where: { applicationId }, select: { id: true } });
        if (queued) {
            const { count } = await prisma.applicationQueue.updateMany({
                where: { id: queued.id, status: { not: "PROCESSING" } },
                data: { status: "CANCELLED", lastError: reason, lockedAt: null, lockedBy: null },
            });
            if (count === 0) return false;
        }
        await prisma.humanAction.updateMany({ where: { applicationId, resolvedAt: null }, data: { resolvedAt: new Date() } });
        await ApplicationStateMachine.transition({ applicationId, newStatus: "ARCHIVED", reason, actor: "SYSTEM" });
        return true;
    }

    async cleanAll(): Promise<void> {
        const users = await prisma.application.findMany({ where: { status: { in: [...NOT_STARTED, ...CHOSEN, ...IN_PROGRESS] } }, distinct: ["userId"], select: { userId: true } });
        for (const { userId } of users) {
            await this.cleanUser(userId).catch((error) => logger.error("Application clean-up failed", { userId, error: String(error).slice(0, 300) }));
        }
    }

    start(): void {
        if (this.timers.length > 0) return;
        const run = () => void this.cleanAll().catch((error) => logger.error("Application clean-up failed", { error: String(error).slice(0, 300) }));
        this.timers = [setTimeout(run, FIRST_RUN_MS), setInterval(run, INTERVAL_MS)];
        this.timers.forEach((timer) => timer.unref());
    }

    stop(): void {
        this.timers.forEach((timer) => clearTimeout(timer));
        this.timers = [];
    }
}

export default new JobCleanupService();
