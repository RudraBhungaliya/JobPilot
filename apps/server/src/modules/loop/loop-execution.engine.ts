import { prisma, type LoopStatus } from "@jobpilot/database";
import { MIN_LISTED_SCORE, buildCandidateFit, findUnsuitable, roleFitScore, vacancyKey, type CandidateFit } from "../matching/job-suitability.js";
import { AUTO_APPLY_SOURCES, EMPLOYER_SOURCES } from "../sources/live-ats.service.js";
import liveAtsService from "../sources/live-ats.service.js";
import type { SourceJob } from "../sources/source.types.js";
import jobMatchingService from "../matching/job-matching.service.js";
import { AppError } from "../../core/errors/AppError.js";
import logger from "../../core/logger/logger.js";
import eventEmitter from "../../core/events/event.emitter.js";
import notificationService from "../notification/notification.service.js";

export interface LoopExecutionResult {
  loopId: string;
  loopName: string;
  status: "SUCCESS" | "FAILED" | "SKIPPED";
  discoveredCount: number;
  newlyPersistedCount: number;
  error?: string;
  executedAt: Date;
}

export interface RunLoopResponse {
  success: boolean;
  loop: any;
  discoveredCount: number;
  newlyPersistedCount: number;
  dispatchedCount: number;
  pipelineSync?: any;
  jobs: Array<SourceJob & {
    matchScore?: number;
    matchedSkills?: string[];
    missingSkills?: string[];
    companyTier?: string;
    rank?: number;
  }>;
  message?: string;
}

const MAX_SIMILAR_JOBS = 20;
/** A failed search is usually a job board or network problem, so it is tried again soon. */
const RETRY_AFTER_ERROR_MS = 60 * 60 * 1000;

class LoopDeletedError extends Error {
  constructor() {
    super("This search loop was deleted.");
  }
}

export class LoopExecutionEngine {
  private timer: NodeJS.Timeout | null = null;
  private isProcessingDueLoops = false;
  private checkIntervalMs = 60 * 1000; // default 60 seconds
  private lastSchedulerRunAt: Date | null = null;
  private readonly running = new Map<string, Promise<RunLoopResponse>>();

  /** A loop that is already running is not started twice: both would save the same jobs. */
  executeLoop(loopId: string, userId?: string, options?: { syncPipeline?: boolean }): Promise<RunLoopResponse> {
    // The candidate is part of the key, so nobody receives the result of somebody else's loop.
    const key = `${userId ?? ""}:${loopId}`;
    const current = this.running.get(key);
    if (current) return current;
    const run = this.runLoop(loopId, userId, options).finally(() => this.running.delete(key));
    this.running.set(key, run);
    return run;
  }

  /** The candidate can pause or delete a loop while it runs. */
  private async currentStatus(loopId: string): Promise<LoopStatus> {
    const loop = await prisma.jobSearchLoop.findFirst({ where: { id: loopId }, select: { status: true } });
    if (!loop) throw new LoopDeletedError();
    return loop.status;
  }

  /**
   * Execute live discovery for an individual Job Search Loop.
   * - Queries live ATS sources using saved loop filters.
   * - Deduplicates jobs and persists new real jobs in PostgreSQL.
   * - Updates lastRunAt, nextRunAt, discoveredCount.
   * - Sets status to ERROR if a fatal failure occurs.
   * - Does NOT submit applications without explicit candidate approval.
   */
  private async runLoop(
    loopId: string,
    userId?: string,
    options?: { syncPipeline?: boolean }
  ): Promise<RunLoopResponse> {
    const loop = await prisma.jobSearchLoop.findFirst({
      where: userId ? { id: loopId, userId } : { id: loopId },
      include: { resume: true },
    });

    if (!loop) {
      throw new AppError("Job search loop not found.", 404, "NOT_FOUND");
    }

    try {
      eventEmitter.emit({
        type: "loop.started",
        userId: loop.userId,
        loopId: loop.id,
        loopName: loop.name,
        timestamp: new Date().toISOString(),
      });

      // 1. Gather search keywords from targetJobTitles
      const targetTitles = loop.targetJobTitles;
      if (targetTitles.length === 0) throw new Error("This loop has no target job titles.");

      // 2. Gather locations from targetLocations or targetCountries
      const targetLocations = loop.targetLocations.length > 0
        ? loop.targetLocations
        : loop.targetCountries;

      // 3. Determine remote constraint
      const remote = loop.remotePreference === "REMOTE_ONLY"
        ? true
        : loop.remotePreference === "ONSITE"
          ? false
          : undefined;

      // 4. Query live ATS sources (reusing existing LiveAtsService)
      const discoveredJobsMap = new Map<string, SourceJob>();
      let sourceSearchCount = 0;
      let sourceSearchFailures = 0;

      for (const title of targetTitles) {
        const locations: (string | undefined)[] = targetLocations.length > 0 ? targetLocations : [undefined];
        for (const loc of locations) {
          sourceSearchCount += 1;
          try {
            const results = await liveAtsService.searchAll({
              keyword: title,
              location: loc,
              remote,
            });

            for (const j of results) {
              const dedupeKey = (j.url || j.externalId || "").trim();
              if (dedupeKey && !discoveredJobsMap.has(dedupeKey)) {
                discoveredJobsMap.set(dedupeKey, j);
              }
            }
          } catch (searchErr) {
            sourceSearchFailures += 1;
            logger.warn("LoopExecutionEngine: live ATS search error for title/location", {
              loopId: loop.id,
              title,
              location: loc,
              error: searchErr instanceof Error ? searchErr.message : String(searchErr),
            });
          }
        }
      }
      if (sourceSearchCount > 0 && sourceSearchFailures === sourceSearchCount) {
        throw new Error("All live job source searches failed for this loop.");
      }

      // 5. Filter out excluded companies and apply included companies
      const excluded = (loop.excludedCompanies || []).map((c) => c.toLowerCase().trim()).filter(Boolean);
      const included = (loop.includedCompanies || []).map((c) => c.toLowerCase().trim()).filter(Boolean);

      const allowed = (j: SourceJob) => {
        const comp = (j.company || "").toLowerCase().trim();
        if (!EMPLOYER_SOURCES.includes(j.source)) return false;
        if (excluded.some((ex) => comp.includes(ex))) {
          return false;
        }
        if (included.length > 0 && !included.some((inc) => comp.includes(inc))) {
          return false;
        }
        return true;
      };
      const candidateJobs = Array.from(discoveredJobsMap.values()).filter(allowed);

      // 6. Connect newly discovered real jobs to candidate's actual profile/resume
      const candidateContext = await jobMatchingService.getRealCandidateContext(loop.userId, loop.resumeId);

      const loopCriteria = {
        targetJobTitles: loop.targetJobTitles,
        targetLocations: loop.targetLocations,
        targetCountries: loop.targetCountries,
        remotePreference: loop.remotePreference,
        experienceLevel: loop.experienceLevel,
        employmentTypes: loop.employmentTypes,
        minimumCompensation: loop.minimumCompensation,
        maximumCompensation: loop.maximumCompensation,
        targetTiers: loop.targetTiers,
        priorityStrategy: loop.priorityStrategy,
      };

      // Match and rank candidate jobs against candidate profile and loop criteria
      const vacancies = new Set<string>();
      const rankSuitable = (found: SourceJob[]) => jobMatchingService.matchAndRankJobs(
        candidateContext,
        found.map((j) => ({
          externalId: j.externalId,
          source: j.source,
          title: j.title,
          company: j.company,
          description: j.description,
          location: j.location || "",
          allLocations: j.allLocations,
          workMode: j.workMode,
          publishedAt: j.publishedAt,
          url: j.url,
        })),
        loopCriteria,
      ).filter(({ job, scorecard }) => {
        // Only jobs the candidate could get are saved, and each vacancy once.
        if (scorecard.unsuitable || scorecard.matchScore < MIN_LISTED_SCORE) return false;
        const key = vacancyKey(job);
        return vacancies.has(key) ? false : vacancies.add(key);
      });
      const rankedCandidateJobs = rankSuitable(candidateJobs);

      // Few employers use exactly the wanted title. Free places go to the same kind of
      // work at the candidate's level, on boards where the application can be automated.
      const readyToApply = rankedCandidateJobs.filter(({ job }) => AUTO_APPLY_SOURCES.includes(job.source ?? "")).length;
      if (readyToApply < loop.dailyApplicationLimit) {
        const fit = buildCandidateFit(candidateContext, loop.targetJobTitles);
        const similar = await this.findSimilarJobs(fit, targetLocations, remote);
        const unseen = similar.filter((j) => allowed(j) && !discoveredJobsMap.has(j.url.trim()));
        for (const j of unseen) discoveredJobsMap.set(j.url.trim(), j);
        rankedCandidateJobs.push(...rankSuitable(unseen).slice(0, MAX_SIMILAR_JOBS));
      }

      // Deduplicate against PostgreSQL database and persist real jobs
      const discoveryLimit = loop.dailyDiscoveryLimit || 50;
      let newlyPersistedCount = 0;

      for (const rankedItem of rankedCandidateJobs) {
        if (newlyPersistedCount >= discoveryLimit) {
          break;
        }

        const job = rankedItem.job;
        const scorecard = rankedItem.scorecard;

        if (!job.url || !job.title || !job.company) {
          continue;
        }

        // Deduplication check: Has this job already been saved for this user?
        const existingJob = await prisma.job.findFirst({
          where: {
            userId: loop.userId,
            url: job.url,
          },
        });

        if (existingJob) {
          // Saved by an earlier search. Linked, so that this loop can use it too.
          if (!existingJob.tags.includes(loop.name)) {
            await prisma.job.update({ where: { id: existingJob.id }, data: { tags: { push: loop.name } } });
          }
          continue;
        }

        // Find or create the real Company record
        const companyName = job.company.trim();
        
        let company = await prisma.company.findUnique({
          where: {
            userId_name: {
              userId: loop.userId,
              name: companyName,
            },
          },
        });

        if (!company) {
          company = await prisma.company.create({
            data: {
              name: companyName,
              location: job.location || null,
              verifiedAts: job.source,
              tier: scorecard.companyTier,
              userId: loop.userId,
            },
          });
        }

        // Persist the real Job record with real match score and scorecard
        const isRemoteJob = (job.location || "").toLowerCase().includes("remote") ||
          (job.location || "").toLowerCase().includes("wfh");

        const details = discoveredJobsMap.get((job.url || "").trim());
        const createdJob = await prisma.job.create({
          data: {
            title: job.title,
            location: job.location || "",
            url: job.url,
            atsProvider: job.source,
            description: job.description || null,
            workMode: isRemoteJob ? "REMOTE" : details?.workMode?.toUpperCase() ?? null,
            salaryRange: details?.salaryText ?? null,
            status: "SAVED",
            tags: [
              loop.name,
              `score:${scorecard.matchScore}`,
              `tier:${scorecard.companyTier}`,
              `rank:${rankedItem.rank}`,
            ],
            notes: JSON.stringify(scorecard),
            companyId: company.id,
            userId: loop.userId,
          },
        });

        newlyPersistedCount++;

        try {
          eventEmitter.emit({
            type: "job.discovered",
            userId: loop.userId,
            jobId: createdJob.id,
            title: job.title,
            company: companyName,
            url: job.url,
            atsProvider: job.source,
            matchScore: scorecard.matchScore,
            timestamp: new Date().toISOString(),
          });
        } catch {
          // Non-blocking
        }
      }

      // 7. Calculate next run schedule (e.g., 24 hours later)
      const discoveredCount = rankedCandidateJobs.length;
      const now = new Date();
      const nextRunAt = new Date(now.getTime() + 24 * 60 * 60 * 1000);

      // 8. Update loop status, timestamps, and discovery count
      const status = await this.currentStatus(loop.id);
      const updatedLoop = await prisma.jobSearchLoop.update({
        where: { id: loop.id },
        data: {
          lastRunAt: now,
          nextRunAt,
          status: status === "ERROR" ? "ACTIVE" : status,
          discoveredCount: { increment: newlyPersistedCount },
        },
        include: {
          resume: true,
        },
      });

      logger.info("LoopExecutionEngine: loop execution completed", {
        loopId: loop.id,
        searchedTotal: candidateJobs.length,
        discoveredTotal: discoveredCount,
        newlyPersistedCount,
        nextRunAt,
      });

      try {
        eventEmitter.emit({
          type: "loop.completed",
          userId: loop.userId,
          loopId: loop.id,
          loopName: loop.name,
          discoveredCount,
          newlyPersistedCount,
          status: updatedLoop.status,
          timestamp: new Date().toISOString(),
        });

        if (newlyPersistedCount > 0) {
          await notificationService.create(loop.userId, {
            type: "SYSTEM",
            title: `Loop: ${newlyPersistedCount} new verified jobs discovered`,
            message: `Loop "${loop.name}" indexed ${newlyPersistedCount} new matched openings from verified ATS boards.`,
          }).catch(() => {});
        }
      } catch {
        // Non-blocking
      }

      // 9. Pipeline sync: connect discovered/matched jobs -> Application + Queue system (optional)
      let pipelineSyncSummary = undefined;
      if (options?.syncPipeline) {
        try {
          const { pipelineSyncService } = await import("../application/pipeline-sync.service.js");
          pipelineSyncSummary = await pipelineSyncService.syncLoop(loop.id, loop.userId);
        } catch (syncErr) {
          logger.warn("LoopExecutionEngine: pipeline sync error", {
            loopId: loop.id,
            error: syncErr instanceof Error ? syncErr.message : String(syncErr),
          });
        }
      }

      return {
        success: true,
        loop: updatedLoop,
        discoveredCount,
        newlyPersistedCount,
        dispatchedCount: pipelineSyncSummary?.newlyQueuedCount || 0,
        pipelineSync: pipelineSyncSummary,
        jobs: rankedCandidateJobs.slice(0, 20).map((r) => ({
          externalId: r.job.externalId,
          title: r.job.title,
          company: r.job.company,
          url: r.job.url || "",
          location: r.job.location || "",
          description: r.job.description || "",
          source: r.job.source,
          matchScore: r.scorecard.matchScore,
          matchedSkills: r.scorecard.matchedSkills,
          missingSkills: r.scorecard.missingSkills,
          companyTier: r.scorecard.companyTier,
          rank: r.rank,
        })),
        message: `Found ${discoveredCount} openings that fit your profile (${newlyPersistedCount} new jobs saved).`,
      };
    } catch (err: any) {
      // Safe error handling: log error and update loop status to ERROR
      logger.error("LoopExecutionEngine: fatal error executing loop", {
        loopId: loop.id,
        userId: loop.userId,
        error: err?.message || String(err),
      });

      try {
        const status = await this.currentStatus(loop.id);
        await prisma.jobSearchLoop.update({
          where: { id: loop.id },
          data: {
            status: status === "ACTIVE" ? "ERROR" : status,
            lastRunAt: new Date(),
            nextRunAt: new Date(Date.now() + RETRY_AFTER_ERROR_MS),
          },
        });
      } catch (dbErr) {
        // Deleted meanwhile, so there is nothing to report.
        if (dbErr instanceof LoopDeletedError) throw dbErr;
        logger.error("LoopExecutionEngine: failed to update loop to ERROR state", {
          loopId: loop.id,
          error: dbErr instanceof Error ? dbErr.message : String(dbErr),
        });
      }

      try {
        eventEmitter.emit({
          type: "loop.failed",
          userId: loop.userId,
          loopId: loop.id,
          loopName: loop.name,
          error: err?.message || String(err),
          timestamp: new Date().toISOString(),
        });

        await notificationService.create(loop.userId, {
          type: "SYSTEM",
          title: `Loop error: "${loop.name}"`,
          message: err?.message || "Job search loop encountered an error during discovery.",
        }).catch(() => {});
      } catch {
        // Non-blocking
      }

      throw err;
    }
  }

  private async findSimilarJobs(fit: CandidateFit, locations: string[], remote?: boolean): Promise<SourceJob[]> {
    if (fit.targetTitles.length === 0) return [];
    const found: SourceJob[] = [];
    for (const location of locations.length > 0 ? locations : [undefined]) {
      const jobs = await liveAtsService.searchSources(
        // Few internships are open at a time, so those on employers' own sites are offered as well.
        fit.internshipsOnly ? EMPLOYER_SOURCES : AUTO_APPLY_SOURCES,
        { keyword: "", location, remote, indiaOnly: !location },
        500,
        (opening) => roleFitScore(fit, opening.title) >= (fit.internshipsOnly ? 60 : 90) && findUnsuitable(fit, opening) === null,
      ).catch((error) => {
        logger.warn("LoopExecutionEngine: similar jobs could not be searched", { location, error: String(error).slice(0, 200) });
        return [];
      });
      found.push(...jobs);
    }
    return [...new Map(found.map((job) => [job.url, job])).values()];
  }

  /**
   * Find and execute all active loops that are due according to their nextRunAt schedule.
   */
  async executeDueLoops(): Promise<LoopExecutionResult[]> {
    const now = new Date();
    this.lastSchedulerRunAt = now;

    let dueLoops: Array<{ id: string; name: string; userId: string }> = [];
    try {
      dueLoops = await prisma.jobSearchLoop.findMany({
        where: {
          status: { in: ["ACTIVE", "ERROR"] },
          OR: [
            { nextRunAt: null },
            { nextRunAt: { lte: now } },
          ],
        },
        select: {
          id: true,
          name: true,
          userId: true,
        },
      });
    } catch (dbErr: any) {
      logger.warn("LoopExecutionEngine: unable to query due loops (database offline or unreachable)", {
        error: dbErr?.message || String(dbErr),
      });
      return [];
    }

    if (!dueLoops || dueLoops.length === 0) {
      return [];
    }

    logger.info("LoopExecutionEngine: executing due loops", { count: dueLoops.length });

    const results: LoopExecutionResult[] = [];

    for (const loop of dueLoops) {
      try {
        // The jobs of a scheduled search reach the pipeline as well. Whether they are queued or
        // only saved is the loop's own setting, and nothing is sent without approval.
        const res = await this.executeLoop(loop.id, loop.userId, { syncPipeline: true });
        results.push({
          loopId: loop.id,
          loopName: loop.name,
          status: "SUCCESS",
          discoveredCount: res.discoveredCount,
          newlyPersistedCount: res.newlyPersistedCount,
          executedAt: new Date(),
        });
      } catch (err: any) {
        results.push({
          loopId: loop.id,
          loopName: loop.name,
          status: "FAILED",
          discoveredCount: 0,
          newlyPersistedCount: 0,
          error: err?.message || String(err),
          executedAt: new Date(),
        });
      }
    }

    return results;
  }

  /**
   * Start recurring background scheduler that checks for and runs due active loops.
   */
  startScheduler(intervalMs = 60 * 1000): void {
    if (this.timer) {
      return;
    }

    this.checkIntervalMs = intervalMs;
    this.timer = setInterval(async () => {
      if (this.isProcessingDueLoops) {
        return;
      }

      this.isProcessingDueLoops = true;
      try {
        await this.executeDueLoops();
      } catch (err: any) {
        logger.error("LoopExecutionEngine: periodic scheduler execution error", {
          error: err?.message || String(err),
        });
      } finally {
        this.isProcessingDueLoops = false;
      }
    }, this.checkIntervalMs);

    // unref allows the node event loop to terminate gracefully during tests or shutdown
    if (this.timer.unref) {
      this.timer.unref();
    }

    logger.info("LoopExecutionEngine scheduler initialized", {
      checkIntervalMs: this.checkIntervalMs,
    });
  }

  /**
   * Stop recurring background scheduler.
   */
  stopScheduler(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
      logger.info("LoopExecutionEngine scheduler stopped");
    }
  }

  getStatus(): {
    schedulerRunning: boolean;
    checkIntervalMs: number;
    isProcessing: boolean;
    lastSchedulerRunAt: Date | null;
  } {
    return {
      schedulerRunning: this.timer !== null,
      checkIntervalMs: this.checkIntervalMs,
      isProcessing: this.isProcessingDueLoops,
      lastSchedulerRunAt: this.lastSchedulerRunAt,
    };
  }
}

const loopExecutionEngine = new LoopExecutionEngine();
export default loopExecutionEngine;
