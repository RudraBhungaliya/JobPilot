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
import applicationService from "../modules/application/application.service.js";
import autoApplyService from "../modules/application/auto-apply.service.js";
import checkpoints from "../modules/application/application-checkpoint.service.js";
import tailoringService from "../modules/ai/tailoring.service.js";
import applyService from "../modules/browser/apply.service.js";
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

            const url = `${forms.url}/members`;
            await applyService.openLiveBrowser({ userId, applicationId: id, jobUrl: url, url, signIn: true });
            const page = (applyService as any).held.get(id).page;
            await page.fill("[name=pw]", "only-the-candidate-knows");
            await Promise.all([page.waitForEvent("load"), page.click("button")]);
            await act(id, { sign_in: "done" });
            assert.equal(((await pending(id)).questions as any)[0].type, "approval", "approval comes after the sign-in");
            assert.equal(adapter.mock.callCount(), 0, "no form was opened yet");

            assert.equal((await act(id, { submission_approval: "yes" })).status, "APPLIED");
        } finally {
            process.env.REQUIRE_SUBMISSION_APPROVAL = "false";
            provider.mock.restore();
            adapter.mock.restore();
        }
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
