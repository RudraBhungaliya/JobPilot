import type { Page } from "playwright";
import formTool, { type MissingField, type StopKind } from "../../agent/tools/form.tool.js";
import { findFormRoot } from "../../browser/form/form-scanner.js";
import { detectHumanVerification, detectSignIn, findButton, waitForContent } from "../../browser/form/page-state.js";
import type { SubmissionProof } from "../../application/submission-proof.js";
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
    /** Written only when the form has a place for it. */
    coverLetter?: () => Promise<string | null>;
    candidateProfile?: any;
    /** The page is already where the application stopped. */
    pageIsOpen?: boolean;
    /** Whether the candidate approved sending these answers. Left out when no approval is needed. */
    isApproved?: (answers: Record<string, string>) => boolean;
}

export interface ATSExecutionResult {
    success: boolean;
    status: "SUBMITTED" | "WAITING_FOR_USER" | "FAILED";
    stop?: StopKind;
    confirmationId?: string;
    /** What the employer's site said. Without it nothing counts as sent. */
    proof?: SubmissionProof;
    requiresHumanVerification?: boolean;
    verificationType?: string;
    failureReason?: string;
    missingFields?: MissingField[];
    /** Everything in the form, for the candidate to check. */
    review?: Array<{ label: string; value: string }>;
    metadata?: Record<string, any>;
}

/** Opens an employer's form, continuing from the checkpoint if there is one. */
export abstract class BaseATSAdapter {
    abstract readonly providerName: string;

    abstract canHandle(url: string): boolean;

    async execute(page: Page, context: ATSExecutionContext): Promise<ATSExecutionResult> {
        const checkpoint = context.applicationId ? await checkpoints.load(context.applicationId) : null;
        const ready = context.pageIsOpen && (checkpoint?.kind !== "sign_in" || await this.isAtForm(page));
        if (!ready) {
            const resumed = !context.pageIsOpen && checkpoint !== null && checkpoint.url !== context.url && await this.reopen(page, checkpoint.url);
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
            isApproved: context.isApproved,
            awaitedApproval: context.pageIsOpen && checkpoint?.kind === "approval",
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
            proof: result.confirmationText && (result.success || result.stop === "already_applied")
                ? { source: result.success ? "EMPLOYER" : "EMPLOYER_ON_FILE", text: result.confirmationText, url: result.confirmationUrl, screenshot: result.screenshot }
                : undefined,
            requiresHumanVerification: result.humanVerification.detected || undefined,
            verificationType: result.stop === "approval" ? "SUBMISSION_APPROVAL" : result.humanVerification.type,
            failureReason: result.success ? undefined : result.reason,
            missingFields: result.missingFields,
            review: result.stop === "approval"
                ? result.fillResults.flatMap(({ filled, label, value }) => (filled && label && value ? [{ label, value }] : []))
                : undefined,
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
            // A sign-in page may stay a sign-in page after signing in. The job page leads on from there.
            return fields.length > 0 && !(await detectSignIn(page, fields.length));
        } catch {
            return false;
        }
    }

    /** After a sign-in many sites show their start page, and not the application. */
    private async isAtForm(page: Page): Promise<boolean> {
        await page.waitForLoadState("domcontentloaded", { timeout: 10_000 }).catch(() => {});
        await waitForContent(page);
        if ((await detectHumanVerification(page)).detected) return true;
        const { root, fields } = await findFormRoot(page);
        if (await detectSignIn(page, fields.length)) return false;
        return fields.length >= 2 && Boolean(await findButton(root, "next") ?? await findButton(root, "submit"));
    }
}
