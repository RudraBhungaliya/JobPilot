import { prisma } from "@jobpilot/database";
import type { ApplicationStatus } from "@jobpilot/database";
import { getEnv } from "../../config/env.js";
import { AppError } from "../../core/errors/AppError.js";
import type { JobScorecard } from "../agent/evaluation/evaluation.types.js";
import jobLiveness, { parseTrustedPosting } from "../sources/job-liveness.service.js";
import jobMatchingService from "./job-matching.service.js";

/** The job may not be queued. The message is written for the candidate. */
export class JobNotEligibleError extends AppError {
    constructor(message: string, code: GateCode) {
        super(message, 422, code);
        this.name = "JobNotEligibleError";
    }
}

export type GateCode = "ALREADY_APPLIED" | "UNTRUSTED_SOURCE" | "DAILY_LIMIT" | "PROFILE_INCOMPLETE" | "NOT_SUITABLE" | "LOW_MATCH" | "JOB_CLOSED" | "NOT_VERIFIED";
export type GateResult =
    | { eligible: true; scorecard: JobScorecard }
    | { eligible: false; code: GateCode; message: string; scorecard?: JobScorecard };

/** The employer has the application, whatever happened to it afterwards. */
export const SENT_STATUSES: ApplicationStatus[] = ["SUBMITTED", "APPLIED", "INTERVIEW", "OFFER", "REJECTED"];

/** The candidate or the employer ended it, so nothing may be sent any more. */
export const CLOSED_STATUSES: ApplicationStatus[] = ["WITHDRAWN", "ARCHIVED", "REJECTED"];

export interface GateOptions {
    applicationId?: string;
    /** A search loop can ask for more than the general minimum, never for less. */
    minimumScore?: number;
}

export interface GateJob {
    title: string;
    company: string;
    location: string;
    url: string;
    description?: string | null;
    workMode?: string | null;
}

/**
 * Decides whether an application may enter the queue. ApplicationQueueService
 * asks it for every new entry, so nothing can be queued around it.
 */
class JobGateService {
    async queuedToday(userId: string, exceptApplicationId?: string): Promise<number> {
        const startOfDay = new Date();
        startOfDay.setHours(0, 0, 0, 0);
        return prisma.applicationQueue.count({ where: { userId, createdAt: { gte: startOfDay }, applicationId: exceptApplicationId ? { not: exceptApplicationId } : undefined } });
    }

    /** The stored opening of a job, and the board it belongs to. */
    async findOpening(job: Pick<GateJob, "url" | "company">) {
        const opening = await prisma.jobOpening.findFirst({ where: { OR: [{ url: job.url }, { applyUrl: job.url }] }, orderBy: { lastSeenAt: "desc" } });
        if (opening) return { opening, boardKey: opening.boardKey };
        // Employers that show Greenhouse jobs on their own site, for example stripe.com/jobs?gh_jid=1
        const board = /[?&]gh_jid=\d+/.test(job.url)
            ? await prisma.jobBoard.findFirst({ where: { source: "greenhouse", company: { equals: job.company, mode: "insensitive" } } })
            : null;
        return { opening: null, boardKey: board?.key ?? null };
    }

    async evaluate(userId: string, job: GateJob, { applicationId, minimumScore = 0 }: GateOptions = {}): Promise<GateResult> {
        const { MAX_DAILY_QUEUE, MIN_QUEUE_MATCH_SCORE } = getEnv();
        const minimum = Math.max(MIN_QUEUE_MATCH_SCORE, minimumScore);
        const { opening, boardKey } = await this.findOpening(job);

        if (!parseTrustedPosting(job.url, boardKey)) {
            return { eligible: false, code: "UNTRUSTED_SOURCE", message: "Auto-apply works only with jobs on Greenhouse, Lever, Ashby and Workday. Apply to this one on the employer's site." };
        }

        // The same opening can be saved twice, under its own address and its application address.
        const urls = [job.url, opening?.url, opening?.applyUrl].filter((url): url is string => Boolean(url));
        if (await prisma.application.count({ where: { userId, status: { in: SENT_STATUSES }, job: { url: { in: urls } } } }) > 0) {
            return { eligible: false, code: "ALREADY_APPLIED", message: "You have already applied to this job." };
        }
        // Sent without a confirmation, under another record of the same job. The candidate has to settle that one first.
        const unconfirmed = { userId, id: applicationId ? { not: applicationId } : undefined, status: { notIn: CLOSED_STATUSES }, checkpoint: { submitAttempted: true }, job: { url: { in: urls } } };
        if (await prisma.application.count({ where: unconfirmed }) > 0) {
            return { eligible: false, code: "ALREADY_APPLIED", message: "You may have applied to this job already. First answer whether that application arrived." };
        }

        let scorecard: JobScorecard;
        try {
            const candidate = await jobMatchingService.getRealCandidateContext(userId);
            scorecard = jobMatchingService.matchJob(candidate, {
                ...job,
                description: opening?.description || job.description,
                allLocations: opening?.allLocations,
                publishedAt: opening?.publishedAt,
            });
        } catch (error) {
            return { eligible: false, code: "PROFILE_INCOMPLETE", message: error instanceof Error ? error.message : "Complete your profile before applying." };
        }
        if (scorecard.unsuitable) {
            return { eligible: false, code: "NOT_SUITABLE", message: `This job does not fit your profile. ${scorecard.unsuitable.message}`, scorecard };
        }
        if (scorecard.matchScore < minimum) {
            return { eligible: false, code: "LOW_MATCH", message: `This job matches your profile ${scorecard.matchScore}%. At least ${minimum}% is needed to auto-apply.`, scorecard };
        }
        if (await this.queuedToday(userId, applicationId) >= MAX_DAILY_QUEUE) {
            return { eligible: false, code: "DAILY_LIMIT", message: `You have reached today's limit of ${MAX_DAILY_QUEUE} queued applications.`, scorecard };
        }

        const liveness = await jobLiveness.check(job.url, boardKey);
        if (liveness === "closed") {
            if (opening) await prisma.jobOpening.updateMany({ where: { id: opening.id, closedAt: null }, data: { closedAt: new Date() } });
            return { eligible: false, code: "JOB_CLOSED", message: "The employer has closed this job.", scorecard };
        }
        if (liveness === "unknown") {
            return { eligible: false, code: "NOT_VERIFIED", message: "The employer's job board did not confirm that this job is still open. Try again in a few minutes.", scorecard };
        }
        return { eligible: true, scorecard };
    }

    /** Throws JobNotEligibleError when the application may not be queued. */
    async assertQueueable(userId: string, applicationId: string, minimumScore?: number): Promise<void> {
        const application = await prisma.application.findFirst({ where: { id: applicationId, userId }, include: { job: { include: { company: true } } } });
        if (!application) throw new AppError("Application not found.", 404);
        const { job } = application;
        const result = await this.evaluate(userId, { ...job, company: job.company.name }, { applicationId, minimumScore });
        if (result.scorecard) {
            await prisma.application.update({ where: { id: applicationId }, data: { matchScore: result.scorecard.matchScore, scorecard: result.scorecard as object } });
        }
        if (!result.eligible) throw new JobNotEligibleError(result.message, result.code);
    }
}

export default new JobGateService();
