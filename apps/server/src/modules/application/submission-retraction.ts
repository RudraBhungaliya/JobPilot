import { prisma, Prisma } from "@jobpilot/database";
import { questionsFor } from "./application-questions.js";
import agentRunStatusService from "../agent/agent-run-status.service.js";
import { eventEmitter } from "../../core/events/index.js";

/**
 * Takes back a "sent" that turned out not to be proven. The candidate is asked
 * what happened, and until they answer nothing is sent again. The old proof is
 * removed, because otherwise it would still count for the next attempt, but
 * what it said stays in the history. No email is sent.
 */
export async function retractSubmission(applicationId: string, reason: string, actor = "USER"): Promise<void> {
    const application = await prisma.$transaction(async (tx) => {
        const current = await tx.application.findUniqueOrThrow({
            where: { id: applicationId },
            include: { job: { include: { company: true } }, submissionProof: true },
        });
        if (current.status !== "SUBMITTED" && current.status !== "APPLIED") {
            throw new Error(`Application ${applicationId} is ${current.status}, so there is no submission to take back.`);
        }
        const proof = current.submissionProof;
        const metadata: Prisma.InputJsonObject = {
            previousAppliedAt: current.appliedAt?.toISOString() ?? null,
            previousConfirmationCode: current.confirmationCode,
            retractedProof: proof && { source: proof.source, text: proof.text, url: proof.url, recordedAt: proof.createdAt.toISOString(), hadScreenshot: proof.screenshot !== null },
        };
        const role = `${current.job.title} at ${current.job.company.name}`;
        const now = new Date();

        await tx.submissionProof.deleteMany({ where: { applicationId } });
        await tx.application.update({ where: { id: applicationId }, data: { status: "VERIFICATION_PENDING", appliedAt: null, confirmationCode: null, failureReason: reason } });
        // Something may have been sent, so only the candidate can allow another attempt.
        const checkpoint = { kind: "unconfirmed", reason, pausedAt: now, submitAttempted: true };
        await tx.applicationCheckpoint.upsert({ where: { applicationId }, create: { applicationId, url: current.job.url, ...checkpoint }, update: checkpoint });
        await tx.humanAction.updateMany({ where: { applicationId, resolvedAt: null }, data: { resolvedAt: now } });
        await tx.humanAction.create({ data: { applicationId, userId: current.userId, questions: questionsFor("unconfirmed", reason) as unknown as Prisma.InputJsonValue } });
        await tx.applicationQueue.updateMany({ where: { applicationId }, data: { status: "WAITING_FOR_USER", completedAt: null, lockedAt: null, lockedBy: null, lastError: reason } });
        await tx.notification.updateMany({
            where: { applicationId, type: "APPLICATION_SUBMITTED" },
            data: { type: "APPLICATION_STATUS", title: `Not confirmed: ${role}`, message: `JobPilot reported this application as submitted, but that is not proven. ${reason}` },
        });
        await tx.applicationStatusTransition.create({ data: { applicationId, previousStatus: current.status, newStatus: "VERIFICATION_PENDING", reason, metadata, actor } });
        await tx.auditLog.create({ data: { userId: current.userId, applicationId, jobId: current.jobId, action: "SYSTEM", description: `Submission taken back for ${role}: ${reason}`, metadata } });
        return current;
    });

    await agentRunStatusService.syncForApplication(applicationId);
    eventEmitter.emit({ type: "application.status_changed", userId: application.userId, applicationId, status: "VERIFICATION_PENDING", jobId: application.jobId, timestamp: new Date().toISOString() });
}
