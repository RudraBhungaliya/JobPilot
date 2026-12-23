import { prisma } from "@jobpilot/database";
import type { ApplicationProgress, StopKind } from "../agent/tools/form.tool.js";

export interface SavedCheckpoint extends ApplicationProgress {
    kind: string | null;
    reason: string | null;
    pausedAt: Date | null;
    updatedAt: Date;
}

/** What the candidate said about an application that was sent but not confirmed. */
export type SubmissionOutcome = "submitted" | "retry";

/** Remembers how far an application got, so that it continues instead of starting again. */
class ApplicationCheckpointService {
    async load(applicationId: string): Promise<SavedCheckpoint | null> {
        const saved = await prisma.applicationCheckpoint.findUnique({ where: { applicationId } });
        return saved && { ...saved, answers: (saved.answers ?? {}) as Record<string, string> };
    }

    async saveProgress(applicationId: string, progress: ApplicationProgress): Promise<void> {
        const data = { ...progress, kind: null, reason: null, pausedAt: null };
        await prisma.applicationCheckpoint.upsert({
            where: { applicationId },
            create: { applicationId, ...data },
            update: data,
        });
    }

    async pause(applicationId: string, kind: StopKind, reason: string, fallbackUrl: string): Promise<void> {
        const data = { kind, reason: reason.slice(0, 1_000), pausedAt: new Date() };
        await prisma.applicationCheckpoint.upsert({
            where: { applicationId },
            create: { applicationId, url: fallbackUrl, ...data },
            update: data,
        });
    }

    async allowResubmission(applicationId: string): Promise<void> {
        await prisma.applicationCheckpoint.updateMany({ where: { applicationId }, data: { submitAttempted: false } });
    }

    async clear(applicationId: string): Promise<void> {
        await prisma.applicationCheckpoint.deleteMany({ where: { applicationId } });
    }

    /** The candidate's answer, if it was given after the application stopped. */
    async findOutcome(applicationId: string, since: Date): Promise<SubmissionOutcome | null> {
        const actions = await prisma.humanAction.findMany({
            where: { applicationId, resolvedAt: { gte: since } },
            orderBy: { resolvedAt: "desc" },
            select: { answers: true },
        });
        const answers = actions.map((action) => (action.answers as Record<string, unknown> | null)?.submission_outcome);
        return answers.find((answer): answer is SubmissionOutcome => answer === "submitted" || answer === "retry") ?? null;
    }
}

export default new ApplicationCheckpointService();
