import humanActionRepository from "./human-action.repository.js";
import applicationRepository from "../application/application.repository.js";
import auditRepository from "../audit/audit.repository.js";
import notificationService from "../notification/notification.service.js";
import { getWebUrl, resolveRecipient } from "../notification/email-recipient.js";
import { eventEmitter } from "../../core/events/index.js";
import logger from "../../core/logger/logger.js";
import { syncAnswersToProfile } from "./profile-sync.helper.js";

import type {
    CreateHumanActionInput,
    HumanActionAnswers,
} from "./human-action.types.js";

const CLOSED_STATUSES = new Set<string>(["ARCHIVED", "WITHDRAWN", "SUBMITTED", "APPLIED", "INTERVIEW", "OFFER", "REJECTED"]);

class HumanActionService {
    /**
     * Called by apply.node when required fields cannot be filled.
     * Creates the HumanAction record, sets the application to
     * WAITING_FOR_USER, and writes a USER_ACTION_REQUIRED audit log.
     */
    async createAction(
        input: CreateHumanActionInput,
    ) {
        // Defensive check: ensure the referenced application exists in the database
        // before attempting foreign-key insert.
        const app = await applicationRepository.findById(input.applicationId);
        if (!app) {
            logger.warn(
                { applicationId: input.applicationId, userId: input.userId },
                "HumanActionService: Referenced application record not found in database; cannot create HumanAction",
            );
            return null;
        }

        // The candidate removed it, or it was sent already: a late pause must not bring it back.
        if (CLOSED_STATUSES.has(app.status)) {
            logger.warn({ applicationId: input.applicationId, status: app.status }, "HumanActionService: Application is closed; no question was asked");
            return null;
        }

        const humanAction =
            await humanActionRepository.create(input);

        await applicationRepository.update(
            input.applicationId,
            { status: "WAITING_FOR_USER" },
        );

        await auditRepository.create({
            userId: input.userId,
            action: "USER_ACTION_REQUIRED",
            description: `Application ${input.applicationId} requires user input for ${input.questions.length} field(s).`,
            applicationId: input.applicationId,
            agentRunId: input.agentRunId,
            metadata: {
                humanActionId: humanAction.id,
                questionCount: input.questions.length,
                fields: input.questions.map((q) => q.label || q.selector),
            },
        });

        eventEmitter.emit({
            type: "human_action.required",
            userId: input.userId,
            applicationId: input.applicationId,
            humanActionId: humanAction.id,
            questionCount: input.questions.length,
            questions: input.questions,
            timestamp: new Date().toISOString(),
        });

        const { prisma } = await import("@jobpilot/database");
        const recentNotification = await prisma.notification.findFirst({
            where: {
                applicationId: input.applicationId,
                type: "HUMAN_ACTION_REQUIRED",
                createdAt: { gte: new Date(Date.now() - 30 * 60 * 1000) },
            },
        });

        if (!recentNotification) {
            await notificationService.create(input.userId, {
                type: "HUMAN_ACTION_REQUIRED",
                title: "Your Input Is Needed",
                message: `An application requires your input for ${input.questions.length} field(s). Please provide the requested information so processing can continue.`,
                applicationId: input.applicationId,
                agentRunId: input.agentRunId,
            });
        }

        // Trigger idempotent JWT-scoped email notification to candidate
        try {
            const appRecord = await prisma.application.findUnique({
                where: { id: input.applicationId },
                include: {
                    job: { include: { company: true } },
                    user: { include: { profile: true } },
                },
            });

            const candidateEmail = resolveRecipient(appRecord?.user);
            const candidateName = appRecord?.user?.profile?.firstName
                ? `${appRecord.user.profile.firstName} ${appRecord.user.profile.lastName || ""}`.trim()
                : "Candidate";
            const jobTitle = appRecord?.job?.title || "";
            const companyName = appRecord?.job?.company?.name || "";

            if (candidateEmail) {
                const { default: emailService } = await import("../notification/email.service.js");
                const { generateCheckpointToken } = await import("../auth/auth.tokens.js");
                const frontendUrl = getWebUrl();
                const checkpointToken = generateCheckpointToken(input.applicationId, input.userId);
                const actionUrl = `${frontendUrl}/checkpoint/${input.applicationId}?token=${checkpointToken}`;

                await emailService.sendHumanInterventionAlert({
                    to: candidateEmail,
                    userId: input.userId,
                    candidateName,
                    jobTitle,
                    companyName,
                    actionUrl,
                    jobOpeningUrl: appRecord?.job?.url,
                    reason: `Human input or verification required for ${input.questions.length} field(s).`,
                    verificationType: "Human Action Checkpoint",
                    applicationId: input.applicationId,
                    remainingFields: input.questions.map((q) => q.label || q.selector),
                    idempotencyKey: `hitl:${input.applicationId}`,
                });
            }
        } catch (mailErr) {
            logger.error("The email about a checkpoint failed", { applicationId: input.applicationId, err: mailErr });
        }

        return humanAction;
    }

    /**
     * Called by the resume endpoint after the user submits answers.
     * Saves answers, marks the human action resolved, re-queues the
     * application, and writes a USER_ACTION_COMPLETED audit log.
     */
    async resolveAction(
        userId: string,
        id: string,
        answers: HumanActionAnswers,
    ) {
        const humanAction =
            await humanActionRepository.findById(id);

        if (!humanAction) {
            throw new Error(
                `HumanAction ${id} not found.`,
            );
        }

        if (humanAction.userId !== userId) {
            throw new Error(
                "You do not have permission to resolve this action.",
            );
        }

        if (humanAction.resolvedAt) {
            throw new Error(
                "This action has already been resolved.",
            );
        }

        const resolved =
            await humanActionRepository.resolve(
                id,
                answers,
            );

        // Before resuming, so that the worker already sees the new profile.
        try {
            await syncAnswersToProfile(userId, answers);
        } catch {
            // Non-blocking profile enrichment
        }

        // Older requests for the same application are answered by this one.
        await humanActionRepository.dismissPending(humanAction.applicationId).catch(() => {});

        // Transition application state: WAITING_FOR_USER -> RESUMED
        const { default: ApplicationStateMachine } = await import("../application/application-state-machine.js");
        await ApplicationStateMachine.transition({
                applicationId: humanAction.applicationId,
                newStatus: "RESUMED",
                reason: `User completed verification / provided answers for ${Object.keys(answers).length} field(s).`,
                metadata: {
                    humanActionId: id,
                    answeredFields: Object.keys(answers),
                },
                actor: "USER",
        });

        try {
            const { default: applicationQueueService } = await import("../queue/application-queue.service.js");
            await applicationQueueService.resumeWaitingJob(humanAction.applicationId, answers);
            if (process.env.NODE_ENV !== "test") {
                const { default: queueWorker } = await import("../queue/queue.worker.js");
                void queueWorker.processNext().catch(() => {});
            }
        } catch {
            // applicationQueue record might not exist or be active
        }

        if (humanAction.agentRunId) {
            try {
                const { default: queueService } = await import("../queue/queue.service.js");
                const qJob = await queueService.getJobByRunId(humanAction.agentRunId);
                if (qJob && qJob.status === "WAITING_FOR_USER") {
                    await queueService.resumeJob(qJob.id);
                    if (process.env.NODE_ENV !== "test") {
                        const { default: queueWorker } = await import("../queue/queue.worker.js");
                        void queueWorker.processNext().catch(() => {});
                    }
                }
            } catch {
                // Non-blocking agent queue resume
            }
        }

        await auditRepository.create({
            userId,
            action: "USER_ACTION_COMPLETED",
            description: `User provided answers for application ${humanAction.applicationId}.`,
            applicationId: humanAction.applicationId,
            agentRunId: humanAction.agentRunId ?? undefined,
            metadata: {
                humanActionId: id,
                answeredFields: Object.keys(answers),
            },
        });

        eventEmitter.emit({
            type: "human_action.resolved",
            userId,
            applicationId: humanAction.applicationId,
            humanActionId: id,
            timestamp: new Date().toISOString(),
        });

        await notificationService.create(userId, {
            type: "APPLICATION_STATUS",
            title: "Your Response Was Received",
            message: `Your answers have been submitted. The application will resume processing shortly.`,
            applicationId: humanAction.applicationId,
            agentRunId: humanAction.agentRunId ?? undefined,
        });

        return resolved;
    }

    async getPendingActions(
        userId: string,
        applicationId: string,
    ) {
        return humanActionRepository.findPendingByApplication(
            applicationId,
            userId,
        );
    }

    async getAllActions(
        userId: string,
        applicationId: string,
    ) {
        return humanActionRepository.findByApplication(
            applicationId,
            userId,
        );
    }

    async getAction(id: string) {
        return humanActionRepository.findById(id);
    }
}

export default new HumanActionService();
