import { prisma } from "@jobpilot/database";
import applicationQueueService from "../queue/application-queue.service.js";
import autoApplyService from "./auto-apply.service.js";

const FINISHED = ["SUBMITTED", "APPLIED", "INTERVIEW", "OFFER", "ACCEPTED", "REJECTED", "WITHDRAWN"];

/**
 * Submits one application now instead of when its turn in the queue comes.
 * Every submission goes through the queue's lock and the same pipeline, so an
 * application can never be processed twice at once.
 */
class ApplicationSubmitService {
    async submitApplication(userId: string, applicationId: string): Promise<void> {
        const application = await prisma.application.findFirst({ where: { id: applicationId, userId }, select: { status: true } });
        if (!application) throw new Error("Application not found.");
        // A waiting application continues only when the candidate resolves its checkpoint.
        if (FINISHED.includes(application.status) || application.status === "WAITING_FOR_USER") return;

        await applicationQueueService.enqueue({ applicationId, userId });
        const queueJob = await applicationQueueService.claim(applicationId, `direct-${process.pid}`);
        if (queueJob) await autoApplyService.execute(queueJob);
    }
}

export default new ApplicationSubmitService();
