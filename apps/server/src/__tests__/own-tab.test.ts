import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { chromium } from "playwright";
import { prisma } from "@jobpilot/database";
import { openGate } from "./fixtures/open-gate.js";
import { startForms } from "./fixtures/application-forms.js";
import applicationController from "../modules/application/application.controller.js";
import applicationSubmitService from "../modules/application/application-submit.service.js";
import autoApplyService from "../modules/application/auto-apply.service.js";
import applyService from "../modules/browser/apply.service.js";
import browserPool from "../modules/browser/browser.manager.js";
import everydayBrowsers from "../modules/browser/everyday-browser.js";
import tailoringService from "../modules/ai/tailoring.service.js";
import emailService from "../modules/notification/email.service.js";
import atsRateLimiter from "../modules/queue/ats-rate-limiter.js";

process.env.REQUIRE_SUBMISSION_APPROVAL = "false";

test("an application continues in the tab where the candidate signed in by themselves", async (t) => {
    openGate(t);
    t.mock.method(atsRateLimiter, "waitForSlot", async () => {});
    t.mock.method(tailoringService, "tailorForJob", async () => ({ confidence: "HIGH", questionAnswers: {} }) as never);
    t.mock.method(emailService as any, "deliver", async () => ({ success: true, id: "test" }));
    t.mock.method(autoApplyService, "detectAtsProvider", () => "workday");
    const forms = await startForms();
    const directory = await mkdtemp(path.join(tmpdir(), "jobpilot-own-tab-"));
    const empty = await mkdtemp(path.join(tmpdir(), "jobpilot-own-tab-"));
    const resume = path.join(empty, "resume.pdf");
    await writeFile(resume, "%PDF-1.4");
    const own = await chromium.launchPersistentContext(directory, { headless: true, args: ["--remote-debugging-port=0"] });
    const user = await prisma.user.create({ data: {
        email: `own-tab-${Date.now()}@example.com`, password: "x",
        profile: { create: {
            firstName: "Asha", lastName: "Rao", email: "asha@example.com", phone: "+91 98765 43210", city: "Pune",
            educations: { create: { degree: "B.Tech", institution: "Example University" } },
            experiences: { create: { company: "Acme", title: "Engineer" } },
        } },
    } });
    t.after(async () => {
        await applyService.closeHeld();
        await browserPool.closeAll();
        await own.close();
        await forms.close();
        await prisma.user.delete({ where: { id: user.id } });
        await rm(directory, { recursive: true, force: true });
        await rm(empty, { recursive: true, force: true });
    });
    const company = await prisma.company.create({ data: { userId: user.id, name: "Example" } });
    const { id: resumeId } = await prisma.resume.create({ data: { userId: user.id, title: "Resume", originalName: "asha.pdf", fileUrl: resume, status: "READY", extractedText: "Asha Rao, engineer" } });
    const url = `${forms.url}/members`;
    const job = await prisma.job.create({ data: { userId: user.id, companyId: company.id, title: "Engineer", location: "Pune", url } });
    const { id } = await prisma.application.create({ data: { userId: user.id, jobId: job.id, resumeId, status: "QUEUED" } });
    await applicationSubmitService.submitApplication(user.id, id);
    const read = () => prisma.application.findUniqueOrThrow({ where: { id }, include: { checkpoint: true } });
    assert.equal((await read()).checkpoint?.kind, "sign_in");

    const press = async () => {
        const result = { status: 200, body: undefined as any };
        const response = { status: (code: number) => { result.status = code; return response; }, json: (body: unknown) => { result.body = body; return response; } } as any;
        await applicationController.resolveCheckpoint({ params: { id }, query: {}, headers: {}, body: { answers: { sign_in: "done" } }, user: { id: user.id }, get: () => '"Brave";v="159"' } as any, response);
        return result;
    };

    t.mock.method(everydayBrowsers as any, "directoryOf", () => empty);
    const refused = await press();
    assert.equal(refused.status, 503);
    assert.match(refused.body.message, /remote-debugging/);
    assert.equal(refused.body.canUseSeparateWindow, true);
    assert.equal((await read()).status, "WAITING_FOR_USER", "the step is still there to continue");

    (everydayBrowsers as any).directoryOf = () => directory;
    const tab = own.pages()[0]!;
    await tab.goto(url);
    await tab.fill("[name=pw]", "only-the-candidate-knows");
    await Promise.all([tab.waitForEvent("load"), tab.click("button")]);
    const tabs = own.pages().length;

    const pressed = await press();
    assert.equal(pressed.status, 200, pressed.body?.message);
    await applicationSubmitService.submitApplication(user.id, id);
    const done = await read();
    assert.equal(done.status, "APPLIED", done.failureReason ?? "");
    assert.equal(forms.submissions.length, 1);
    assert.equal(own.pages().length, tabs, "no other tab was opened");
    assert.match(await tab.innerText("body"), /submitted/, "it was sent from the candidate's own tab, which stays open");
});
