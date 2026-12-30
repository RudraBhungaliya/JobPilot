import { publicMessage } from "../../core/errors/public-message.js";
import { prisma } from "@jobpilot/database";
import { readScreenshot } from "./submission-proof.js";
import logger from "../../core/logger/logger.js";
import { remoteInputSchema } from "../browser/remote-browser.js";
import applyService, { LiveBrowserUnavailableError } from "../browser/apply.service.js";
import { browserFrom } from "../browser/everyday-browser.js";
import checkpoints from "./application-checkpoint.service.js";
import type { Request, Response } from "express";

import applicationService from "./application.service.js";
import {
    createApplicationSchema,
    updateApplicationSchema,
} from "./application.validators.js";
import jobGate, { JobNotEligibleError } from "../matching/job-gate.service.js";
import jobCleanup from "../matching/job-cleanup.service.js";
import notificationService from "../notification/notification.service.js";
import auditService from "../audit/audit.service.js";

class ApplicationController {
    async create(
        req: Request,
        res: Response,
    ) {
        const body = createApplicationSchema.parse(req.body);

        const application = await applicationService.createApplication(
            req.user.id,
            body,
        );

        return res.status(201).json({
            success: true,
            data: application,
        });
    }

    async getAll(
        req: Request,
        res: Response,
    ) {
        const applications = await applicationService.getApplications(
            req.user.id,
        );

        return res.status(200).json({
            success: true,
            data: applications,
        });
    }

    async getOne(
        req: Request,
        res: Response,
    ) {
        const id = Array.isArray(req.params.id)
            ? req.params.id[0]
            : req.params.id;

        const application = await applicationService.getApplication(id);

        if (!application) {
            return res.status(404).json({
                message: "Application not found.",
            });
        }

        if (!(await this.mayRead(req, application))) {
            return res.status(403).json({
                success: false,
                message: "Unauthorized: Valid session or valid scoped checkpoint token required.",
            });
        }

        return res.status(200).json({
            success: true,
            data: { ...application, checkpoint: await this.describeCheckpoint(application.id, application.userId, application.jobUrl) },
        });
    }

    /** The owner, or someone with the link from the email about this application. */
    private async mayRead(req: Request, application: { id: string; userId: string }): Promise<boolean> {
        if (req.user?.id && application.userId === req.user.id) return true;
        const token = (req.query?.token as string) || (req.headers["x-checkpoint-token"] as string);
        if (!token) return false;
        try {
            const { verifyCheckpointToken } = await import("../auth/auth.tokens.js");
            const verified = verifyCheckpointToken(token);
            return verified.applicationId === application.id && verified.userId === application.userId;
        } catch {
            return false;
        }
    }

    /** The picture of the employer's confirmation. */
    async confirmationPicture(req: Request, res: Response) {
        const application = await applicationService.getApplication(String(req.params.id));
        const picture = application && await this.mayRead(req, application) ? await readScreenshot(application.id) : null;
        if (!picture) return res.status(404).json({ success: false, message: "There is no picture of a confirmation." });
        return res.set("Cache-Control", "private, no-store").type("jpeg").send(Buffer.from(picture));
    }

    /** Where the application stopped and what the candidate can do about it. */
    private async describeCheckpoint(applicationId: string, userId: string, jobUrl?: string) {
        const { default: humanActionService } = await import("../human-action/human-action.service.js");
        const [checkpoint, [pending]] = await Promise.all([
            checkpoints.load(applicationId),
            humanActionService.getPendingActions(userId, applicationId),
        ]);
        if (!checkpoint && !pending) return null;
        return {
            kind: checkpoint?.kind ?? null,
            reason: checkpoint?.reason ?? null,
            url: checkpoint?.url ?? null,
            step: checkpoint?.step ?? null,
            pausedAt: checkpoint?.pausedAt ?? null,
            answers: checkpoint?.answers ?? {},
            questions: pending?.questions ?? [],
            signIn: checkpoint?.kind === "sign_in" && jobUrl ? await applyService.describeSignIn({ userId, applicationId, jobUrl }) : null,
            // Before the form is opened there is nothing to show in a window.
            liveBrowserAvailable: checkpoint !== null,
            remoteBrowser: applyService.isRemote(),
        };
    }

    async update(
        req: Request,
        res: Response,
    ) {
        const id = Array.isArray(req.params.id)
            ? req.params.id[0]
            : req.params.id;

        const existing = await applicationService.getApplication(id);
        if (!existing || existing.userId !== req.user.id) {
            return res.status(404).json({
                message: "Application not found.",
            });
        }

        const body = updateApplicationSchema.parse(req.body);

        const application = await applicationService.updateApplication(
            id,
            body,
        );

        return res.status(200).json({
            success: true,
            data: application,
        });
    }

    async resume(
        req: Request,
        res: Response,
    ) {
        const id = Array.isArray(req.params.id)
            ? req.params.id[0]
            : req.params.id;

        const existing = await applicationService.getApplication(id);
        if (!existing || existing.userId !== req.user.id) {
            return res.status(404).json({
                message: "Application not found.",
            });
        }

        const answers = req.body?.answers || req.body?.metadata || {};
        let resolvedAction = null;

        // 1. Resolve pending HumanAction if present (also transitions to RESUMED, enriches profile, and wakes queue)
        const { default: humanActionService } = await import("../human-action/human-action.service.js");
        const pending = await humanActionService.getPendingActions(req.user.id, id);

        if (pending.length > 0) {
            try {
                resolvedAction = await humanActionService.resolveAction(req.user.id, pending[0]!.id, answers);
            } catch (err: any) {
                return res.status(400).json({
                    success: false,
                    message: publicMessage(err, "Failed to resolve human action."),
                });
            }
        } else {
            const { syncAnswersToProfile } = await import("../human-action/profile-sync.helper.js");
            await syncAnswersToProfile(req.user.id, answers).catch(() => {});

            try {
                const { default: ApplicationStateMachine } = await import("./application-state-machine.js");
                await ApplicationStateMachine.transition({
                    applicationId: id,
                    newStatus: "RESUMED",
                    reason: "Application resumed by candidate.",
                    metadata: { answers },
                    actor: "USER",
                });
            } catch {
                await applicationService.updateApplication(id, {
                    status: "RESUMED",
                }).catch(() => applicationService.updateApplication(id, { status: "QUEUED" }));
            }

            try {
                const { applicationQueueService } = await import("../queue/application-queue.service.js");
                await applicationQueueService.resumeWaitingJob(id, answers);
                if (process.env.NODE_ENV !== "test") {
                    const { default: queueWorker } = await import("../queue/queue.worker.js");
                    void queueWorker.processNext().catch(() => {});
                }
            } catch {
                // Queue record may not exist
            }

            await auditService.create(req.user.id, {
                action: "USER_ACTION_COMPLETED",
                description: `User action completed for application ${id}.`,
                applicationId: id,
                jobId: existing.jobId,
            }).catch(() => {});
        }

        const updated = await applicationService.getApplication(id);

        return res.status(200).json({
            success: true,
            message: "Application resumed.",
            data: updated || existing,
            resolvedAction,
        });
    }

    async autoApply(
        req: Request,
        res: Response,
    ) {
        try {
            const { autoApplyService } = await import("./auto-apply.service.js");
            const result = await autoApplyService.initiateAutoApply(
                req.user.id,
                req.body,
            );

            return res.status(202).json({
                success: true,
                message: result.status === "WAITING_FOR_USER"
                    ? "This application is already waiting for your review."
                    : "Application added to the queue.",
                data: result,
            });
        } catch (error: any) {
            return res.status(error instanceof JobNotEligibleError ? error.statusCode : 400).json({
                success: false,
                code: error instanceof JobNotEligibleError ? error.code : undefined,
                message: publicMessage(error, "Failed to initiate auto-apply."),
            });
        }
    }

    async resolveCheckpoint(
        req: Request,
        res: Response,
    ) {
        try {
            const id = Array.isArray(req.params.id)
                ? req.params.id[0]
                : req.params.id;

            const existing = await applicationService.getApplication(id);
            if (!existing) {
                return res.status(404).json({
                    message: "Application not found.",
                });
            }

            const token = (req.query?.token as string) || (req.headers["x-checkpoint-token"] as string) || req.body?.token;
            let authorized = req.user?.id && existing.userId === req.user.id;

            if (!authorized && token) {
                try {
                    const { verifyCheckpointToken } = await import("../auth/auth.tokens.js");
                    const verified = verifyCheckpointToken(token);
                    if (verified.applicationId === id && verified.userId === existing.userId) {
                        authorized = true;
                    }
                } catch {
                    // Token invalid
                }
            }

            if (!authorized) {
                return res.status(403).json({
                    success: false,
                    message: "Unauthorized: Valid session or scoped checkpoint token required to resolve this checkpoint.",
                });
            }

            // Token Replay & Idempotency Guard:
            // If application is already SUBMITTED or APPLIED, reject replay attempts with 409 Conflict
            if (existing.status === "SUBMITTED" || existing.status === "APPLIED") {
                return res.status(409).json({
                    success: false,
                    message: "Checkpoint replay rejected: Application has already been submitted to the employer.",
                    status: existing.status,
                    confirmationCode: existing.confirmationCode,
                });
            }

            const targetUserId = existing.userId;

            // Check if there are any active pending human actions to resolve
            const { default: humanActionService } = await import("../human-action/human-action.service.js");
            const pendingActions = await humanActionService.getPendingActions(targetUserId, id);

            if (pendingActions.length === 0 && existing.status !== "WAITING_FOR_USER" && existing.status !== "REVIEW_REQUIRED") {
                return res.status(409).json({
                    success: false,
                    message: "Checkpoint replay rejected: This checkpoint action has already been resolved.",
                    status: existing.status,
                });
            }

            const answers = req.body?.answers || req.body?.metadata || { checkpoint: "RESOLVED" };

            // The candidate may have signed in in a tab of their own; the application continues there.
            const browser = browserFrom(req.get?.("sec-ch-ua"));
            const jobUrl = existing.jobUrl;
            if (browser && jobUrl && (await checkpoints.load(id))?.kind === "sign_in") {
                const target = { userId: targetUserId, applicationId: id, jobUrl };
                try {
                    await applyService.adoptOpenTab({ ...target, browser });
                } catch (error) {
                    // A session that JobPilot kept earlier does without the tab.
                    if (!(await applyService.describeSignIn(target)).signedIn) {
                        const unavailable = error instanceof LiveBrowserUnavailableError;
                        if (!unavailable) logger.error("Open tab could not be used", { applicationId: id, error: String(error).slice(0, 300) });
                        return res.status(unavailable ? 503 : 502).json({ success: false, message: unavailable ? error.message : "The employer's page could not be used. Please try again.", canUseSeparateWindow: unavailable && error.canUseSeparateWindow });
                    }
                }
            }

            // 1. Resolve pending human action (which also transitions -> RESUMED, syncs profile, and updates queue)
            if (pendingActions.length > 0) {
                const latest = pendingActions[0]!;
                await humanActionService.resolveAction(targetUserId, latest.id, answers);
            } else {
                const { syncAnswersToProfile } = await import("../human-action/profile-sync.helper.js");
                await syncAnswersToProfile(targetUserId, answers).catch(() => {});

                try {
                    const { default: ApplicationStateMachine } = await import("./application-state-machine.js");
                    await ApplicationStateMachine.transition({
                        applicationId: id,
                        newStatus: "RESUMED",
                        reason: "Verification checkpoint resolved by user.",
                        metadata: answers,
                        actor: "USER",
                    });
                } catch {
                    // Fallback
                }

                const { applicationQueueService } = await import("../queue/application-queue.service.js");
                await applicationQueueService.resumeWaitingJob(id, answers);
            }

            const updatedApp = await applicationService.getApplication(id);
            const currentStatus = updatedApp?.status || "RESUMED";

            return res.status(200).json({
                success: true,
                message: "Thank you. Your application continues from where it stopped.",
                data: updatedApp,
                status: currentStatus,
                confirmationCode: updatedApp?.confirmationCode,
            });
        } catch (error: any) {
            return res.status(400).json({
                success: false,
                message: publicMessage(error, "Failed to resolve checkpoint."),
            });
        }
    }

    async openLiveBrowser(req: Request, res: Response) {
        const id = String(req.params.id);
        const application = await prisma.application.findFirst({ where: { id, userId: req.user.id }, include: { job: true } });
        if (!application) return res.status(404).json({ success: false, message: "Application not found." });
        if (application.status !== "WAITING_FOR_USER") return res.status(409).json({ success: false, message: "This application is not waiting for you." });

        const checkpoint = await checkpoints.load(id);
        // The candidate is already signed in to Google in the browser that they use JobPilot with.
        const browser = req.body?.separateWindow === true ? undefined : browserFrom(req.get("sec-ch-ua"));
        try {
            const { adopted } = await applyService.openLiveBrowser({ userId: req.user.id, applicationId: id, jobUrl: application.job.url, url: checkpoint?.url ?? application.job.url, signIn: checkpoint?.kind === "sign_in", browser });
            return res.status(200).json({ success: true, remote: applyService.isRemote(), message: applyService.isRemote() ? "The employer's page is open." : adopted ? "JobPilot uses the employer's page that you already have open." : browser ? `The employer's page is open in a new ${browser} tab.` : "The employer's page is open in a new browser window." });
        } catch (error) {
            const unavailable = error instanceof LiveBrowserUnavailableError;
            if (!unavailable) logger.error("Live browser could not be opened", { applicationId: id, error: String(error).slice(0, 300) });
            return res.status(unavailable ? 503 : 502).json({ success: false, message: unavailable ? error.message : "The employer's page could not be opened.", canUseSeparateWindow: unavailable && error.canUseSeparateWindow });
        }
    }

    /** What the employer's page looks like now. */
    async liveBrowserFrame(req: Request, res: Response) {
        const picture = await applyService.captureRemote(req.user.id, String(req.params.id)).catch(() => undefined);
        // The page is loading or closing; the next request shows more.
        if (picture === undefined) return res.status(204).end();
        if (picture === null) return res.status(404).json({ success: false, message: "The employer's page is closed." });
        return res.set("Cache-Control", "no-store").type("jpeg").send(picture);
    }

    async liveBrowserInput(req: Request, res: Response) {
        const input = remoteInputSchema.parse(req.body);
        try {
            const focused = await applyService.performRemote(req.user.id, String(req.params.id), input);
            if (focused === undefined) return res.status(404).json({ success: false, message: "The employer's page is closed." });
            return res.json({ success: true, focused });
        } catch {
            // The message of the browser could repeat what was typed.
            return res.status(502).json({ success: false, message: "The employer's page did not react. Please try again." });
        }
    }

    async closeLiveBrowser(req: Request, res: Response) {
        await applyService.closeRemote(req.user.id, String(req.params.id));
        return res.status(204).end();
    }

    async delete(
        req: Request,
        res: Response,
    ) {
        const id = Array.isArray(req.params.id)
            ? req.params.id[0]
            : req.params.id;

        const existing = await applicationService.getApplication(id);
        if (!existing || existing.userId !== req.user.id) {
            return res.status(404).json({
                message: "Application not found.",
            });
        }

        await applicationService.deleteApplication(id);

        return res.sendStatus(204);
    }

    async submit(
        req: Request,
        res: Response,
    ) {
        const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
        const application = await applicationService.getApplication(id);

        if (!application || application.userId !== req.user.id) {
            return res.status(404).json({
                message: "Application not found.",
            });
        }

        if (application.status === "WAITING_FOR_USER") {
            return res.status(409).json({
                success: false,
                message: "This application is waiting for you. Complete its checkpoint first.",
                applicationId: id,
            });
        }

        const applicationSubmitService = (await import("./application-submit.service.js")).default;
        applicationSubmitService.submitApplication(req.user.id, id)
            .catch(async (error) => {
                logger.error("Application could not be submitted", { applicationId: id, error: String(error).slice(0, 300) });
                if (error instanceof JobNotEligibleError) {
                    await notificationService.create(req.user.id, { type: "APPLICATION_STATUS", title: "Application Not Queued", message: error.message, applicationId: id });
                }
            })
            .catch(() => {});

        return res.status(202).json({
            success: true,
            message: "Application submission initiated",
            applicationId: id,
        });
    }

    async discoverAndApply(
        req: Request,
        res: Response,
    ) {
        const { keyword, location, limit = 5 } = req.body || {};
        if (typeof keyword !== "string" || !keyword.trim()) {
            return res.status(400).json({ success: false, message: "A search keyword is required." });
        }
        if (location !== undefined && typeof location !== "string") {
            return res.status(400).json({ success: false, message: "Location must be text when provided." });
        }
        const requestedLimit = Number(limit);
        if (!Number.isInteger(requestedLimit) || requestedLimit < 1 || requestedLimit > 25) {
            return res.status(400).json({ success: false, message: "Limit must be an integer between 1 and 25." });
        }
        const { sourceService } = await import("../sources/index.js");

        const jobs = await sourceService.search({ keyword: keyword.trim(), location: location?.trim() || undefined });

        const enqueued: any[] = [];
        const failures: Array<{ url?: string; reason: string }> = [];
        for (const job of jobs) {
            if (enqueued.length >= requestedLimit) break;
            try {
                const parsedUrl = new URL(job.url);
                if (parsedUrl.protocol !== "https:" || !job.title?.trim() || !job.company?.trim()) {
                    throw new Error("Source job is missing a verified HTTPS URL, title, or company.");
                }
                const gate = await jobGate.evaluate(req.user.id, { ...job, location: job.location ?? "" });
                if (!gate.eligible) {
                    if (gate.code === "DAILY_LIMIT" || gate.code === "PROFILE_INCOMPLETE") {
                        failures.push({ reason: gate.message });
                        break;
                    }
                    throw new JobNotEligibleError(gate.message, gate.code);
                }
                const savedJob = await prisma.$transaction(async (tx) => {
                    const company = await tx.company.upsert({
                        where: { userId_name: { userId: req.user.id, name: job.company } },
                        update: {},
                        create: { userId: req.user.id, name: job.company, domain: parsedUrl.hostname, website: `${parsedUrl.protocol}//${parsedUrl.host}` },
                    });
                    const existing = await tx.job.findFirst({ where: { userId: req.user.id, url: job.url } });
                    if (existing) return existing;
                    return tx.job.create({
                        data: {
                            userId: req.user.id,
                            companyId: company.id,
                            title: job.title,
                            location: job.location || "",
                            url: job.url,
                            description: job.description || null,
                            atsProvider: job.source,
                        },
                    });
                });
                const app = await applicationService.createApplication(req.user.id, {
                    jobId: savedJob.id,
                    status: "SAVED",
                });
                const { default: applicationQueueService } = await import("../queue/application-queue.service.js");
                const queueRecord = await applicationQueueService.enqueue({ applicationId: app.id, userId: req.user.id });
                if (!queueRecord) throw new Error("Persistent application queue is unavailable.");
                const { default: queueWorker } = await import("../queue/queue.worker.js");
                void queueWorker.processBatch();
                enqueued.push({ applicationId: app.id, jobId: savedJob.id, title: job.title, company: job.company, queueJobId: queueRecord.id });
            } catch (error) {
                failures.push({ url: job.url, reason: error instanceof Error ? error.message : String(error) });
            }
        }

        return res.status(enqueued.length > 0 ? 202 : 422).json({
            success: enqueued.length > 0,
            enqueuedCount: enqueued.length,
            discoveredCount: jobs.length,
            failures: failures.slice(0, 25),
            data: enqueued,
        });
    }

    /** Archives applications whose job is closed or does not fit the candidate. */
    async cleanup(req: Request, res: Response) {
        const summary = await jobCleanup.cleanUser(req.user.id);
        return res.status(200).json({ success: true, data: summary });
    }

    async syncJobs(req: Request, res: Response) {
        try {
            const { pipelineSyncService } = await import("./pipeline-sync.service.js");
            const { jobId, loopId, resumeId, autoApply, priority, jobs } = req.body || {};

            if (Array.isArray(jobs) && jobs.length > 0) {
                const results = [];
                for (const item of jobs) {
                    const result = await pipelineSyncService.syncJobToApplication({
                        userId: req.user.id,
                        jobId: item.jobId,
                        loopId: item.loopId || loopId,
                        resumeId: item.resumeId || resumeId,
                        autoApply: item.autoApply ?? autoApply,
                        priority: item.priority ?? priority,
                    });
                    results.push(result);
                }
                return res.status(200).json({
                    success: true,
                    count: results.length,
                    data: results,
                });
            }

            if (loopId && !jobId && (!jobs || !Array.isArray(jobs) || jobs.length === 0)) {
                const result = await pipelineSyncService.syncLoop(loopId, req.user.id, {
                    forceQueue: autoApply === true,
                });
                return res.status(200).json({
                    success: true,
                    data: result,
                });
            }

            if (!jobId) {
                return res.status(400).json({
                    success: false,
                    message: "jobId, loopId, or array of jobs is required.",
                });
            }

            const result = await pipelineSyncService.syncJobToApplication({
                userId: req.user.id,
                jobId,
                loopId,
                resumeId,
                autoApply: autoApply ?? false,
                priority: priority ?? 0,
            });

            return res.status(200).json({
                success: true,
                data: result,
            });
        } catch (err: any) {
            return res.status(400).json({
                success: false,
                message: publicMessage(err, "Failed to sync jobs into application pipeline."),
            });
        }
    }

    async getPipelineStats(req: Request, res: Response) {
        try {
            const { pipelineSyncService } = await import("./pipeline-sync.service.js");
            const loopId = req.query.loopId as string | undefined;
            const stats = await pipelineSyncService.getPipelineStats(req.user.id, loopId);
            return res.status(200).json({
                success: true,
                data: stats,
            });
        } catch (err: any) {
            return res.status(400).json({
                success: false,
                message: publicMessage(err, "Failed to get pipeline stats."),
            });
        }
    }
}

export default new ApplicationController();
