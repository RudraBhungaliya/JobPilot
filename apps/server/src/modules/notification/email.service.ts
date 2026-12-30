import nodemailer from "nodemailer";
import type { Transporter } from "nodemailer";
import { prisma } from "@jobpilot/database";

import logger from "../../core/logger/logger.js";
import type { SubmissionProofSource } from "@jobpilot/database";
import { describeProof } from "../application/submission-proof.js";
import { getWebUrl } from "./email-recipient.js";
import { renderEmail } from "./email.templates.js";

export interface HumanInterventionAlertInput {
    to: string;
    candidateName: string;
    jobTitle: string;
    companyName: string;
    actionUrl: string;
    reason: string;
    jobOpeningUrl?: string;
    verificationType?: string;
    jobLocation?: string;
    salaryDollar?: string;
    applicationId?: string;
    userId?: string;
    alreadyFilledFields?: Array<{ label: string; value: string }>;
    remainingFields?: string[];
    idempotencyKey?: string;
}

export type StatusAlertStatus =
    | "SUBMITTED"
    | "APPLIED"
    | "FAILED"
    | "WAITING_FOR_USER"
    | "INTERVIEW"
    | "OFFER"
    | "REJECTED";

export interface ApplicationSummaryAlertInput {
    to: string;
    candidateName: string;
    jobTitle: string;
    companyName: string;
    status: StatusAlertStatus;
    details?: string;
    confirmationCode?: string;
    /** Who confirmed that it was sent. */
    proofSource?: SubmissionProofSource;
    jobLocation?: string;
    applicationId?: string;
    userId?: string;
    resumeTitle?: string;
    appliedAt?: Date | string;
    idempotencyKey?: string;
}

export interface UpdateEmailInput {
    to: string;
    candidateName: string;
    title: string;
    message: string;
    /** The button. Opens JobPilot when it is left out. */
    action?: { label: string; url: string };
    userId?: string;
    idempotencyKey?: string;
    dedupeWindowMs?: number;
}

export interface EmailResult {
    success: boolean;
    deduplicated?: boolean;
    /** The provider accepted the message for the intended recipient. */
    delivered?: boolean;
    /** Sending failed for now; the outbox worker will retry. */
    queued?: boolean;
    /** Set when a development sandbox sent the message to another inbox. */
    redirectedTo?: string;
    error?: string;
}

interface OutgoingEmail {
    to: string;
    subject: string;
    text: string;
    html?: string;
    idempotencyKey?: string;
    dedupeWindowMs?: number;
    userId?: string;
    applicationId?: string;
}

interface TransportResult {
    ok: boolean;
    id?: string;
    redirectedTo?: string;
    error?: string;
    retryable?: boolean;
}

const MINUTE_MS = 60 * 1000;
const RETRY_DELAYS_MS = [1, 5, 15, 60, 360].map((minutes) => minutes * MINUTE_MS);
const MAX_ATTEMPTS = RETRY_DELAYS_MS.length + 1;
/** A claimed row is invisible to other workers for this long. */
const LEASE_MS = 5 * MINUTE_MS;
const FOREVER_MS = 10 * 365 * 24 * 60 * MINUTE_MS;

/** Placeholder codes the pipeline uses when an employer shows no reference. */
const SYNTHETIC_CONFIRMATION_CODES = new Set([
    "API-OFFICIAL-CONFIRMED",
    "VERIFIED-PORTAL-SUBMISSION",
    "VERIFIED-AGENTIC-AUTOFILL",
    "OFFICIAL-SUBMISSION-CONFIRMED",
]);

const PERMANENT_ERROR =
    /not configured|testing email|only send|verify a domain|unverified|not verified|invalid|EMAIL_FROM|missing required|unauthorized|EAUTH/i;

class EmailService {
    private transporter: Transporter | null = null;
    private recentIdempotencyKeys: Map<string, number> = new Map();
    private pendingClears: Set<Promise<unknown>> = new Set();
    private retryTimer: NodeJS.Timeout | null = null;
    private static readonly DEDUP_TTL_MS = 30 * MINUTE_MS;
    private static readonly MAX_DEDUP_KEYS = 2000;

    /** Created on first use, so it does not depend on when .env is loaded. */
    private getTransporter(): Transporter | null {
        if (this.transporter) return this.transporter;
        const { SMTP_HOST: host, SMTP_USER: user, SMTP_PASS: pass } = process.env;
        if (!host || !user || !pass) return null;
        const port = Number(process.env.SMTP_PORT) || 587;
        this.transporter = nodemailer.createTransport({
            host,
            port,
            secure: port === 465,
            auth: { user, pass },
            connectionTimeout: 10_000,
            greetingTimeout: 10_000,
            socketTimeout: 20_000,
        });
        return this.transporter;
    }

    /** Which provider is active, and whether it can reach arbitrary recipients. */
    getProviderStatus(): { provider: "smtp" | "resend" | "none"; canReachAnyRecipient: boolean; note?: string } {
        if (this.getTransporter()) return { provider: "smtp", canReachAnyRecipient: true };
        if (!process.env.RESEND_API_KEY?.startsWith("re_")) {
            return {
                provider: "none",
                canReachAnyRecipient: false,
                note: "Email is not configured. Set the SMTP_* variables, or RESEND_API_KEY with a verified domain.",
            };
        }
        const from = process.env.RESEND_FROM_EMAIL || process.env.EMAIL_FROM || "";
        if (!from || /@(resend\.dev|gmail\.com|yahoo\.com|hotmail\.com|outlook\.com)/i.test(from)) {
            return {
                provider: "resend",
                canReachAnyRecipient: false,
                note: "Resend's shared test sender only delivers to the Resend account owner. Verify a domain and set RESEND_FROM_EMAIL, or configure SMTP.",
            };
        }
        return { provider: "resend", canReachAnyRecipient: true };
    }

    /**
     * Forget earlier checkpoint alerts so the next checkpoint sends a new one,
     * and cancel alerts still waiting for retry, because they are now stale.
     */
    public clearApplicationAlertHistory(applicationId: string): void {
        if (!applicationId) return;
        const prefix = `hitl:${applicationId}`;
        for (const key of this.recentIdempotencyKeys.keys()) {
            if (key.startsWith(prefix)) this.recentIdempotencyKeys.delete(key);
        }
        const clear = (async () => {
            await prisma.emailDelivery.updateMany({
                where: { dedupeKey: { startsWith: prefix }, status: "PENDING" },
                data: { status: "CANCELLED", text: null, html: null },
            });
            await prisma.emailDelivery.updateMany({
                where: { dedupeKey: { startsWith: prefix } },
                data: { dedupeKey: null },
            });
        })().catch((err) => logger.warn("EmailService: could not clear alert history", { error: String(err) }));
        this.pendingClears.add(clear);
        void clear.finally(() => this.pendingClears.delete(clear));
    }

    private reserveKey(key: string, windowMs: number): boolean {
        const reservedAt = this.recentIdempotencyKeys.get(key);
        if (reservedAt !== undefined && Date.now() - reservedAt < windowMs) return false;
        this.recentIdempotencyKeys.set(key, Date.now());
        while (this.recentIdempotencyKeys.size > EmailService.MAX_DEDUP_KEYS) {
            const oldest = this.recentIdempotencyKeys.keys().next().value;
            if (oldest === undefined) break;
            this.recentIdempotencyKeys.delete(oldest);
        }
        return true;
    }

    /**
     * Record the message in the outbox, then try to send it straight away.
     * Never throws: delivery problems must not affect the application pipeline.
     */
    private async deliver(input: OutgoingEmail): Promise<Omit<EmailResult, "success">> {
        await Promise.all(this.pendingClears);

        const key = input.idempotencyKey;
        const windowMs = input.dedupeWindowMs ?? EmailService.DEDUP_TTL_MS;
        const duplicate = { deduplicated: true, delivered: false, queued: false };
        if (key && !this.reserveKey(key, windowMs)) return duplicate;

        let deliveryId: string | null = null;
        try {
            if (key) {
                const existing = await prisma.emailDelivery.findFirst({
                    where: {
                        dedupeKey: key,
                        status: { in: ["PENDING", "SENT", "REDIRECTED"] },
                        createdAt: { gte: new Date(Date.now() - windowMs) },
                    },
                    select: { id: true },
                });
                if (existing) return duplicate;
            }
            const row = await prisma.emailDelivery.create({
                data: {
                    userId: input.userId,
                    applicationId: input.applicationId,
                    recipient: input.to,
                    subject: input.subject,
                    text: input.text,
                    html: input.html,
                    dedupeKey: key,
                    attempts: 1,
                    nextAttemptAt: new Date(Date.now() + LEASE_MS),
                },
            });
            deliveryId = row.id;
        } catch (err) {
            logger.warn("EmailService: outbox unavailable, sending without retry support", { error: String(err) });
        }

        const result = await this.transport(input, deliveryId ?? key);
        const queued = deliveryId ? await this.recordAttempt(deliveryId, 1, result) : false;
        if (!result.ok && !queued && key) this.recentIdempotencyKeys.delete(key);

        return {
            deduplicated: false,
            delivered: result.ok && !result.redirectedTo,
            queued,
            redirectedTo: result.redirectedTo,
            error: result.error,
        };
    }

    /** Persist an attempt's outcome. Returns true if it will be retried. */
    private async recordAttempt(id: string, attempts: number, result: TransportResult): Promise<boolean> {
        const willRetry = !result.ok && result.retryable !== false && attempts < MAX_ATTEMPTS;
        if (!result.ok) {
            logger.warn("EmailService: delivery attempt failed", { id, attempts, willRetry, error: result.error });
        }
        try {
            await prisma.emailDelivery.updateMany({
                where: { id, status: "PENDING" },
                data: willRetry
                    ? {
                          lastError: result.error,
                          nextAttemptAt: new Date(Date.now() + (RETRY_DELAYS_MS[attempts - 1] ?? LEASE_MS)),
                      }
                    : {
                          status: !result.ok ? "FAILED" : result.redirectedTo ? "REDIRECTED" : "SENT",
                          providerId: result.id,
                          sentAt: result.ok ? new Date() : null,
                          lastError: result.redirectedTo
                              ? "Sent to the development sandbox inbox instead of the recipient."
                              : result.error ?? null,
                          text: null,
                          html: null,
                      },
            });
        } catch (err) {
            logger.warn("EmailService: could not record delivery attempt", { id, error: String(err) });
        }
        return willRetry;
    }

    private async transport(
        input: Pick<OutgoingEmail, "to" | "subject" | "text" | "html">,
        providerKey?: string,
    ): Promise<TransportResult> {
        try {
            const transporter = this.getTransporter();
            if (transporter) {
                const configuredFrom = process.env.EMAIL_FROM;
                // Resend's shared sender is not valid on another mail server.
                const from =
                    configuredFrom && !/@resend\.dev/i.test(configuredFrom)
                        ? configuredFrom
                        : `JobPilot <${process.env.SMTP_USER}>`;
                const sent = await transporter.sendMail({
                    from,
                    to: input.to,
                    subject: input.subject,
                    text: input.text,
                    html: input.html,
                });
                const accepted = (sent.accepted || []).some(
                    (recipient) => String(recipient).toLowerCase() === input.to.toLowerCase(),
                );
                return accepted
                    ? { ok: true, id: sent.messageId }
                    : { ok: false, retryable: false, error: "The mail server rejected the recipient." };
            }

            const { default: emailProvider } = await import("./providers/email.provider.js");
            const sent = await emailProvider.send({ ...input, idempotencyKey: providerKey });
            if (sent.success) return { ok: true, id: sent.id, redirectedTo: sent.redirectedTo };
            const error = sent.error || "The email provider rejected the message.";
            return { ok: false, error, retryable: !PERMANENT_ERROR.test(error) };
        } catch (err: any) {
            const responseCode = Number(err?.responseCode) || 0;
            const error = err?.message || String(err);
            return {
                ok: false,
                error,
                retryable: responseCode < 500 && err?.code !== "EAUTH",
            };
        }
    }

    /** Send every message whose retry is due. Safe to run from several processes. */
    async processOutbox(limit = 20): Promise<number> {
        const due = await prisma.emailDelivery.findMany({
            where: { status: "PENDING", nextAttemptAt: { lte: new Date() } },
            orderBy: { nextAttemptAt: "asc" },
            take: limit,
        });
        let sent = 0;
        for (const row of due) {
            const claimed = await prisma.emailDelivery.updateMany({
                where: { id: row.id, status: "PENDING", attempts: row.attempts, nextAttemptAt: { lte: new Date() } },
                data: { attempts: { increment: 1 }, nextAttemptAt: new Date(Date.now() + LEASE_MS) },
            });
            if (claimed.count === 0) continue;
            const result = await this.transport(
                { to: row.recipient, subject: row.subject, text: row.text ?? "", html: row.html ?? undefined },
                row.id,
            );
            await this.recordAttempt(row.id, row.attempts + 1, result);
            if (result.ok) sent++;
        }
        return sent;
    }

    startOutboxWorker(intervalMs = 30_000): void {
        if (this.retryTimer) return;
        const tick = async () => {
            try {
                await this.processOutbox();
            } catch (err) {
                logger.warn("EmailService: outbox run failed", { error: String(err) });
            }
            if (this.retryTimer) this.retryTimer = setTimeout(tick, intervalMs);
        };
        this.retryTimer = setTimeout(tick, 1000);
    }

    stopOutboxWorker(): void {
        if (this.retryTimer) clearTimeout(this.retryTimer);
        this.retryTimer = null;
    }

    private toResult(outcome: Partial<EmailResult> | undefined): EmailResult {
        const { deduplicated = false, delivered = false, queued = false, redirectedTo, error } = outcome ?? {};
        return { success: !error || queued, deduplicated, delivered, queued, redirectedTo, error };
    }

    async sendHumanInterventionAlert(input: HumanInterventionAlertInput): Promise<EmailResult> {
        const remaining = input.remainingFields?.length ? input.remainingFields : [input.reason];
        const rows = [
            { label: "Position", value: input.jobTitle },
            { label: "Company", value: input.companyName },
            ...(input.jobLocation ? [{ label: "Location", value: input.jobLocation }] : []),
            ...(input.verificationType ? [{ label: "What's needed", value: input.verificationType }] : []),
        ];
        const email = renderEmail({
            subject: `Action required: ${input.jobTitle} at ${input.companyName}`,
            heading: "Your application is paused and needs you",
            greetingName: input.candidateName || "there",
            paragraphs: [input.reason, "Your progress is saved. Open the checkpoint to finish, and JobPilot will continue from there."],
            accent: "#d97706",
            rows,
            listTitle: "Still needed from you",
            list: remaining.filter(Boolean),
            action: { label: "Continue application", url: input.actionUrl },
            links: input.jobOpeningUrl ? [{ label: "Job posting", url: input.jobOpeningUrl }] : [],
        });
        return this.toResult(
            await this.deliver({
                to: input.to,
                ...email,
                userId: input.userId,
                applicationId: input.applicationId,
                idempotencyKey:
                    input.idempotencyKey ?? (input.applicationId ? `hitl:${input.applicationId}` : undefined),
            }),
        );
    }

    async sendApplicationStatusAlert(input: ApplicationSummaryAlertInput): Promise<EmailResult> {
        const submitted = input.status === "SUBMITTED" || input.status === "APPLIED";
        const role = `${input.jobTitle} at ${input.companyName}`;
        const proof = describeProof(input.proofSource, role);
        const copy = {
            SUBMITTED: { subject: `${proof.title}: ${role}`, heading: proof.title, body: proof.message, accent: "#059669" },
            FAILED: { subject: `Application not submitted: ${role}`, heading: "Your application could not be submitted", body: `JobPilot could not submit your application for ${role}. You can retry it from your dashboard or apply on the employer's site.`, accent: "#dc2626" },
            WAITING_FOR_USER: { subject: `Action required: ${role}`, heading: "Your application needs you", body: `Your application for ${role} is paused until you respond.`, accent: "#d97706" },
            INTERVIEW: { subject: `Interview stage: ${role}`, heading: "Your application moved to interview", body: `Your application for ${role} is now at the interview stage.`, accent: "#2563eb" },
            OFFER: { subject: `Offer: ${role}`, heading: "You have an offer", body: `Your application for ${role} is now marked as an offer.`, accent: "#059669" },
            REJECTED: { subject: `Application closed: ${role}`, heading: "This application was not successful", body: `Your application for ${role} is now marked as rejected.`, accent: "#6b7280" },
        }[submitted ? "SUBMITTED" : (input.status as Exclude<StatusAlertStatus, "SUBMITTED" | "APPLIED">)];

        const code =
            input.confirmationCode && !SYNTHETIC_CONFIRMATION_CODES.has(input.confirmationCode)
                ? input.confirmationCode
                : null;
        const rows = [
            { label: "Position", value: input.jobTitle },
            { label: "Company", value: input.companyName },
            ...(input.jobLocation ? [{ label: "Location", value: input.jobLocation }] : []),
            ...(submitted && input.resumeTitle ? [{ label: "Resume", value: input.resumeTitle }] : []),
            ...(submitted ? [{ label: "Submitted", value: new Date(input.appliedAt ?? Date.now()).toUTCString() }] : []),
            ...(submitted ? [{ label: "Employer reference", value: code ?? "None provided" }] : []),
        ];
        const email = renderEmail({
            subject: copy.subject,
            heading: copy.heading,
            greetingName: input.candidateName || "there",
            paragraphs: [copy.body, ...(input.details && !submitted ? [`Details: ${input.details}`] : [])],
            accent: copy.accent,
            rows,
            action: { label: "View in dashboard", url: `${getWebUrl()}/?tab=pipeline` },
        });
        return this.toResult(
            await this.deliver({
                to: input.to,
                ...email,
                userId: input.userId,
                applicationId: input.applicationId,
                idempotencyKey:
                    input.idempotencyKey ??
                    (input.applicationId
                        ? `app-status:${input.applicationId}:${submitted ? "SUBMITTED" : input.status}`
                        : undefined),
                // An application is submitted once; other statuses can recur after a retry.
                dedupeWindowMs: submitted ? FOREVER_MS : undefined,
            }),
        );
    }

    /** General account update: agent runs, search loops and similar. */
    async sendUpdate(input: UpdateEmailInput): Promise<EmailResult> {
        const email = renderEmail({
            subject: input.title,
            heading: input.title,
            greetingName: input.candidateName || "there",
            paragraphs: [input.message],
            accent: "#2563eb",
            action: input.action ?? { label: "Open JobPilot", url: getWebUrl() },
        });
        return this.toResult(
            await this.deliver({ to: input.to, ...email, userId: input.userId, idempotencyKey: input.idempotencyKey, dedupeWindowMs: input.dedupeWindowMs }),
        );
    }
}

export default new EmailService();
