import test from "node:test";
import assert from "node:assert/strict";
import { prisma } from "@jobpilot/database";

import applicationService from "../modules/application/application.service.js";
import emailService from "../modules/notification/email.service.js";
import emailProvider from "../modules/notification/providers/email.provider.js";
import { resolveRecipient } from "../modules/notification/email-recipient.js";
import { escapeHtml, renderEmail, safeUrl } from "../modules/notification/email.templates.js";
import { isEmailedTransition } from "../modules/notification/application-mailer.js";
import notificationService from "../modules/notification/notification.service.js";

test("Recipient resolution uses the address the candidate provided", () => {
    assert.equal(resolveRecipient({ email: "login@site.com", profile: { email: "me@site.com" } }), "me@site.com");
    assert.equal(resolveRecipient({ email: "login@site.com", profile: { email: null } }), "login@site.com");
    assert.equal(resolveRecipient({ email: "candidate@jobpilot.io", profile: null }), null);
    assert.equal(resolveRecipient({ email: "not-an-address" }), null);
    assert.equal(resolveRecipient({ email: "a@b.com, c@d.com" }), null);
});

test("Templates escape scraped values and drop unsafe links", () => {
    assert.equal(escapeHtml(`<a href="x">`), "&lt;a href=&quot;x&quot;&gt;");
    assert.equal(safeUrl("javascript:alert(1)"), null);
    const email = renderEmail({
        subject: "Hello\r\nBcc: someone@example.com",
        heading: "<script>alert(1)</script>",
        greetingName: "Asha",
        paragraphs: ["<img src=x onerror=1>"],
        accent: "#000000",
        action: { label: "Open", url: "javascript:alert(1)" },
    });
    assert.ok(!email.subject.includes("\n"));
    assert.ok(!email.html.includes("<script>"));
    assert.ok(!email.html.includes("<img"));
    assert.ok(!email.html.includes("javascript:"));
});

test("Only meaningful status changes are emailed", () => {
    assert.equal(isEmailedTransition("SUBMITTING", "SUBMITTED"), true);
    assert.equal(isEmailedTransition("SUBMITTED", "APPLIED"), false);
    assert.equal(isEmailedTransition("APPLIED", "INTERVIEW"), true);
    assert.equal(isEmailedTransition("QUEUED", "TAILORING"), false);
    assert.equal(isEmailedTransition("FAILED", "FAILED"), false);
});

test("Email outbox", async (t) => {
    const suffix = `${Date.now()}`;
    const recipient = `candidate-${suffix}@example.com`;
    const originalSend = emailProvider.send.bind(emailProvider);
    let sent: any[] = [];
    let respond: () => any = () => ({ success: true, id: "msg_1" });
    let userId = "";
    let applicationId = "";

    t.before(async () => {
        emailProvider.send = async (options: any) => {
            sent.push(options);
            return respond();
        };
        const user = await prisma.user.create({
            data: {
                email: `login-${suffix}@example.com`,
                password: "x",
                profile: { create: { firstName: "Asha", lastName: "Rao", email: recipient, phone: "1234567" } },
            },
        });
        userId = user.id;
        const company = await prisma.company.create({ data: { userId, name: "Acme <Labs>" } });
        const job = await prisma.job.create({
            data: { userId, companyId: company.id, title: "Engineer", location: "Pune", url: "https://example.com/1" },
        });
        const resume = await prisma.resume.create({
            data: { userId, title: "Resume", originalName: "r.pdf", fileUrl: "/tmp/r.pdf" },
        });
        const application = await prisma.application.create({
            data: { userId, jobId: job.id, resumeId: resume.id, status: "SUBMITTING" },
        });
        applicationId = application.id;
    });

    t.beforeEach(() => {
        sent = [];
        respond = () => ({ success: true, id: "msg_1" });
    });

    t.after(async () => {
        emailProvider.send = originalSend;
        await prisma.user.delete({ where: { id: userId } });
    });

    await t.test("a failed application is emailed to the profile address", async () => {
        await applicationService.updateApplication(applicationId, { status: "FAILED", failureReason: "Posting closed" });
        assert.equal(sent.length, 1);
        assert.equal(sent[0].to, recipient);
        assert.match(sent[0].html, /Acme &lt;Labs&gt;/);
        assert.match(sent[0].text, /Posting closed/);
        const row = await prisma.emailDelivery.findFirst({ where: { applicationId } });
        assert.equal(row?.status, "SENT");
        assert.equal(row?.html, null, "bodies are cleared after sending");
    });

    await t.test("a temporary outage is retried until it is delivered", async () => {
        respond = () => ({ success: false, error: "503 service unavailable" });
        const first = await emailService.sendUpdate({
            to: recipient, candidateName: "Asha", title: "Retry me", message: "Body", userId, idempotencyKey: `retry-${suffix}`,
        });
        assert.equal(first.delivered, false);
        assert.equal(first.queued, true);

        const where = { dedupeKey: `retry-${suffix}` };
        await emailService.processOutbox();
        assert.equal((await prisma.emailDelivery.findFirst({ where }))?.status, "PENDING", "not due yet");

        await prisma.emailDelivery.updateMany({ where, data: { nextAttemptAt: new Date(0) } });
        respond = () => ({ success: true, id: "msg_2" });
        await emailService.processOutbox();
        const row = await prisma.emailDelivery.findFirst({ where });
        assert.equal(row?.status, "SENT");
        assert.equal(row?.attempts, 2);
        assert.equal(sent[0].idempotencyKey, sent[1].idempotencyKey, "retries reuse the provider key");
    });

    await t.test("a configuration error is reported and not retried", async () => {
        respond = () => ({ success: false, error: "Email provider is not configured." });
        const result = await emailService.sendUpdate({
            to: recipient, candidateName: "Asha", title: "No provider", message: "Body", userId,
        });
        assert.equal(result.success, false);
        assert.equal(result.queued, false);
        assert.match(result.error ?? "", /not configured/);
    });

    await t.test("a sandbox redirect is not reported as delivered", async () => {
        respond = () => ({ success: true, id: "msg_3", redirectedTo: "owner@example.com" });
        const result = await emailService.sendUpdate({
            to: recipient, candidateName: "Asha", title: "Redirected", message: "Body", userId,
        });
        assert.equal(result.delivered, false);
        assert.equal(result.redirectedTo, "owner@example.com");
    });

    await t.test("agent and loop updates are emailed; notifications created through the API are not", async () => {
        await notificationService.create(userId, { type: "SYSTEM", title: "3 new jobs", message: "Found" });
        assert.equal(sent.length, 1);
        assert.equal(sent[0].to, recipient);
        await notificationService.create(userId, { type: "SYSTEM", title: "From API", message: "x" }, { email: false });
        assert.equal(sent.length, 1);
    });

    await t.test("a placeholder employer reference is never presented as a real one", async () => {
        await emailService.sendApplicationStatusAlert({
            to: recipient, candidateName: "Asha", jobTitle: "Engineer", companyName: "Acme",
            status: "SUBMITTED", confirmationCode: "VERIFIED-PORTAL-SUBMISSION",
        });
        assert.ok(!sent[0].text.includes("VERIFIED-PORTAL-SUBMISSION"));
        assert.match(sent[0].text, /Employer reference: None provided/);
    });
});
