import type { Locator, Page } from "playwright";

import logger from "../../../core/logger/logger.js";
import { normalizeLabel } from "../../browser/form/answer-matching.js";
import { AnswerResolver, type AnswerSource } from "../../browser/form/answer-resolver.js";
import { bringIntoView, fillField, UnfillableFieldError } from "../../browser/form/field-filler.js";
import { findFormRoot, scanFields, type FormField, type FormPage } from "../../browser/form/form-scanner.js";
import {
    asksForPassword, detectHumanVerification, detectSignIn, findButton, isPostingClosed, OTP_SELECTOR, waitForContent, type HumanVerification,
} from "../../browser/form/page-state.js";
import submissionVerificationTool, { type PageBefore } from "./submission-verification.tool.js";

export type { FormField, FormPage } from "../../browser/form/form-scanner.js";

export interface FormFillResult {
    selector: string;
    name: string;
    label?: string;
    value: string;
    filled: boolean;
    source?: AnswerSource;
    reason?: string;
}

export interface MissingField {
    field: FormField;
    reason: string;
}

/** Why the application stopped. Everything except "closed" waits for the candidate. */
export type StopKind = "approval" | "challenge" | "sign_in" | "missing_fields" | "unconfirmed" | "already_applied" | "closed" | "error";

export const UNCONFIRMED = "JobPilot pressed the submit button, but the employer's site did not confirm that your application arrived.";

export interface ApplicationProgress {
    url: string;
    step: number;
    /** Label to value, for every field filled so far. One-time codes are left out. */
    answers: Record<string, string>;
    /** Set just before the submit button is pressed. */
    submitAttempted: boolean;
}

export interface CompleteApplicationOptions {
    userId: string;
    applicationId?: string;
    resumeId?: string;
    resume?: {
        fileUrl?: string;
        originalName?: string;
        buffer?: Uint8Array;
        contentType?: string;
    };
    /** Written only when the form has a place for it. */
    coverLetter?: () => Promise<string | null>;
    maxSteps?: number;
    /** Answers restored from a checkpoint. */
    savedAnswers?: Record<string, string>;
    onProgress?: (progress: ApplicationProgress) => Promise<void>;
    /** How long to wait for the employer to confirm. */
    submitWaitMs?: number;
    /** Fill the form but leave submitting to the candidate. */
    fillOnly?: boolean;
    /** Whether the candidate approved sending these answers. Left out when no approval is needed. */
    isApproved?: (answers: Record<string, string>) => boolean;
    /** The page is the filled-in form that waited for the approval. */
    awaitedApproval?: boolean;
}

export interface CompleteApplicationResult {
    success: boolean;
    stop?: StopKind;
    confirmationId?: string;
    confirmationUrl?: string;
    /** The employer's own words, and a picture of them. */
    confirmationText?: string;
    screenshot?: Uint8Array;
    reason?: string;
    filledCount: number;
    fillResults: FormFillResult[];
    missingFields: MissingField[];
    humanVerification: HumanVerification;
}

const MAX_APPLY_CLICKS = 3;
const FILL_ROUNDS = 4;
const SUBMIT_WAIT_MS = 20_000;

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

class FormTool {
    async prepareAndNavigate(page: Page, targetUrl: string): Promise<{ activePage: Page; redirectedUrl: string }> {
        await page.goto(targetUrl, { waitUntil: "domcontentloaded", timeout: 45_000 });
        const activePage = await this.openForm(page);
        return { activePage, redirectedUrl: activePage.url() };
    }

    /** Presses "Apply" on the job page until the form, a sign-in page or a challenge appears. */
    async openForm(page: Page): Promise<Page> {
        let active = page;
        for (let click = 0; click < MAX_APPLY_CLICKS; click++) {
            await this.settle(active);
            await this.dismissInterstitials(active);
            const { fields } = await findFormRoot(active);
            if (fields.length >= 2 || (await detectHumanVerification(active)).detected) break;
            const apply = await findButton(active, "apply");
            if (!apply) break;
            // A "Sign in" link in the header of a job page does not stand in the way.
            if (await asksForPassword(active)) break;
            const popup = active.waitForEvent("popup", { timeout: 2_500 }).catch(() => null);
            await bringIntoView(apply);
            await apply.click({ timeout: 5_000 }).catch(() => {});
            active = (await popup) ?? active;
        }
        return active;
    }

    private async settle(page: Page): Promise<void> {
        await page.waitForLoadState("domcontentloaded", { timeout: 15_000 }).catch(() => {});
        await waitForContent(page);
        await page.waitForLoadState("networkidle", { timeout: 4_000 }).catch(() => {});
    }

    async dismissInterstitials(page: Page): Promise<void> {
        const banner = page.locator('#onetrust-reject-all-handler:visible, #onetrust-accept-btn-handler:visible, [id*="cookie" i] button:visible, [class*="cookie" i] button:visible')
            .filter({ hasText: /reject|necessary|accept|agree|got it|ok/i }).first();
        if (await banner.isVisible().catch(() => false)) await banner.click({ timeout: 1_500 }).catch(() => {});
    }

    async resolveFormRoot(page: Page): Promise<FormPage> {
        return (await findFormRoot(page)).root;
    }

    detectFields(page: FormPage): Promise<FormField[]> {
        return scanFields(page);
    }

    detectHumanVerification(page: Page): Promise<HumanVerification> {
        return detectHumanVerification(page);
    }

    async fillFields(page: FormPage, fields: FormField[], userId: string, resumeId?: string, applicationId?: string): Promise<FormFillResult[]> {
        return this.fillWith(page, fields, await AnswerResolver.create({ userId, resumeId, applicationId }));
    }

    private async fillWith(page: FormPage, fields: FormField[], resolver: AnswerResolver): Promise<FormFillResult[]> {
        const results: FormFillResult[] = [];
        for (const field of fields) {
            if (["file", "password", "hidden"].includes(field.type)) continue;
            const base = { selector: field.selector, name: field.name, label: field.label };
            const answer = await resolver.resolve(field);
            // Sites prefill fields from the resume. Keep those unless there is a surer answer.
            if (field.value && !field.invalid && (!answer || answer.source === "ai" || normalizeLabel(answer.value) === normalizeLabel(field.value))) {
                results.push({ ...base, value: field.value, filled: true });
                continue;
            }
            if (!answer) {
                results.push({ ...base, value: "", filled: false, reason: "Your profile and resume do not answer this question." });
                continue;
            }
            try {
                results.push({ ...base, value: await fillField(page, field, answer.value), filled: true, source: answer.source });
            } catch (error) {
                if (error instanceof UnfillableFieldError && error.options?.length) field.options = error.options;
                const reason = error instanceof UnfillableFieldError ? error.message : "The field could not be filled.";
                if (!(error instanceof UnfillableFieldError)) logger.debug("Field could not be filled", { label: field.label, type: field.type, error: String(error).slice(0, 300) });
                results.push({ ...base, value: "", filled: false, reason });
            }
        }
        return results;
    }

    detectOutsiderRequiredFields(fields: FormField[], fillResults: FormFillResult[]): MissingField[] {
        return fields
            .filter((field) => field.required && !["file", "hidden", "submit", "button"].includes(field.type))
            .map((field) => ({ field, result: fillResults.find((result) => result.selector === field.selector) }))
            .filter(({ result }) => !result?.filled)
            .map(({ field, result }) => ({ field, reason: result?.reason || "Candidate information not available in profile or resume." }));
    }

    async submit(page: FormPage): Promise<void> {
        const button = await findButton(page, "submit");
        if (!button) throw new Error("Application submit button not found.");
        await bringIntoView(button);
        await button.click();
    }

    /** Attaches the resume and cover letter. Returns required uploads that nothing is available for. */
    private async attachFiles(page: FormPage, fields: FormField[], options: CompleteApplicationOptions, answers: Record<string, string>): Promise<MissingField[]> {
        const missing: MissingField[] = [];
        const files = fields.filter((field) => field.type === "file" && !field.value);
        const describe = (field: FormField) => `${field.label} ${field.name}`;
        const resumeField = files.find((field) => /resume|\bcv\b|curriculum/i.test(describe(field)) && !/cover/i.test(describe(field)))
            ?? files.find((field) => !/cover|photo|picture|transcript|portfolio|certificate|other|additional|image/i.test(describe(field)) && !/^image/i.test(field.accept ?? ""));

        for (const field of files) {
            let payload: { name: string; mimeType: string; buffer: Buffer } | string | null = null;
            let letter: string | null = null;
            if (field === resumeField) payload = await this.loadResume(options);
            else if (/cover/i.test(describe(field)) && options.coverLetter && (!field.accept || /txt|text\/plain/i.test(field.accept))) {
                letter = await options.coverLetter();
                if (letter) payload = { name: "cover-letter.txt", mimeType: "text/plain", buffer: Buffer.from(letter, "utf8") };
            }
            if (payload) {
                try {
                    await page.locator(field.selector).first().setInputFiles(payload, { timeout: 15_000 });
                    // The candidate reads it, together with the answers, before anything is sent.
                    if (letter) answers[field.label || "Cover letter"] = letter;
                    // Sites often read the resume and prefill the form.
                    await pause(1_500);
                    continue;
                } catch (error) {
                    logger.warn("File could not be attached", { label: field.label, error: String(error).slice(0, 200) });
                }
            }
            if (field.required || field === resumeField) {
                missing.push({ field, reason: field === resumeField ? "Your resume file could not be read or attached." : "This upload is not available in JobPilot." });
            }
        }
        return missing;
    }

    private async loadResume({ resume }: CompleteApplicationOptions) {
        if (!resume) return null;
        const name = resume.originalName || "resume.pdf";
        const mimeType = resume.contentType || (/\.docx$/i.test(name) ? "application/vnd.openxmlformats-officedocument.wordprocessingml.document" : "application/pdf");
        if (resume.buffer) return { name, mimeType, buffer: Buffer.from(resume.buffer) };
        if (!resume.fileUrl) return null;
        try {
            if (/^https?:\/\//i.test(resume.fileUrl)) {
                const response = await fetch(resume.fileUrl, { signal: AbortSignal.timeout(20_000) });
                return response.ok ? { name, mimeType, buffer: Buffer.from(await response.arrayBuffer()) } : null;
            }
            const { readFile } = await import("node:fs/promises");
            return { name, mimeType, buffer: await readFile(resume.fileUrl) };
        } catch {
            return null;
        }
    }

    /**
     * Fills and submits an application, one page at a time. It stops, without
     * submitting, as soon as something needs the candidate.
     */
    async completeApplication(startPage: Page, options: CompleteApplicationOptions): Promise<CompleteApplicationResult> {
        const maxSteps = options.maxSteps ?? 12;
        const resolver = await AnswerResolver.create(options);
        const results = new Map<string, FormFillResult>();
        const answers: Record<string, string> = { ...options.savedAnswers };
        let page = startPage;
        let codeUsed = false;

        const finish = (outcome: Partial<CompleteApplicationResult>): CompleteApplicationResult => ({
            success: false,
            confirmationUrl: page.url(),
            filledCount: [...results.values()].filter((result) => result.filled).length,
            fillResults: [...results.values()],
            missingFields: [],
            humanVerification: { detected: false },
            ...outcome,
        });
        const askFor = (missing: MissingField[]) => finish({
            stop: "missing_fields",
            missingFields: missing,
            reason: `The employer's form needs: ${missing.map(({ field }) => field.label || field.name || "an unlabelled field").join(", ")}`,
        });
        const progress = async (step: number, submitAttempted = false) =>
            options.onProgress?.({ url: page.url(), step, answers: { ...answers }, submitAttempted });

        for (let step = 1; step <= maxSteps; step++) {
            // Behind a filled-in form "Apply" sends the application, so it needs the approval.
            if (options.isApproved && (results.size > 0 || options.awaitedApproval)) {
                await this.settle(page);
                await this.dismissInterstitials(page);
            } else page = await this.openForm(page);
            let { root, fields } = await findFormRoot(page);

            const challenge = await this.detectHumanVerification(page);
            if (challenge.type === "2FA_OTP" && resolver.oneTimeCode && !codeUsed) {
                codeUsed = true;
                await this.enterCode(page, resolver.oneTimeCode);
                continue;
            }
            // A challenge next to a form is dealt with once the form is filled.
            if (challenge.detected && (fields.length < 2 || challenge.type === "2FA_OTP" || challenge.type === "EMAIL_VERIFICATION")) {
                await progress(step);
                return finish({ stop: "challenge", humanVerification: challenge, reason: challenge.message });
            }
            if (await detectSignIn(page, fields.length)) {
                await progress(step);
                return finish({
                    stop: "sign_in",
                    humanVerification: { detected: true, type: "SIGN_IN", message: "The employer requires you to sign in or create an account." },
                    reason: "The employer requires you to sign in or create an account.",
                });
            }
            if (fields.length === 0) {
                if (await isPostingClosed(page)) return finish({ stop: "closed", reason: "This job opening is no longer available." });
                if (!(await findButton(root, "next")) && !(await findButton(root, "submit"))) {
                    await progress(step);
                    return finish({ stop: "error", reason: "No application form was found on the employer's page." });
                }
            }

            // Answers can reveal further questions, so scan again until nothing new appears.
            const missingFiles = await this.attachFiles(root, fields, options, answers);
            const done = new Set<string>();
            let missing: MissingField[] = [];
            for (let round = 0; round < FILL_ROUNDS; round++) {
                ({ root, fields } = await findFormRoot(page));
                const pending = fields.filter((field) => !done.has(field.selector));
                if (pending.length === 0) break;
                const filled = await this.fillWith(root, pending, resolver);
                for (const result of filled) {
                    done.add(result.selector);
                    results.set(`${step}:${result.selector}`, result);
                    if (result.filled && result.source && result.label && !/otp|passcode|password|one.?time/i.test(result.label)) answers[result.label] = result.value;
                }
                pending.forEach((field) => done.add(field.selector));
                missing.push(...this.detectOutsiderRequiredFields(pending, filled));
                await pause(300);
            }
            const stillThere = new Set(fields.map((field) => field.selector));
            missing = [...missing.filter(({ field }) => stillThere.has(field.selector)), ...missingFiles];
            await progress(step);
            if (missing.length > 0) return askFor(missing);
            if (options.fillOnly) return finish({ stop: "error", reason: "The form is filled in and ready for you to finish." });

            const next = await findButton(root, "next");
            const submit = await findButton(root, "submit");
            if (!next && !submit) return finish({ stop: "error", reason: "No submit button was found on the employer's form." });

            const unapproved = () => options.isApproved && !options.isApproved({ ...answers })
                ? finish({ stop: "approval", reason: "The application is filled in. Check your answers, then approve sending it." })
                : null;

            if (!submit) {
                // "Review and submit" may already send it.
                const waiting = /submit/i.test(await next!.evaluate((button) => `${button.textContent} ${(button as HTMLInputElement).value ?? ""}`)) ? unapproved() : null;
                if (waiting) return waiting;
                const problem = await this.goToNextStep(page, next!, fields);
                if (problem) return problem.length > 0 ? askFor(problem) : finish({ stop: "error", reason: "The employer's form did not move to the next step." });
                continue;
            }

            const blocking = await this.detectHumanVerification(page);
            if (blocking.detected) return finish({ stop: "challenge", humanVerification: blocking, reason: blocking.message });
            const waiting = unapproved();
            if (waiting) return waiting;

            const before = { text: await submissionVerificationTool.readText(page), url: page.url() };
            await bringIntoView(submit);
            await progress(step, true);
            await submit.click({ timeout: 10_000 });
            const outcome = await this.awaitOutcome(page, before, options.submitWaitMs ?? SUBMIT_WAIT_MS);
            if (outcome.verified) {
                return finish({
                    success: true,
                    reason: outcome.reason,
                    confirmationId: outcome.confirmationId,
                    confirmationUrl: outcome.confirmationUrl,
                    confirmationText: outcome.text,
                    screenshot: await submissionVerificationTool.capture(page, outcome.text ?? ""),
                });
            }
            if (outcome.reason === "already applied") {
                return finish({ stop: "already_applied", reason: "already applied", confirmationText: outcome.text, screenshot: await submissionVerificationTool.capture(page, outcome.text ?? "") });
            }
            if (outcome.challenge) {
                await progress(step);
                return finish({ stop: "challenge", humanVerification: outcome.challenge, reason: outcome.challenge.message });
            }
            if (outcome.rejected.length > 0) {
                // The site refused the form, so nothing was submitted.
                await progress(step);
                return askFor(outcome.rejected);
            }
            if (outcome.newStep) {
                await progress(step + 1);
                continue;
            }
            return finish({ stop: "unconfirmed", reason: UNCONFIRMED });
        }
        return finish({ stop: "error", reason: "The employer's form has more steps than expected." });
    }

    private async enterCode(page: Page, code: string): Promise<void> {
        const inputs = page.locator(OTP_SELECTOR);
        await inputs.first().click({ timeout: 3_000 }).catch(() => {});
        // Typing also works for six separate boxes that move the focus along.
        await page.keyboard.type(code, { delay: 60 });
        const confirm = page.getByRole("button", { name: /verify|confirm|continue|submit|next/i }).first();
        if (await confirm.isVisible().catch(() => false)) await confirm.click({ timeout: 3_000 }).catch(() => {});
        await this.settle(page);
        await pause(1_000);
    }

    private static invalidFields(fields: FormField[]): MissingField[] {
        return fields.filter((field) => field.invalid && (field.required || field.error))
            .map((field) => ({ field, reason: field.error || "The employer's site did not accept this answer." }));
    }

    /** Returns null after moving on, or the fields that the site refused. */
    private async goToNextStep(page: Page, next: Locator, fields: FormField[]): Promise<MissingField[] | null> {
        const signature = (list: FormField[]) => list.map((field) => `${field.type}:${field.label}`).join("|");
        const url = page.url();
        const text = await page.locator("body").innerText().catch(() => "");
        await bringIntoView(next);
        await next.click({ timeout: 10_000 });
        let current = fields;
        for (let waited = 0; waited < 10_000; waited += 500) {
            await pause(500);
            const scan = await findFormRoot(page).catch(() => null);
            if (!scan) continue;
            current = scan.fields;
            if (page.url() !== url || signature(current) !== signature(fields)) return null;
            const invalid = FormTool.invalidFields(current);
            if (invalid.length > 0) return invalid;
            if (fields.length === 0 && await page.locator("body").innerText().catch(() => "") !== text) return null;
        }
        return FormTool.invalidFields(current);
    }

    private async awaitOutcome(page: Page, before: PageBefore, waitMs: number): Promise<{
        verified: boolean; reason: string; text?: string; confirmationId?: string; confirmationUrl?: string;
        challenge?: HumanVerification; rejected: MissingField[]; newStep?: boolean;
    }> {
        const url = page.url();
        const deadline = Date.now() + waitMs;
        let reason = "Application submission could not be verified.";
        while (Date.now() < deadline) {
            await pause(500);
            try {
                const verification = await submissionVerificationTool.verify(page, before);
                if (verification.verified || verification.reason === "already applied") return { ...verification, rejected: [] };
                reason = verification.reason;
                const challenge = await this.detectHumanVerification(page);
                if (challenge.detected) return { verified: false, reason, challenge, rejected: [] };
                const { root, fields } = await findFormRoot(page);
                const rejected = FormTool.invalidFields(fields);
                if (rejected.length > 0) return { verified: false, reason, rejected };
                if (page.url() !== url && fields.length >= 2 && (await findButton(root, "submit"))) return { verified: false, reason, rejected: [], newStep: true };
            } catch {
                // The page is navigating; look again.
            }
        }
        return { verified: false, reason, rejected: [] };
    }
}

export default new FormTool();
