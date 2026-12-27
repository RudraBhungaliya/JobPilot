import test from "node:test";
import { openGate } from "./fixtures/open-gate.js";
import assert from "node:assert/strict";
import { readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { prisma } from "@jobpilot/database";
import formTool, { type CompleteApplicationOptions } from "../modules/agent/tools/form.tool.js";
import autoFillNode from "../modules/agent/nodes/auto-fill.node.js";
import type { AgentStateType } from "../modules/agent/graph/state.js";
import applicationSubmitService from "../modules/application/application-submit.service.js";
import applyAdapterRegistry from "../modules/application/adapters/apply-adapter.registry.js";
import applicationController from "../modules/application/application.controller.js";
import applicationService from "../modules/application/application.service.js";
import autoApplyService, { needsAccount } from "../modules/application/auto-apply.service.js";
import checkpoints from "../modules/application/application-checkpoint.service.js";
import tailoringService from "../modules/ai/tailoring.service.js";
import applyService from "../modules/browser/apply.service.js";
import browserSessions from "../modules/browser/browser-session.service.js";
import browserPool from "../modules/browser/browser.manager.js";
import emailService from "../modules/notification/email.service.js";
import humanActionService from "../modules/human-action/human-action.service.js";
import atsRateLimiter from "../modules/queue/ats-rate-limiter.js";
import applicationQueueService from "../modules/queue/application-queue.service.js";
import { startForms } from "./fixtures/application-forms.js";

process.env.REQUIRE_SUBMISSION_APPROVAL = "false";

test("Applications stop at a checkpoint and continue after the candidate acts", async (t) => {
    openGate(t);
    const forms = await startForms();
    const resumePath = join(tmpdir(), `resume-${process.pid}.pdf`);
    const complete = formTool.completeApplication.bind(formTool);
    let userId = "";
    let companyId = "";
    let resumeId = "";

    t.before(async () => {
        await writeFile(resumePath, "%PDF-1.4");
        t.mock.method(atsRateLimiter, "waitForSlot", async () => {});
        t.mock.method(tailoringService, "tailorForJob", async () => ({ confidence: "HIGH", questionAnswers: {} }) as never);
        t.mock.method(emailService as any, "deliver", async () => ({ success: true, id: "test" }));
        t.mock.method(formTool, "completeApplication", (page: any, options: CompleteApplicationOptions) => complete(page, { ...options, submitWaitMs: 3_000 }));
        const user = await prisma.user.create({
            data: {
                email: `submit-${Date.now()}@example.com`, password: "x",
                profile: { create: {
                    firstName: "Asha", lastName: "Rao", email: "asha@example.com", phone: "+91 98765 43210", city: "Pune",
                    educations: { create: { degree: "B.Tech", institution: "Example University" } },
                    experiences: { create: { company: "Acme", title: "Engineer" } },
                } },
            },
        });
        userId = user.id;
        companyId = (await prisma.company.create({ data: { userId, name: "Example" } })).id;
        resumeId = (await prisma.resume.create({ data: { userId, title: "Resume", originalName: "asha.pdf", fileUrl: resumePath, status: "READY", extractedText: "Asha Rao, engineer" } })).id;
    });
    t.beforeEach(() => { forms.submissions.length = 0; });
    t.after(async () => {
        await applyService.closeHeld();
        await browserPool.closeAll();
        await forms.close();
        await prisma.user.delete({ where: { id: userId } });
        await rm(resumePath, { force: true });
    });

    const createJob = (path: string) => prisma.job.create({ data: { userId, companyId, title: `Engineer ${path}`, location: "Pune", url: `${forms.url}${path}` } });
    const start = async (path: string) => {
        const job = await createJob(path);
        const { id } = await prisma.application.create({ data: { userId, jobId: job.id, resumeId, status: "QUEUED" } });
        await applicationSubmitService.submitApplication(userId, id);
        return id;
    };
    const read = (id: string) => prisma.application.findUniqueOrThrow({ where: { id }, include: { checkpoint: true, queueRecord: true } });
    const pending = async (id: string) => (await humanActionService.getPendingActions(userId, id))[0]!;
    const act = async (id: string, answers: Record<string, string>) => {
        await humanActionService.resolveAction(userId, (await pending(id)).id, answers);
        await applicationSubmitService.submitApplication(userId, id);
        return read(id);
    };

    await t.test("a missing answer pauses, and only the candidate can continue it", async () => {
        const id = await start("/job");
        const paused = await read(id);
        assert.equal(paused.status, "WAITING_FOR_USER");
        assert.equal(paused.queueRecord?.status, "WAITING_FOR_USER");
        assert.equal(paused.checkpoint?.kind, "missing_fields");
        assert.equal(paused.checkpoint?.url, `${forms.url}/wizard`);
        assert.deepEqual((await pending(id)).questions, [{ selector: "What is your badge colour?", label: "What is your badge colour?", type: "text", required: true, hint: "Your profile and resume do not answer this question." }]);

        await applicationSubmitService.submitApplication(userId, id);
        await applicationQueueService.enqueue({ applicationId: id, userId });
        assert.equal((await read(id)).queueRecord?.status, "WAITING_FOR_USER", "nothing restarts it automatically");
        assert.equal(forms.submissions.length, 0);

        const done = await act(id, { "What is your badge colour?": "Blue" });
        assert.equal(done.status, "APPLIED", done.failureReason ?? "");
        assert.equal(done.checkpoint, null);
        assert.equal(done.confirmationCode, null, "no confirmation number is invented");
        assert.equal(forms.submissions.length, 1);
        assert.deepEqual(forms.submissions[0]!.fields.badge, ["Blue"]);
    });

    await t.test("an unconfirmed submission is never repeated without permission", async () => {
        const id = await start("/silent");
        assert.equal((await read(id)).checkpoint?.kind, "unconfirmed");
        assert.equal((await read(id)).checkpoint?.submitAttempted, true);

        assert.equal((await act(id, { checkpoint: "RESOLVED" })).status, "WAITING_FOR_USER", "an unrelated answer is not permission");
        assert.equal(forms.submissions.length, 1);
        await act(id, { submission_outcome: "retry" });
        assert.equal(forms.submissions.length, 2);
        const done = await act(id, { submission_outcome: "submitted" });
        assert.equal(done.status, "APPLIED");
        assert.equal(forms.submissions.length, 2);
    });

    await t.test("only the employer's own confirmation counts, and it is kept", async () => {
        const proofOf = (id: string) => prisma.submissionProof.findUnique({ where: { applicationId: id } });
        const wait = (formTool as any).awaitOutcome.bind(formTool);
        const quick = t.mock.method(formTool as any, "awaitOutcome", (page: unknown, before: unknown) => wait(page, before, 2_000));
        try {
            for (const path of ["/says-later", "/toast-only", "/mixed"]) {
                const id = await start(path);
                const paused = await read(id);
                assert.equal(paused.status, "WAITING_FOR_USER", path);
                assert.equal(paused.checkpoint?.kind, "unconfirmed", path);
                assert.equal(paused.appliedAt, null, path);
                assert.equal(await proofOf(id), null, path);
                assert.equal(await prisma.notification.count({ where: { applicationId: id, type: "APPLICATION_SUBMITTED" } }), 0, path);
            }
        } finally {
            quick.mock.restore();
        }

        const polite = await start("/polite");
        assert.equal((await read(polite)).status, "APPLIED");
        const proof = (await proofOf(polite))!;
        assert.equal(proof.source, "EMPLOYER");
        assert.equal(proof.text, "Thank you for your interest in joining the Everpure team!");
        assert.deepEqual([...proof.screenshot!.slice(0, 2)], [0xff, 0xd8], "a picture of the page");
        const [told, ...more] = await prisma.notification.findMany({ where: { applicationId: polite, type: "APPLICATION_SUBMITTED" } });
        assert.match(told!.message, /employer's site confirmed it/);
        assert.equal(more.length, 0, "told once");

        const onFile = await start("/on-file");
        assert.equal((await read(onFile)).status, "APPLIED");
        assert.equal((await proofOf(onFile))?.source, "EMPLOYER_ON_FILE");

        const silent = await start("/silent?word");
        await act(silent, { submission_outcome: "submitted" });
        assert.equal((await proofOf(silent))?.source, "CANDIDATE");
        assert.match((await prisma.notification.findFirstOrThrow({ where: { applicationId: silent, type: "APPLICATION_SUBMITTED" } })).message, /has not seen a confirmation/);

        const saved = await start("/silent?manual");
        for (const status of ["APPLIED", "SUBMITTED"] as const) {
            await assert.rejects(applicationService.updateApplication(saved, { status }), /employer's confirmation/, "nobody can set it by hand");
        }

        const failing = t.mock.method(applicationQueueService, "markCompleted", async () => null);
        const lost = await start("/simple?lost");
        failing.mock.restore();
        assert.equal((await read(lost)).checkpoint?.kind, "unconfirmed", "a result that was not saved is not reported as sent");
        assert.equal(await prisma.notification.count({ where: { applicationId: lost, type: "APPLICATION_SUBMITTED" } }), 0);
        forms.submissions.length = 0;
    });

    await t.test("a crash after pressing submit asks the candidate", async () => {
        const job = await createJob("/simple");
        const { id } = await prisma.application.create({ data: { userId, jobId: job.id, resumeId, status: "QUEUED" } });
        await checkpoints.saveProgress(id, { url: job.url, step: 1, answers: {}, submitAttempted: true });
        await applicationSubmitService.submitApplication(userId, id);
        assert.equal((await read(id)).checkpoint?.kind, "unconfirmed");
        assert.equal(forms.submissions.length, 0);
    });

    await t.test("an unexpected error keeps the progress and waits", async () => {
        const failing = t.mock.method(applyService, "applyWithAdapter", async () => { throw new Error("Browser crashed"); });
        const id = await start("/simple");
        failing.mock.restore();
        const paused = await read(id);
        assert.equal(paused.status, "WAITING_FOR_USER");
        assert.equal(paused.checkpoint?.kind, "error");
        assert.equal((await act(id, { retry: "yes" })).status, "APPLIED");
        assert.equal(forms.submissions.length, 1);
    });

    await t.test("a one-time code is entered on the page that asked for it", async () => {
        const id = await start("/code");
        assert.equal(((await pending(id)).questions as any)[0].type, "2fa");
        const code = forms.submissions.find(({ path }) => path === "/code-sent")!.fields.code![0]!;
        assert.equal((await act(id, { one_time_code: code })).status, "APPLIED");
        assert.equal(forms.submissions.filter(({ path }) => path === "/code-sent").length, 1);
    });

    await t.test("the candidate signs in once, and the session is kept encrypted", async () => {
        const id = await start("/members");
        assert.equal((await read(id)).checkpoint?.kind, "sign_in");
        await applyService.openLiveBrowser({ userId, applicationId: id, jobUrl: `${forms.url}/members`, url: `${forms.url}/members` });
        const page = (applyService as any).held.get(id).page;
        await page.fill("[name=pw]", "only-the-candidate-knows");
        await Promise.all([page.waitForEvent("load"), page.click("button")]);
        assert.equal((await act(id, { sign_in: "done" })).status, "APPLIED");

        const session = await prisma.browserSession.findFirstOrThrow({ where: { userId } });
        assert.doesNotMatch(session.state, /signed_in/);
        assert.equal((await read(await start("/members"))).status, "APPLIED", "the next application does not ask again");
    });

    await t.test("the form is filled in first, and only the approved answers are sent", async () => {
        process.env.REQUIRE_SUBMISSION_APPROVAL = "true";
        const api = t.mock.method(applyAdapterRegistry, "tryApiApply");
        const ask = async (id: string) => (await pending(id)).questions as any;
        try {
            const id = await start("/job");
            const inOrder = ["Asha", "asha@example.com", "Blue", "+91 98765 43210", "Pune"];
            const shown = async () => (await ask(id))[0].review.map((item: any) => item.value);
            assert.equal((await read(id)).checkpoint?.kind, "approval");
            assert.equal(forms.submissions.length, 0, "filled in, but not sent");
            assert.deepEqual(await shown(), inOrder);
            assert.equal(applyService.isHeld(id), true, "the filled-in page stays open");

            await act(id, { checkpoint: "RESOLVED" });
            assert.equal((await read(id)).checkpoint?.kind, "approval", "an unrelated answer is not an approval");
            assert.deepEqual(await shown(), inOrder, "all pages are shown again, in the same order");
            assert.equal(forms.submissions.length, 0);
            assert.equal((await act(id, { submission_approval: "true" })).status, "APPLIED");
            assert.equal(forms.submissions.length, 1);
            assert.deepEqual(forms.submissions[0]!.fields.badge, ["Blue"]);

            const later = await start("/simple?later");
            assert.equal((await ask(later))[0].type, "approval");
            await applyService.closeHeld();
            assert.equal((await act(later, { submission_approval: "true" })).status, "APPLIED", "a page that timed out is filled in again");
            assert.equal(forms.submissions.length, 2);

            const changed = await start("/simple?changed");
            await applyService.closeHeld();
            const { answers } = (await checkpoints.load(changed))!;
            const label = Object.keys(answers).find((key) => /first/i.test(key))!;
            await prisma.applicationCheckpoint.update({ where: { applicationId: changed }, data: { answers: { ...answers, [label]: "Usha" } } });
            await act(changed, { submission_approval: "true" });
            assert.equal((await read(changed)).checkpoint?.kind, "approval", "other answers need another approval");
            assert.equal(forms.submissions.length, 2);
            assert.equal((await act(changed, { submission_approval: "true" })).status, "APPLIED");
            assert.deepEqual(forms.submissions.at(-1)!.fields.first, ["Usha"]);

            const last = await start("/apply-last");
            assert.equal((await read(last)).checkpoint?.kind, "approval", "\"Apply now\" on the last page sends it");
            assert.equal(forms.submissions.length, 3);
            assert.equal((await act(last, { submission_approval: "true" })).status, "APPLIED");
            assert.equal(forms.submissions.length, 4);
            assert.equal(api.mock.callCount(), 0);
        } finally {
            process.env.REQUIRE_SUBMISSION_APPROVAL = "false";
            api.mock.restore();
        }
    });

    await t.test("an employer that needs an account asks for the sign-in before anything else", async () => {
        await prisma.browserSession.deleteMany({ where: { userId } });
        const provider = t.mock.method(autoApplyService, "detectAtsProvider", () => "workday");
        const adapter = t.mock.method(applyService, "applyWithAdapter");
        process.env.REQUIRE_SUBMISSION_APPROVAL = "true";
        try {
            const id = await start("/members");
            assert.equal((await read(id)).checkpoint?.kind, "sign_in");
            const dto = applicationService.formatApplicationDTO(await prisma.application.findUniqueOrThrow({ where: { id }, include: { job: { include: { company: true } }, humanActions: true } }));
            assert.equal(dto.questions[0]?.type, "sign_in", "the list can tell it from other questions");

            await act(id, { sign_in: "done" });
            assert.equal((await read(id)).checkpoint?.kind, "sign_in", "saying so is not enough");
            assert.equal(adapter.mock.callCount(), 0, "no form was opened yet");

            const url = `${forms.url}/members`;
            await applyService.openLiveBrowser({ userId, applicationId: id, jobUrl: url, url, signIn: true });
            const page = (applyService as any).held.get(id).page;
            await page.fill("[name=pw]", "only-the-candidate-knows");
            await Promise.all([page.waitForEvent("load"), page.click("button")]);
            await act(id, { sign_in: "done" });
            assert.equal(((await pending(id)).questions as any)[0].type, "approval", "approval comes after the sign-in and the form");
            assert.equal(forms.submissions.length, 0);

            assert.equal((await act(id, { submission_approval: "yes" })).status, "APPLIED");
        } finally {
            process.env.REQUIRE_SUBMISSION_APPROVAL = "false";
            provider.mock.restore();
            adapter.mock.restore();
        }
    });

    await t.test("a sign-in is kept even if the window is closed, and the application goes on by itself", async () => {
        await prisma.browserSession.deleteMany({ where: { userId } });
        const describe = async (id: string) => {
            let body: any;
            const response = { status: () => response, json: (value: unknown) => { body = value; } } as any;
            await applicationController.getOne({ params: { id }, query: {}, headers: {}, user: { id: userId } } as any, response);
            return body.data;
        };
        const id = await start("/gated");
        const url = `${forms.url}/gated`;
        const paused = await read(id);
        assert.equal(paused.status, "WAITING_FOR_USER");
        assert.equal(paused.checkpoint?.kind, "sign_in");
        assert.equal(paused.checkpoint?.url, `${forms.url}/portal-login`);
        assert.deepEqual((await describe(id)).checkpoint.signIn, { domain: "127.0.0.1", windowOpen: false, signedIn: false });

        const open = () => applyService.openLiveBrowser({ userId, applicationId: id, jobUrl: url, url: paused.checkpoint!.url, signIn: true });
        const held = () => (applyService as any).held.get(id);
        await open();
        await held().page.close();
        await open();
        assert.equal((await describe(id)).checkpoint.signIn.windowOpen, true, "a closed window can be opened again");
        await held().page.fill("[name=pw]", "only-the-candidate-knows");
        await held().page.click("button");
        const deadline = Date.now() + 15_000;
        while (!(await browserSessions.isSignedIn(userId, url)) && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 100));
        assert.equal((await read(id)).status, "WAITING_FOR_USER", "the candidate decides when it continues");
        await held().page.close();

        const shown = await describe(id);
        assert.deepEqual(shown.checkpoint.signIn, { domain: "127.0.0.1", windowOpen: false, signedIn: true });
        const { state } = await prisma.browserSession.findFirstOrThrow({ where: { userId } });
        assert.ok(!JSON.stringify(shown).includes(state) && !JSON.stringify(shown).includes("portal-session"), "the session is never sent out");

        const before = await prisma.applicationStatusTransition.count({ where: { applicationId: id } });
        const done = await act(id, { sign_in: "done" });
        assert.equal(done.status, "APPLIED", done.failureReason ?? "");
        const steps = await prisma.applicationStatusTransition.findMany({ where: { applicationId: id }, orderBy: { createdAt: "asc" }, skip: before });
        assert.deepEqual(steps.map((step) => step.newStatus), ["RESUMED", "SUBMITTING", "APPLIED"]);
        assert.deepEqual(forms.submissions.at(-1)!.fields.first, ["Asha"]);
    });

    await t.test("on a server the candidate signs in on a picture of the page, and nobody else can", async () => {
        await prisma.browserSession.deleteMany({ where: { userId } });
        const remote = t.mock.method(applyService, "isRemote", () => true);
        try {
            const id = await start("/gated");
            const url = `${forms.url}/gated`;
            await applyService.openLiveBrowser({ userId, applicationId: id, jobUrl: url, url: (await read(id)).checkpoint!.url, signIn: true });
            const { page } = (applyService as any).held.get(id);
            const click = async (selector: string) => {
                const box = await page.locator(selector).boundingBox();
                const { width, height } = page.viewportSize();
                return applyService.performRemote(userId, id, { type: "click", x: (box.x + box.width / 2) / width, y: (box.y + box.height / 2) / height });
            };

            const picture = await applyService.captureRemote(userId, id);
            assert.deepEqual([...picture!.subarray(0, 2)], [0xff, 0xd8], "a JPEG picture");
            assert.equal(await applyService.captureRemote("someone-else", id), null);
            assert.equal(await applyService.performRemote("someone-else", id, { type: "text", text: "x" }), undefined);
            await applyService.closeRemote("someone-else", id);
            assert.ok(applyService.isHeld(id), "another customer cannot close it");

            // A dropdown opens outside the picture, so its choices are sent.
            await page.evaluate(() => { document.body.insertAdjacentHTML("beforeend", "<select id=country><option value=a>A</option><option value=b>B</option></select>"); });
            const list = await click("#country");
            assert.equal(list?.kind === "select" && list.options.length, 2);
            await applyService.performRemote(userId, id, { type: "select", value: "b" });
            assert.equal(await page.inputValue("#country"), "b");

            assert.deepEqual(await click("[name=pw]"), { kind: "password" });
            await applyService.performRemote(userId, id, { type: "text", text: "only-the-candidate-knowx" });
            await applyService.performRemote(userId, id, { type: "key", key: "Backspace" });
            await applyService.performRemote(userId, id, { type: "text", text: "s" });
            await click("button");
            const deadline = Date.now() + 15_000;
            while (!(await browserSessions.isSignedIn(userId, url)) && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 100));
            const done = await act(id, { sign_in: "done" });
            assert.equal(done.status, "APPLIED", done.failureReason ?? "");
            assert.equal(await applyService.captureRemote(userId, id), null, "the page is closed afterwards");
        } finally {
            remote.mock.restore();
        }
    });

    await t.test("a saved session is loaded into a new browser, cookies and local storage", async () => {
        const opened = await (applyService as any).openPage(userId, `${forms.url}/gated`);
        try {
            await opened.page.goto(`${forms.url}/gated`);
            assert.equal(new URL(opened.page.url()).pathname, "/gated");
            assert.equal(await opened.page.evaluate("localStorage.getItem('portal')"), "portal-session-1");
        } finally {
            await opened.close();
        }
        assert.equal(await browserSessions.load("someone-else", `${forms.url}/gated`), null);
    });

    await t.test("an expired session is forgotten, and the candidate signs in again in the same window", async () => {
        forms.expireSessions();
        const url = `${forms.url}/gated-later`;
        assert.equal(await browserSessions.isSignedIn(userId, url), true);
        const id = await start("/gated-later");
        const paused = await read(id);
        assert.equal(paused.status, "WAITING_FOR_USER");
        assert.equal(paused.checkpoint?.kind, "sign_in");
        assert.equal(await prisma.browserSession.count({ where: { userId } }), 0);

        await applyService.openLiveBrowser({ userId, applicationId: id, jobUrl: url, url: paused.checkpoint!.url, signIn: true });
        const page = (applyService as any).held.get(id).page;
        await page.fill("[name=pw]", "only-the-candidate-knows");
        await Promise.all([page.waitForURL("**/portal-home"), page.click("button")]);
        const done = await act(id, { sign_in: "done" });
        assert.equal(done.status, "APPLIED", done.failureReason ?? "");
        assert.equal(await browserSessions.isSignedIn(userId, url), true);
    });

    await t.test("a run that started before a new sign-in does not remove it", async () => {
        const url = `${forms.url}/gated`;
        await browserSessions.invalidate(userId, url, new Date(Date.now() - 60_000));
        assert.equal(await browserSessions.isSignedIn(userId, url), true);
        await browserSessions.invalidate(userId, url, new Date());
        assert.equal(await browserSessions.isSignedIn(userId, url), false);
    });

    await t.test("knows which employers need an account", () => {
        for (const url of ["https://www.google.com/about/careers/applications/jobs/results/1", "https://www.amazon.jobs/en/jobs/1", "https://jobs.apple.com/en-in/details/1", "https://apply.careers.microsoft.com/careers/job/1"]) {
            assert.equal(needsAccount("default", url), true, url);
        }
        assert.equal(needsAccount("workday", "https://acme.wd5.myworkdayjobs.com/job/1"), true);
        assert.equal(needsAccount("greenhouse", "https://boards.greenhouse.io/acme/jobs/1"), false);
        assert.equal(needsAccount("default", "https://notamazon.jobs/1"), false);
    });

    await t.test("another candidate does not inherit the session", async () => {
        const acquired = await browserPool.acquire();
        const state = await acquired.context.storageState();
        await acquired.release();
        assert.deepEqual(state, { cookies: [], origins: [] });
    });

    await t.test("a closed job fails without asking anything", async () => {
        const id = await start("/closed");
        assert.equal((await read(id)).status, "FAILED");
        assert.equal(await pending(id), undefined);
    });

    await t.test("two attempts at once send one application", async () => {
        const job = await createJob("/simple?two");
        const { id } = await prisma.application.create({ data: { userId, jobId: job.id, resumeId, status: "QUEUED" } });
        await Promise.all([applicationSubmitService.submitApplication(userId, id), applicationSubmitService.submitApplication(userId, id)]);
        assert.equal(forms.submissions.length, 1);
    });

    await t.test("the agent applies to every selected job, even if one has to wait", async () => {
        const [waiting, direct] = [await createJob("/login?agent"), await createJob("/simple?agent")];
        const result = await autoFillNode.execute({
            userId, resume: { id: resumeId }, tailoringInstructions: [], errors: [], history: [],
            selectedJobs: [waiting, direct].map((job) => ({ id: job.id, title: job.title, company: "Example", url: job.url })),
        } as unknown as AgentStateType);
        assert.deepEqual(result.errors, []);
        assert.deepEqual(result.applications?.map(({ status }) => status), ["WAITING_FOR_USER", "APPLIED"]);
        assert.equal(result.plannerAction, "WAITING_FOR_USER");
    });

    assert.ok(await readFile(resumePath));
});
