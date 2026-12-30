import { prisma } from "@jobpilot/database";
import liveAtsService from "../sources/live-ats.service.js";
import loopExecutionEngine from "./loop-execution.engine.js";
import { getEnv } from "../../config/env.js";
import { AppError } from "../../core/errors/AppError.js";
import logger from "../../core/logger/logger.js";
import type { ApplicationStatus } from "@jobpilot/database";
import { SENT_STATUSES } from "../matching/job-gate.service.js";
import { findUploadedResume } from "../resume/uploaded-resume.js";
import type { CreateLoopDTO, UpdateLoopDTO } from "./loop.types.js";

/** Keeps a limit in its range. Zero, text and missing values become the default. */
const within = (value: unknown, min: number, max: number, fallback: number) => {
  const number = Math.round(Number(value));
  return Number.isFinite(number) && number > 0 ? Math.min(max, Math.max(min, number)) : fallback;
};
const applicationLimit = (value: unknown) => within(value, 1, getEnv().MAX_DAILY_QUEUE, getEnv().MAX_DAILY_QUEUE);
const discoveryLimit = (value: unknown) => within(value, 1, 200, 50);
const matchScore = (value: unknown) => within(value, getEnv().MIN_QUEUE_MATCH_SCORE, 100, getEnv().MIN_QUEUE_MATCH_SCORE);

const FIRST_RUN_GRACE_MS = 5 * 60 * 1000;

export class LoopService {
  async createLoop(userId: string, data: CreateLoopDTO) {
    if (!data.name || !data.targetJobTitles || data.targetJobTitles.length === 0) {
      throw new Error("Loop name and at least one target job title are required.");
    }

    const resume = await findUploadedResume(userId, data.resumeId);
    if (!resume) {
      throw new Error("Upload a resume before creating a search loop.");
    }

    const loop = await prisma.jobSearchLoop.create({
      data: {
        name: data.name,
        targetCountries: data.targetCountries || [],
        targetLocations: data.targetLocations || [],
        targetJobTitles: data.targetJobTitles,
        excludedCompanies: data.excludedCompanies || [],
        includedCompanies: data.includedCompanies || [],
        remotePreference: data.remotePreference || null,
        experienceLevel: data.experienceLevel || null,
        employmentTypes: data.employmentTypes || ["FULL_TIME"],
        minimumCompensation: data.minimumCompensation ?? null,
        maximumCompensation: data.maximumCompensation,
        targetTiers: data.targetTiers || [],
        autoApplyEnabled: data.autoApplyEnabled ?? false,
        dailyApplicationLimit: applicationLimit(data.dailyApplicationLimit),
        dailyDiscoveryLimit: discoveryLimit(data.dailyDiscoveryLimit),
        minimumMatchScore: matchScore(data.minimumMatchScore),
        priorityStrategy: data.priorityStrategy || "RELEVANCE",
        resumeId: resume.id,
        userId,
        // The app starts the first run itself. The scheduler steps in only if that did not happen.
        nextRunAt: new Date(Date.now() + FIRST_RUN_GRACE_MS),
      },
      include: {
        resume: true,
      },
    });

    return loop;
  }

  async getLoops(userId: string) {
    const loops = await prisma.jobSearchLoop.findMany({
      where: { userId },
      include: {
        resume: true,
      },
      orderBy: { createdAt: "desc" },
    });

    const applications = await prisma.application.findMany({
      where: { userId, status: { not: "ARCHIVED" }, job: { tags: { hasSome: loops.map((loop) => loop.name) } } },
      select: { status: true, job: { select: { tags: true } } },
    });

    return loops.map((loop) => {
      const count = (...statuses: ApplicationStatus[]) =>
        applications.filter(({ status, job }) => statuses.includes(status) && job.tags.includes(loop.name)).length;
      return {
        ...loop,
        realtimeStats: {
          appliedCount: count(...SENT_STATUSES),
          inProgressCount: count("QUEUED", "RUNNING", "TAILORING", "RESUMED", "READY_TO_SUBMIT", "SUBMITTING", "RETRYING"),
          waitingUserCount: count("WAITING_FOR_USER", "VERIFICATION_PENDING", "REVIEW_REQUIRED"),
          // Only jobs that are still open and fit. The stored number counts every job ever saved.
          discoveredCount: applications.filter(({ job }) => job.tags.includes(loop.name)).length,
          interviewCount: count("INTERVIEW", "OFFER"),
        },
      };
    });
  }

  async getLoopById(userId: string, loopId: string) {
    const loop = await prisma.jobSearchLoop.findFirst({
      where: { id: loopId, userId },
      include: {
        resume: true,
      },
    });

    if (!loop) {
      throw new AppError("Job search loop not found.", 404, "NOT_FOUND");
    }

    return loop;
  }

  async updateLoop(userId: string, loopId: string, data: UpdateLoopDTO) {
    const existing = await prisma.jobSearchLoop.findFirst({
      where: { id: loopId, userId },
    });

    if (!existing) {
      throw new AppError("Job search loop not found.", 404, "NOT_FOUND");
    }

    if (data.resumeId && (await findUploadedResume(userId, data.resumeId))?.id !== data.resumeId) {
      throw new Error("That resume was not found. Upload it again.");
    }

    // Jobs carry the name of the loop that found them, so they follow a new name.
    const newName = data.name?.trim();
    if (newName && newName !== existing.name) {
      const found = await prisma.job.findMany({ where: { userId, tags: { has: existing.name } }, select: { id: true, tags: true } });
      const shared = await prisma.jobSearchLoop.count({ where: { userId, name: existing.name, id: { not: loopId } } }) > 0;
      await prisma.$transaction(found.map(({ id, tags }) => prisma.job.update({
        where: { id },
        data: { tags: [...new Set([...tags.filter((tag) => shared || tag !== existing.name), newName])] },
      })));
    }

    const updated = await prisma.jobSearchLoop.update({
      where: { id: loopId },
      data: {
        ...(newName && { name: newName }),
        ...(data.status && { status: data.status }),
        ...(data.targetCountries && { targetCountries: data.targetCountries }),
        ...(data.targetLocations && { targetLocations: data.targetLocations }),
        ...(data.targetJobTitles && { targetJobTitles: data.targetJobTitles }),
        ...(data.excludedCompanies && { excludedCompanies: data.excludedCompanies }),
        ...(data.includedCompanies && { includedCompanies: data.includedCompanies }),
        ...(data.remotePreference && { remotePreference: data.remotePreference }),
        ...(data.experienceLevel && { experienceLevel: data.experienceLevel }),
        ...(data.employmentTypes && { employmentTypes: data.employmentTypes }),
        ...(data.minimumCompensation !== undefined && { minimumCompensation: data.minimumCompensation }),
        ...(data.maximumCompensation !== undefined && { maximumCompensation: data.maximumCompensation }),
        ...(data.targetTiers && { targetTiers: data.targetTiers }),
        ...(data.autoApplyEnabled !== undefined && { autoApplyEnabled: data.autoApplyEnabled }),
        ...(data.dailyApplicationLimit && { dailyApplicationLimit: applicationLimit(data.dailyApplicationLimit) }),
        ...(data.dailyDiscoveryLimit && { dailyDiscoveryLimit: discoveryLimit(data.dailyDiscoveryLimit) }),
        ...(data.minimumMatchScore !== undefined && { minimumMatchScore: matchScore(data.minimumMatchScore) }),
        ...(data.priorityStrategy && { priorityStrategy: data.priorityStrategy }),
        ...(data.resumeId && { resumeId: data.resumeId }),
      },
      include: {
        resume: true,
      },
    });

    return updated;
  }

  async deleteLoop(userId: string, loopId: string) {
    const existing = await prisma.jobSearchLoop.findFirst({
      where: { id: loopId, userId },
    });

    if (!existing) {
      throw new AppError("Job search loop not found.", 404, "NOT_FOUND");
    }

    await prisma.jobSearchLoop.delete({
      where: { id: loopId },
    });

    return { success: true, message: "Loop deleted successfully." };
  }

  async runLoop(userId: string, loopId: string, options: { syncPipeline?: boolean } = { syncPipeline: true }) {
    return loopExecutionEngine.executeLoop(loopId, userId, options);
  }

  async matchLoopJobs(userId: string, loopId: string, options: { persistApplications?: boolean } = { persistApplications: true }) {
    const { jobMatchingService } = await import("../matching/job-matching.service.js");
    return jobMatchingService.matchAndRankLoopJobs(loopId, userId, options);
  }

  async getLoopMatches(userId: string, loopId: string) {
    const { jobMatchingService } = await import("../matching/job-matching.service.js");
    return jobMatchingService.matchAndRankLoopJobs(loopId, userId, { persistApplications: false });
  }

  async syncLoopPipeline(userId: string, loopId: string, options: { forceQueue?: boolean } = {}) {
    const { pipelineSyncService } = await import("../application/pipeline-sync.service.js");
    return pipelineSyncService.syncLoop(loopId, userId, options);
  }

  async getLoopPipelineStats(userId: string, loopId: string) {
    const { pipelineSyncService } = await import("../application/pipeline-sync.service.js");
    return pipelineSyncService.getPipelineStats(userId, loopId);
  }
}

export default new LoopService();


