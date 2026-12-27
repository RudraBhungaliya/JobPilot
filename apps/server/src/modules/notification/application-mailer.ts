import { prisma } from "@jobpilot/database";

import logger from "../../core/logger/logger.js";
import emailService from "./email.service.js";
import type { EmailResult, StatusAlertStatus } from "./email.service.js";
import { resolveCandidateName, resolveRecipient } from "./email-recipient.js";

/** Status changes a candidate is told about by email. */
const EMAILED_STATUSES = new Set<string>(["SUBMITTED", "APPLIED", "FAILED", "INTERVIEW", "OFFER", "REJECTED"]);

export function isEmailedTransition(from: string, to: string): boolean {
    if (from === to || !EMAILED_STATUSES.has(to)) return false;
    // SUBMITTED -> APPLIED is the same event to the candidate.
    return !(to === "APPLIED" && from === "SUBMITTED");
}

/** Email the candidate about a persisted status change. Never throws. */
export async function sendApplicationStatusEmail(
    applicationId: string,
    status: string,
    details?: string | null,
): Promise<EmailResult | null> {
    try {
        const application = await prisma.application.findUnique({
            where: { id: applicationId },
            include: {
                user: { include: { profile: true } },
                job: { include: { company: true } },
                resume: true,
                submissionProof: { select: { source: true } },
            },
        });
        if (!application?.user || !application.job?.company) return null;

        const to = resolveRecipient(application.user);
        if (!to) {
            logger.warn("Status email skipped: the user has no deliverable address", { applicationId, status });
            return null;
        }
        return await emailService.sendApplicationStatusAlert({
            to,
            candidateName: resolveCandidateName(application.user.profile),
            jobTitle: application.job.title,
            companyName: application.job.company.name,
            status: status as StatusAlertStatus,
            proofSource: application.submissionProof?.source,
            details: details ?? undefined,
            confirmationCode: application.confirmationCode ?? undefined,
            jobLocation: application.job.location ?? undefined,
            applicationId,
            userId: application.userId,
            resumeTitle: application.resume?.title,
            appliedAt: application.appliedAt ?? undefined,
        });
    } catch (err) {
        logger.error("Status email failed", { applicationId, status, error: String(err) });
        return null;
    }
}
