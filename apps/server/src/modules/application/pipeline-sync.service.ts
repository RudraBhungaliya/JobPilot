import { prisma } from "@jobpilot/database";
import ApplicationStateMachine from "./application-state-machine.js";
import applicationQueueService from "../queue/application-queue.service.js";
import jobGate, { JobNotEligibleError, SENT_STATUSES, type GateCode } from "../matching/job-gate.service.js";
import { MIN_LISTED_SCORE } from "../matching/job-suitability.js";
import { getEnv } from "../../config/env.js";
import jobMatchingService from "../matching/job-matching.service.js";
import { findUploadedResume, isUploadedResume } from "../resume/uploaded-resume.js";
import eventEmitter from "../../core/events/event.emitter.js";
import type { ApplicationStatus } from "@jobpilot/database";
import { AppError } from "../../core/errors/AppError.js";
import logger from "../../core/logger/logger.js";
import type { JobScorecard, LoopCriteriaInput } from "../agent/evaluation/evaluation.types.js";

export interface SyncJobInput {
  userId: string;
  jobId: string;
  loopId?: string;
  resumeId?: string | null;
  autoApply?: boolean;
  priority?: number;
  /** The score that the loop asks for before a job may be queued. */
  minimumScore?: number;
}

export interface SyncJobResult {
  applicationId: string;
  jobId: string;
  status: string;
  created: boolean;
  queued: boolean;
  queueId?: string;
  /** Null when it could not be worked out. */
  matchScore: number | null;
}

export interface SkippedJob {
  jobId: string;
  title: string;
  code: GateCode;
  reason: string;
}

/** Refused for the queue, but still a real job that suits the candidate. */
const KEEP_WHEN_REFUSED = new Set<GateCode>(["UNTRUSTED_SOURCE", "LOW_MATCH", "DAILY_LIMIT", "NOT_VERIFIED"]);

/** The application is on its way, waits for the candidate or was sent. It must not enter the queue again. */
const NOT_QUEUEABLE = new Set<ApplicationStatus>([
  ...SENT_STATUSES, "PENDING", "QUEUED", "RUNNING", "TAILORING", "REVIEW_REQUIRED", "WAITING_FOR_USER", "RESUMED",
  "READY_TO_SUBMIT", "SUBMITTING", "VERIFICATION_PENDING", "RETRYING",
]);
/** Everything else was removed, withdrawn or has failed, and only the candidate can bring it back. */
const QUEUEABLE_BY_LOOP = new Set<ApplicationStatus>(["DISCOVERED", "MATCHED", "SAVED"]);

/** One run should not spend the whole day on a single employer. */
const MAX_PER_COMPANY = 2;

export interface SyncLoopResponse {
  success: boolean;
  loopId: string;
  loopName: string;
  totalEligibleJobs: number;
  newlyCreatedCount: number;
  newlyQueuedCount: number;
  savedCount: number;
  dailyLimit: number;
  appliedToday: number;
  remainingDailyQuota: number;
  autoApplyEnabled: boolean;
  applications: SyncJobResult[];
  /** Jobs that were not queued, and why. */
  skipped: SkippedJob[];
  message: string;
}

export class PipelineSyncService {
  /**
   * Sync a single discovered or matched job into the Application + Queue pipeline.
   * Guarantees consistent state transitions: DISCOVERED -> SAVED -> QUEUED.
   * Prevents duplicates idempotently.
   */
  async syncJobToApplication(input: SyncJobInput): Promise<SyncJobResult> {
    const { userId, jobId } = input;

    // 1. Fetch real Job record
    const job = await prisma.job.findUnique({
      where: { id: jobId },
      include: { company: true },
    });

    if (!job) {
      throw new Error(`Job "${jobId}" not found.`);
    }

    // Asked before anything is created, so a refused job leaves nothing in the pipeline
    const assertEligible = async (applicationId?: string) => {
      const gate = await jobGate.evaluate(userId, { ...job, company: job.company.name }, { applicationId, minimumScore: input.minimumScore });
      if (!gate.eligible) throw new JobNotEligibleError(gate.message, gate.code);
    };

    // 2. Check for existing Application record to prevent duplicates
    const existingApp = await prisma.application.findUnique({
      where: {
        userId_jobId: {
          userId,
          jobId,
        },
      },
    });

    if (existingApp) {
      // A search must not bring back what was removed; the candidate still can.
      if (NOT_QUEUEABLE.has(existingApp.status) || (input.loopId && !QUEUEABLE_BY_LOOP.has(existingApp.status))) {
        return {
          applicationId: existingApp.id,
          jobId,
          status: existingApp.status,
          created: false,
          queued: false,
          matchScore: existingApp.matchScore,
        };
      }

      if (input.autoApply) {
        await assertEligible(existingApp.id);
        if (existingApp.status === "DISCOVERED" || existingApp.status === "MATCHED") {
          await ApplicationStateMachine.transition({
            applicationId: existingApp.id,
            newStatus: "SAVED",
            reason: "Job bookmarked in application pipeline",
            actor: "SYSTEM",
          });
        }

        const queueRecord = await applicationQueueService.enqueue({
          applicationId: existingApp.id,
          userId,
          priority: input.priority ?? 0,
          minimumScore: input.minimumScore,
        });

        return {
          applicationId: existingApp.id,
          jobId,
          status: queueRecord ? "QUEUED" : "SAVED",
          created: false,
          queued: Boolean(queueRecord),
          queueId: queueRecord?.id,
          matchScore: existingApp.matchScore,
        };
      }

      // If autoApply is false and existingApp is in DISCOVERED or MATCHED, transition to SAVED
      if (existingApp.status === "DISCOVERED" || existingApp.status === "MATCHED") {
        await ApplicationStateMachine.transition({
          applicationId: existingApp.id,
          newStatus: "SAVED",
          reason: "Job bookmarked and saved in application pipeline",
          actor: "SYSTEM",
        });

        return {
          applicationId: existingApp.id,
          jobId,
          status: "SAVED",
          created: false,
          queued: false,
          matchScore: existingApp.matchScore,
        };
      }

      return {
        applicationId: existingApp.id,
        jobId,
        status: existingApp.status,
        created: false,
        queued: false,
        matchScore: existingApp.matchScore,
      };
    }

    if (input.autoApply) await assertEligible();

    // 3. Resolve user profile and valid resume
    const profile = await prisma.profile.findUnique({
      where: { userId },
      select: { id: true },
    });

    let effectiveResumeId = input.resumeId;
    if (!effectiveResumeId) {
      effectiveResumeId = (await findUploadedResume(userId))?.id;
    }

    if (!effectiveResumeId) {
      throw new Error(`User "${userId}" does not have a resume uploaded to associate with application.`);
    }

    // 4. Extract or evaluate match score & scorecard
    let matchScore: number | null = null;
    let scorecard: any = {};

    if (job.notes) {
      try {
        const parsed = JSON.parse(job.notes);
        if (typeof parsed.matchScore === "number") {
          matchScore = parsed.matchScore;
          scorecard = parsed;
        }
      } catch {
        // Fallback
      }
    }

    if (matchScore === null) {
      try {
        const context = await jobMatchingService.getRealCandidateContext(userId, effectiveResumeId);
        const evaluated = jobMatchingService.matchJob(context, {
          title: job.title,
          company: job.company.name,
          description: job.description,
          location: job.location,
          workMode: job.workMode,
          url: job.url,
        });
        matchScore = evaluated.matchScore;
        scorecard = evaluated;
      } catch (err) {
        logger.warn({ err, jobId }, "The match score could not be worked out");
      }
    }

    // 5. STEP 1: Create real Application record in DISCOVERED status
    const newApplication = await prisma.application.create({
      data: {
        userId,
        jobId,
        resumeId: effectiveResumeId,
        profileId: profile?.id || null,
        status: "DISCOVERED",
        matchScore,
        scorecard,
        companyKey: job.company?.name ? job.company.name.toLowerCase() : null,
      },
    });

    // 6. STEP 2: Transition DISCOVERED -> SAVED
    await ApplicationStateMachine.transition({
      applicationId: newApplication.id,
      newStatus: "SAVED",
      reason: "Job verified and saved to user's application pipeline",
      actor: "SYSTEM",
    });

    // 7. STEP 3: If autoApply requested, enqueue which transitions SAVED -> QUEUED and pushes to persistent queue
    if (input.autoApply) {
      const queueRecord = await applicationQueueService.enqueue({
        applicationId: newApplication.id,
        userId,
        priority: input.priority ?? 0,
          minimumScore: input.minimumScore,
      });

      return {
        applicationId: newApplication.id,
        jobId,
        status: queueRecord ? "QUEUED" : "SAVED",
        created: true,
        queued: Boolean(queueRecord),
        queueId: queueRecord?.id,
        matchScore,
      };
    }

    return {
      applicationId: newApplication.id,
      jobId,
      status: "SAVED",
      created: true,
      queued: false,
      matchScore,
    };
  }

  /**
   * Sync all discovered/matched jobs for a Job Search Loop.
   * - Enforces the loop's daily limit and the candidate's overall daily limit.
   * - Queues only jobs that pass JobGateService; skips jobs that do not fit the profile.
   * - Respects loop.autoApplyEnabled setting.
   * - Preserves DISCOVERED -> SAVED -> QUEUED lifecycle.
   * - Broadcasts realtime updates via SSE.
   * - Does NOT execute Playwright submission.
   */
  async syncLoop(loopId: string, userId: string, options: { forceQueue?: boolean } = {}): Promise<SyncLoopResponse> {
    const loop = await prisma.jobSearchLoop.findFirst({
      where: { id: loopId, userId },
      include: { resume: true },
    });

    if (!loop) {
      throw new AppError("Job search loop not found.", 404, "NOT_FOUND");
    }

    // 1. Calculate remaining daily application quota
    const queuedOrAppliedToday = await jobGate.queuedToday(userId);
    const dailyLimit = Math.min(loop.dailyApplicationLimit || 10, getEnv().MAX_DAILY_QUEUE);
    let remainingDailyQuota = Math.max(0, dailyLimit - queuedOrAppliedToday);

    const shouldAutoQueue = (loop.autoApplyEnabled || options.forceQueue === true);

    // The employer's form gets the file itself, so a resume without one cannot be used.
    const resumeId = !loop.resume || isUploadedResume(loop.resume) ? loop.resumeId : (await findUploadedResume(userId))?.id ?? null;
    if (shouldAutoQueue && !resumeId) throw new Error("Upload a resume before this loop can apply to jobs.");

    // 2. Fetch jobs discovered by this loop (tagged with loop name or created by this user)
    const jobs = await prisma.job.findMany({
      where: {
        userId,
        tags: { has: loop.name },
      },
      include: { company: true },
      orderBy: { createdAt: "desc" },
    });

    // Scores saved with a job can be older than the profile, so they are worked out again.
    const candidate = await jobMatchingService.getRealCandidateContext(userId, resumeId);
    const scores = new Map<string, number>();
    // Jobs from earlier runs may be gone. Only those that an employer still lists are used.
    const urls = jobs.map((job) => job.url);
    const listed = await prisma.jobOpening.findMany({
      where: { closedAt: null, OR: [{ url: { in: urls } }, { applyUrl: { in: urls } }] },
      select: { url: true, applyUrl: true },
    });
    const misplaced: string[] = [];
    const listedUrls = new Set(listed.flatMap((opening) => [opening.url, opening.applyUrl]));
    const suitableJobs = jobs.filter((job) => {
      if (!listedUrls.has(job.url)) return false;
      const scorecard = jobMatchingService.matchJob(candidate, { ...job, company: job.company.name }, { targetJobTitles: loop.targetJobTitles });
      scores.set(job.id, scorecard.matchScore);
      if (scorecard.unsuitable) misplaced.push(job.id);
      return !scorecard.unsuitable && scorecard.matchScore >= MIN_LISTED_SCORE;
    });

    // Saved before the loop or the profile changed. They stay in the queue if the candidate chose them, but not under this loop.
    for (const job of jobs.filter(({ id }) => misplaced.includes(id))) {
      const sent = await prisma.application.count({ where: { jobId: job.id, status: { in: SENT_STATUSES } } });
      if (sent === 0) await prisma.job.update({ where: { id: job.id }, data: { tags: job.tags.filter((tag) => tag !== loop.name) } });
    }

    // 3. Sort jobs by matchScore descending (prioritize best matches for quota allocation)
    const sortedJobs = suitableJobs.sort((a, b) => scores.get(b.id)! - scores.get(a.id)!);

    const syncedResults: SyncJobResult[] = [];
    const skipped: SkippedJob[] = [];
    let newlyCreatedCount = 0;
    let newlyQueuedCount = 0;
    let savedCount = 0;

    const queuedPerCompany = new Map<string, number>();

    // 4. Process each eligible job
    for (const job of sortedJobs) {
      // Determine if this job can be queued under remaining daily quota
      const queuedHere = queuedPerCompany.get(job.company.name) ?? 0;
      const canQueueThisJob = shouldAutoQueue && remainingDailyQuota > 0 && queuedHere < MAX_PER_COMPANY;

      try {
        const sync = (autoApply: boolean) => this.syncJobToApplication({
          userId,
          jobId: job.id,
          loopId: loop.id,
          resumeId,
          minimumScore: loop.minimumMatchScore,
          autoApply,
          priority: 0,
        });
        const result = await sync(canQueueThisJob).catch((error) => {
          if (!(error instanceof JobNotEligibleError)) throw error;
          skipped.push({ jobId: job.id, title: job.title, code: error.code as GateCode, reason: error.message });
          // Still worth saving when the candidate can apply on the employer's own site.
          return KEEP_WHEN_REFUSED.has(error.code as GateCode) ? sync(false) : null;
        });
        if (!result) continue;

        syncedResults.push(result);

        if (result.created) newlyCreatedCount++;
        if (result.queued) {
          newlyQueuedCount++;
          queuedPerCompany.set(job.company.name, queuedHere + 1);
          remainingDailyQuota--;
        } else if (result.status === "SAVED") {
          savedCount++;
        }
      } catch (jobErr) {
        logger.warn("PipelineSyncService: error syncing job to application", {
          jobId: job.id,
          error: jobErr instanceof Error ? jobErr.message : String(jobErr),
        });
      }
    }

    // 5. Update loop's appliedCount in database
    if (newlyQueuedCount > 0) {
      await prisma.jobSearchLoop.update({
        where: { id: loop.id },
        data: {
          appliedCount: { increment: newlyQueuedCount },
        },
      });
    }

    // 6. Each application has already announced its own status. This refreshes the totals.
    eventEmitter.emit({ type: "dashboard.stats_updated", userId, timestamp: new Date().toISOString() });

    const message = shouldAutoQueue
      ? `Pipeline synced: ${newlyQueuedCount} application(s) queued for submission, ${savedCount} saved. Daily quota remaining: ${remainingDailyQuota}/${dailyLimit}.`
      : `Pipeline synced: ${savedCount} application(s) saved in review pipeline (auto-apply disabled).`;

    logger.info("PipelineSyncService: loop sync completed", {
      loopId: loop.id,
      userId,
      newlyCreatedCount,
      newlyQueuedCount,
      savedCount,
      remainingDailyQuota,
    });

    return {
      success: true,
      loopId: loop.id,
      loopName: loop.name,
      totalEligibleJobs: sortedJobs.length,
      newlyCreatedCount,
      newlyQueuedCount,
      savedCount,
      dailyLimit,
      appliedToday: queuedOrAppliedToday + newlyQueuedCount,
      remainingDailyQuota,
      autoApplyEnabled: loop.autoApplyEnabled,
      applications: syncedResults,
      skipped,
      message,
    };
  }

  /**
   * Get current pipeline statistics for a user and loop.
   */
  async getPipelineStats(userId: string, loopId?: string) {
    const [
      totalApplications,
      queuedCount,
      runningCount,
      submittedCount,
      savedCount,
      waitingUserCount,
      appliedTodayCount,
      userJobCount,
      activeQueuesCount,
      cvCount,
      unreadNotificationsCount,
    ] = await Promise.all([
      prisma.application.count({ where: { userId, status: { not: "ARCHIVED" } } }),
      prisma.application.count({ where: { userId, status: "QUEUED" } }),
      prisma.application.count({ where: { userId, status: { in: ["RUNNING", "SUBMITTING", "TAILORING"] } } }),
      prisma.application.count({ where: { userId, status: { in: ["SUBMITTED", "APPLIED"] } } }),
      prisma.application.count({ where: { userId, status: "SAVED" } }),
      prisma.application.count({ where: { userId, status: "WAITING_FOR_USER" } }),
      jobGate.queuedToday(userId),
      prisma.job.count({ where: { userId } }),
      prisma.applicationQueue.count({ where: { userId, status: { in: ["QUEUED", "PROCESSING", "RETRYING", "WAITING_FOR_USER"] } } }),
      prisma.resume.count({ where: { userId } }),
      prisma.notification.count({ where: { userId, readAt: null } }),
    ]);

    // Query tier counts from database if available
    let tier1Mnc = 0;
    let tier2Unicorn = 0;
    let remoteTech = 0;
    let midMarket = 0;
    [tier1Mnc, tier2Unicorn, remoteTech, midMarket] = await Promise.all([
          prisma.job.count({
            where: {
              userId,
              OR: [
                { company: { tier: { in: ["TIER_1_MNC", "TIER_1", "MNC", "S"] } } },
                { tags: { has: "tier-1" } },
              ],
            },
          }),
          prisma.job.count({
            where: {
              userId,
              OR: [
                { company: { tier: { in: ["TIER_2_UNICORN", "TIER_2", "UNICORN", "SEMI_MNC", "A"] } } },
                { tags: { has: "unicorn" } },
              ],
            },
          }),
          prisma.job.count({
            where: {
              userId,
              OR: [
                { workMode: "REMOTE" },
                { location: { contains: "Remote", mode: "insensitive" } },
              ],
            },
          }),
          prisma.job.count({
            where: {
              userId,
              OR: [
                { company: { tier: { in: ["TIER_3_MIDMARKET", "TIER_3", "MIDMARKET", "B"] } } },
                { tags: { has: "midmarket" } },
              ],
            },
          }),
        ]);

    let dailyLimit = 0;
    if (loopId) {
      const loop = await prisma.jobSearchLoop.findFirst({
        where: { id: loopId, userId },
        select: { dailyApplicationLimit: true, autoApplyEnabled: true },
      });
      if (!loop) throw new AppError("Job search loop not found.", 404, "NOT_FOUND");
      if (loop.autoApplyEnabled) dailyLimit = loop.dailyApplicationLimit;
    } else if (prisma.jobSearchLoop?.findMany) {
      const activeLoops = await prisma.jobSearchLoop.findMany({
        where: { userId, status: "ACTIVE" },
        select: { dailyApplicationLimit: true, autoApplyEnabled: true },
      });
      dailyLimit = activeLoops.reduce((sum, loop) => sum + (loop.autoApplyEnabled ? loop.dailyApplicationLimit : 0), 0);
    }

    dailyLimit = Math.min(dailyLimit, getEnv().MAX_DAILY_QUEUE);

    const totalMatches = userJobCount;

    return {
      totalApplications,
      queuedCount,
      runningCount,
      submittedCount,
      savedCount,
      waitingUserCount,
      appliedTodayCount,
      dailyLimit,
      remainingDailyQuota: Math.max(0, dailyLimit - appliedTodayCount),
      maxDailyQueue: getEnv().MAX_DAILY_QUEUE,
      minMatchScore: getEnv().MIN_QUEUE_MATCH_SCORE,
      totalMatches,
      activeQueuesCount,
      cvCount,
      unreadNotificationsCount,
      tierBreakdown: {
        tier1Mnc,
        tier2Unicorn,
        remoteTech,
        midMarket,
        total: tier1Mnc + tier2Unicorn + remoteTech + midMarket,
      },
    };
  }
}

export const pipelineSyncService = new PipelineSyncService();
export default pipelineSyncService;
