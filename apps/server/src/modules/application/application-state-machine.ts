import { prisma } from "@jobpilot/database";
import type { ApplicationStatus } from "@jobpilot/database";
import agentRunStatusService from "../agent/agent-run-status.service.js";
import logger from "../../core/logger/logger.js";
import emailService from "../notification/email.service.js";
import { isEmailedTransition, sendApplicationStatusEmail } from "../notification/application-mailer.js";
import { describeProof, isProof, type SubmissionProof } from "./submission-proof.js";
import { getWebUrl, resolveCandidateName, resolveRecipient } from "../notification/email-recipient.js";

export interface StateTransitionRequest {
    applicationId: string;
    newStatus: ApplicationStatus;
    reason?: string;
    metadata?: Record<string, any>;
    actor?: string; // "USER" | "SYSTEM" | "QUEUE_WORKER" | "ATS_AGENT"
}

// Canonical Application Lifecycle State Machine
const VALID_TRANSITIONS: Record<ApplicationStatus, ApplicationStatus[]> = {
    DISCOVERED: ["SAVED", "QUEUED", "ARCHIVED"],
    SAVED: ["QUEUED", "DISCOVERED", "ARCHIVED"],
    PENDING: ["QUEUED", "MATCHED", "TAILORING", "FAILED", "ARCHIVED"],
    MATCHED: ["QUEUED", "SAVED", "ARCHIVED"],
    QUEUED: ["TAILORING", "RUNNING", "WAITING_FOR_USER", "FAILED", "WITHDRAWN", "ARCHIVED"],
    TAILORING: ["REVIEW_REQUIRED", "WAITING_FOR_USER", "READY_TO_SUBMIT", "FAILED", "WITHDRAWN", "ARCHIVED"],
    REVIEW_REQUIRED: ["READY_TO_SUBMIT", "TAILORING", "WITHDRAWN", "REJECTED"],
    WAITING_FOR_USER: ["RESUMED", "READY_TO_SUBMIT", "TAILORING", "SUBMITTING", "QUEUED", "WITHDRAWN", "FAILED", "ARCHIVED"],
    RESUMED: ["SUBMITTING", "READY_TO_SUBMIT", "QUEUED", "RUNNING", "FAILED", "WITHDRAWN", "ARCHIVED"],
    READY_TO_SUBMIT: ["SUBMITTING", "WAITING_FOR_USER", "WITHDRAWN", "FAILED", "ARCHIVED"],
    SUBMITTING: ["VERIFICATION_PENDING", "WAITING_FOR_USER", "SUBMITTED", "APPLIED", "FAILED", "RETRYING", "ARCHIVED"],
    VERIFICATION_PENDING: ["WAITING_FOR_USER", "RESUMED", "SUBMITTED", "APPLIED", "FAILED", "WITHDRAWN"],
    SUBMITTED: ["VERIFICATION_PENDING", "APPLIED", "INTERVIEW", "REJECTED", "WITHDRAWN", "ARCHIVED"],
    APPLIED: ["VERIFICATION_PENDING", "INTERVIEW", "OFFER", "REJECTED", "WITHDRAWN", "ARCHIVED"],
    FAILED: ["RETRYING", "QUEUED", "ARCHIVED"],
    RETRYING: ["QUEUED", "SUBMITTING", "FAILED", "ARCHIVED"],
    WITHDRAWN: ["ARCHIVED", "QUEUED"],
    REJECTED: ["ARCHIVED"],
    INTERVIEW: ["OFFER", "REJECTED", "ARCHIVED"],
    OFFER: ["ARCHIVED"],
    ARCHIVED: ["SAVED", "QUEUED"],
    RUNNING: ["SUBMITTED", "WAITING_FOR_USER", "FAILED", "APPLIED", "QUEUED", "RETRYING", "READY_TO_SUBMIT", "SUBMITTING", "ARCHIVED"],
    SKIPPED: ["ARCHIVED", "QUEUED"],
};

export class ApplicationStateMachine {
    /**
     * Check if a state transition is valid according to canonical lifecycle
     */
    static canTransition(from: ApplicationStatus, to: ApplicationStatus): boolean {
        if (from === to) return true;
        const allowed = VALID_TRANSITIONS[from] || [];
        return allowed.includes(to);
    }

    /**
     * Transition an application to a new state with strict audit logging
     */
    static async transition(req: StateTransitionRequest) {
        const application = await prisma.application.findUnique({
            where: { id: req.applicationId },
            include: {
                user: {
                    include: { profile: true },
                },
                job: {
                    include: { company: true },
                },
                resume: true,
                submissionProof: { select: { source: true } },
            },
        });

        if (!application) {
            throw new Error(`Application ${req.applicationId} not found.`);
        }

        const currentStatus = application.status as ApplicationStatus;
        const { proof, ...metadata } = (req.metadata ?? {}) as Record<string, any> & { proof?: SubmissionProof };
        const allowedTargets = VALID_TRANSITIONS[currentStatus] || [];

        // Evidence-backed transition enforcement and false-success prevention (Requirement 3)
        if (req.newStatus === "SUBMITTED" || req.newStatus === "APPLIED") {
            const allowedSubmissionSources: ApplicationStatus[] = ["SUBMITTING", "VERIFICATION_PENDING", "RUNNING", "SUBMITTED", "APPLIED"];
            if (!allowedSubmissionSources.includes(currentStatus)) {
                throw new Error(
                    `Invalid state transition: Cannot transition application ${req.applicationId} to ${req.newStatus} from ${currentStatus}. Must pass through submission pipeline.`
                );
            }

            if (!isProof(proof) && !application.submissionProof) {
                throw new Error(
                    `False-success prevention: Cannot transition application ${req.applicationId} to ${req.newStatus} without verified employer confirmation evidence or confirmation code.`
                );
            }
        } else if (currentStatus !== req.newStatus && !allowedTargets.includes(req.newStatus)) {
            logger.warn("Unusual application status change", { applicationId: req.applicationId, from: currentStatus, to: req.newStatus, actor: req.actor });
        }

        const confirmationCodeToPersist =
            (req.metadata?.confirmationCode as string) ||
            (req.metadata?.confirmationId as string) ||
            application.confirmationCode;

        // 1. Transactionally update application status and insert transition log
        const [updatedApp, transitionRecord] = await prisma.$transaction(async (tx) => {
            const updated = await tx.application.update({
                where: { id: req.applicationId },
                data: {
                    status: req.newStatus,
                    appliedAt: req.newStatus === "APPLIED" || req.newStatus === "SUBMITTED" ? (application.appliedAt || new Date()) : application.appliedAt,
                    failureReason: ["FAILED", "WAITING_FOR_USER", "ARCHIVED"].includes(req.newStatus) ? req.reason
                        // Whatever went wrong before does not describe the new attempt.
                        : req.newStatus === "QUEUED" ? null : application.failureReason,
                    confirmationCode: confirmationCodeToPersist,
                },
            });

            // The first proof stays: a later attempt must not replace what the employer said.
            if ((req.newStatus === "SUBMITTED" || req.newStatus === "APPLIED") && isProof(proof) && !application.submissionProof) {
                await tx.submissionProof.create({
                    data: {
                        applicationId: req.applicationId,
                        source: proof.source,
                        text: proof.text,
                        url: proof.url,
                        screenshot: proof.screenshot && Buffer.from(proof.screenshot),
                    },
                });
            }

            const transition = await tx.applicationStatusTransition.create({
                data: {
                    applicationId: req.applicationId,
                    previousStatus: currentStatus,
                    newStatus: req.newStatus,
                    reason: req.reason || `Status updated to ${req.newStatus}`,
                    metadata: proof ? { ...metadata, proofSource: proof.source } : metadata,
                    actor: req.actor || "SYSTEM",
                },
            });

            return [updated, transition];
        });

        // 1b. Synchronize persistent ApplicationQueue record to prevent state drift
        try {
            if (req.newStatus === "SUBMITTED" || req.newStatus === "APPLIED" || req.newStatus === "OFFER") {
                await prisma.applicationQueue.updateMany({
                    where: { applicationId: req.applicationId },
                    data: {
                        status: "COMPLETED",
                        completedAt: new Date(),
                        lockedAt: null,
                        lockedBy: null,
                    },
                });
            } else if (req.newStatus === "FAILED" || req.newStatus === "REJECTED") {
                await prisma.applicationQueue.updateMany({
                    where: { applicationId: req.applicationId },
                    data: {
                        status: "FAILED",
                        lastError: req.reason || "Application execution failed",
                        lockedAt: null,
                        lockedBy: null,
                    },
                });
            } else if (req.newStatus === "WAITING_FOR_USER" || req.newStatus === "REVIEW_REQUIRED") {
                await prisma.applicationQueue.updateMany({
                    where: { applicationId: req.applicationId },
                    data: {
                        status: "WAITING_FOR_USER",
                        lastError: req.reason || "Human intervention required",
                        lockedAt: null,
                        lockedBy: null,
                    },
                });
            } else if (req.newStatus === "QUEUED" || req.newStatus === "RESUMED") {
                emailService.clearApplicationAlertHistory(req.applicationId);
                await prisma.applicationQueue.updateMany({
                    where: { applicationId: req.applicationId, status: { not: "PROCESSING" } },
                    data: {
                        status: "QUEUED",
                        lockedAt: null,
                        lockedBy: null,
                    },
                });
            }
        } catch (err) {
            logger.error({ err, applicationId: req.applicationId, status: req.newStatus }, "The queue entry could not follow its application");
        }

        // 1c. The agent run that started this application follows its status
        await agentRunStatusService.syncForApplication(req.applicationId);

        // 2. Realtime SSE event emission to connected web clients
        try {
            const { default: eventEmitter } = await import("../../core/events/event.emitter.js");
            eventEmitter.emit({
                type: "application.status_changed",
                userId: application.userId,
                applicationId: req.applicationId,
                status: req.newStatus,
                jobId: application.jobId,
                timestamp: new Date().toISOString(),
            });
        } catch {
            // Non-blocking realtime event failure
        }

        // 3. Tell the candidate. Email failures never affect the application state,
        //    and the in-app notification is recorded whether or not the email is sent.
        if (req.newStatus === "WAITING_FOR_USER" || req.newStatus === "VERIFICATION_PENDING") {
            await this.notifyInterventionRequired(application, req);
        } else if (isEmailedTransition(currentStatus, req.newStatus)) {
            await this.notifyStatusChange(application, updatedApp, req, application.submissionProof?.source ?? proof?.source);
        }

        return { application: updatedApp, transition: transitionRecord };
    }

    private static async notifyInterventionRequired(application: any, req: StateTransitionRequest) {
        const role = `${application.job.title} at ${application.job.company.name}`;
        const reason = req.reason || "The employer's site asked for a verification step.";
        const to = resolveRecipient(application.user);
        if (to) {
            try {
                const { generateCheckpointToken } = await import("../auth/auth.tokens.js");
                const token = generateCheckpointToken(application.id, application.userId);
                await emailService.sendHumanInterventionAlert({
                    to,
                    candidateName: resolveCandidateName(application.user.profile),
                    jobTitle: application.job.title,
                    companyName: application.job.company.name,
                    actionUrl: `${getWebUrl()}/checkpoint/${application.id}?token=${token}`,
                    jobOpeningUrl: application.job.url,
                    reason,
                    verificationType: req.metadata?.verificationType,
                    jobLocation: application.job.location,
                    applicationId: application.id,
                    userId: application.userId,
                    remainingFields: req.metadata?.missingFields,
                });
            } catch (err) {
                logger.error({ err, applicationId: application.id }, "Intervention email failed");
            }
        }

        try {
            const recent = await prisma.notification.findFirst({
                where: {
                    applicationId: application.id,
                    type: "HUMAN_ACTION_REQUIRED",
                    createdAt: { gte: new Date(Date.now() - 30 * 60 * 1000) },
                },
            });
            if (!recent) {
                await prisma.notification.create({
                    data: {
                        userId: application.userId,
                        applicationId: application.id,
                        type: "HUMAN_ACTION_REQUIRED",
                        title: `Action Required: ${role}`,
                        message: `Human checkpoint needed: ${reason}`,
                    },
                });
            }
        } catch (err) {
            logger.error({ err, applicationId: application.id }, "Intervention notification failed");
        }
    }

    private static async notifyStatusChange(application: any, updatedApp: any, req: StateTransitionRequest, source?: SubmissionProof["source"]) {
        const submitted = req.newStatus === "SUBMITTED" || req.newStatus === "APPLIED";
        try {
            if (submitted) {
                const alreadyNotified = await prisma.notification.findFirst({
                    where: { applicationId: application.id, type: "APPLICATION_SUBMITTED" },
                });
                if (alreadyNotified) return;
            }
            await sendApplicationStatusEmail(application.id, req.newStatus, req.reason);
            if (submitted) {
                const { title, message } = describeProof(source, `${application.job.title} at ${application.job.company.name}`);
                await prisma.notification.create({
                    data: {
                        userId: application.userId,
                        applicationId: application.id,
                        type: "APPLICATION_SUBMITTED",
                        title,
                        message: updatedApp.confirmationCode ? `${message} Reference: ${updatedApp.confirmationCode}` : message,
                    },
                });
            }
        } catch (err) {
            logger.error({ err, applicationId: application.id }, "Status notification failed");
        }
    }

    /**
     * Fetch complete transition history for an application
     */
    static async getHistory(applicationId: string) {
        return prisma.applicationStatusTransition.findMany({
            where: { applicationId },
            orderBy: { createdAt: "desc" },
        });
    }
}

export default ApplicationStateMachine;
