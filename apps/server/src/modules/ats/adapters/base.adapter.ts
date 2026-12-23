import type { Page } from "playwright";
import formTool, { type MissingField, type StopKind } from "../../agent/tools/form.tool.js";
import { findFormRoot } from "../../browser/form/form-scanner.js";
import { detectSignIn } from "../../browser/form/page-state.js";
import checkpoints from "../../application/application-checkpoint.service.js";

export interface ATSExecutionContext {
    userId: string;
    applicationId?: string;
    jobId: string;
    jobTitle: string;
    companyName: string;
    url: string;
    resumeId?: string;
    resumeFilePath?: string;
    resumeOriginalName?: string;
    resumeBuffer?: Uint8Array;
    resumeContentType?: string;
    coverLetter?: string;
    candidateProfile?: any;
    /** The page is already where the application stopped. */
    pageIsOpen?: boolean;
}

export interface ATSExecutionResult {
    success: boolean;
    status: "SUBMITTED" | "WAITING_FOR_USER" | "FAILED";
    stop?: StopKind;
    confirmationId?: string;
    requiresHumanVerification?: boolean;
    verificationType?: string;
    failureReason?: string;
    missingFields?: MissingField[];
    metadata?: Record<string, any>;
}

/** Opens an employer's form, continuing from the checkpoint if there is one. */
export abstract class BaseATSAdapter {
    abstract readonly providerName: string;

    abstract canHandle(url: string): boolean;

    async execute(page: Page, context: ATSExecutionContext): Promise<ATSExecutionResult> {
        const checkpoint = context.applicationId ? await checkpoints.load(context.applicationId) : null;
        if (!context.pageIsOpen) {
            const resumed = checkpoint !== null && checkpoint.url !== context.url && await this.reopen(page, checkpoint.url);
            if (!resumed) {
                const response = await page.goto(context.url, { waitUntil: "domcontentloaded", timeout: 45_000 });
                const status = response?.status() ?? 200;
                if (status === 404 || status === 410) {
                    return { success: false, status: "FAILED", stop: "closed", failureReason: "This job opening is no longer available." };
                }
                if (status >= 500) throw new Error(`The employer's site answered with an error (${status}).`);
            }
        }

        const result = await formTool.completeApplication(page, {
            userId: context.userId,
            applicationId: context.applicationId,
            resumeId: context.resumeId,
            resume: {
                fileUrl: context.resumeFilePath,
                originalName: context.resumeOriginalName,
                buffer: context.resumeBuffer,
                contentType: context.resumeContentType,
            },
            coverLetter: context.coverLetter,
            savedAnswers: checkpoint?.answers,
            onProgress: async (progress) => {
                if (!context.applicationId) return;
                await checkpoints.saveProgress(context.applicationId, progress);
                const { default: queue } = await import("../../queue/application-queue.service.js");
                await queue.extendLock(context.applicationId);
            },
        });

        return {
            success: result.success,
            status: result.success ? "SUBMITTED" : result.stop === "closed" ? "FAILED" : "WAITING_FOR_USER",
            stop: result.stop,
            confirmationId: result.confirmationId,
            requiresHumanVerification: result.humanVerification.detected || undefined,
            verificationType: result.humanVerification.type,
            failureReason: result.success ? undefined : result.reason,
            missingFields: result.missingFields,
            metadata: { ats: this.providerName, filledCount: result.filledCount, confirmationUrl: result.confirmationUrl, reason: result.reason },
        };
    }

    /** A saved address may have expired. It counts only if it still leads somewhere useful. */
    private async reopen(page: Page, url: string): Promise<boolean> {
        try {
            const response = await page.goto(url, { waitUntil: "domcontentloaded", timeout: 45_000 });
            if ((response?.status() ?? 200) >= 400) return false;
            await page.waitForLoadState("networkidle", { timeout: 4_000 }).catch(() => {});
            const { fields } = await findFormRoot(page);
            return fields.length > 0 || (await detectSignIn(page, 0));
        } catch {
            return false;
        }
    }
}
