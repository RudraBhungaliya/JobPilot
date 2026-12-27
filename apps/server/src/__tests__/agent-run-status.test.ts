import test from "node:test";
import { openGate } from "./fixtures/open-gate.js";
import assert from "node:assert/strict";
import { prisma } from "@jobpilot/database";
import type { ApplicationStatus } from "@jobpilot/database";
import agentService from "../modules/agent/agent.service.js";
import { agentGraph } from "../modules/agent/graph/graph.js";
import applicationRepository from "../modules/application/application.repository.js";
import ApplicationStateMachine from "../modules/application/application-state-machine.js";
import tailoringService from "../modules/ai/tailoring.service.js";
import atsRateLimiter from "../modules/queue/ats-rate-limiter.js";
import autoApplyService, { isSubmissionApproved } from "../modules/application/auto-apply.service.js";
import applyService from "../modules/browser/apply.service.js";
import humanActionService from "../modules/human-action/human-action.service.js";
import emailService from "../modules/notification/email.service.js";
import applicationQueueService from "../modules/queue/application-queue.service.js";

test("Agent runs follow their applications, and nothing is sent without approval", async (t) => {
    openGate(t);
    let userId = "";
    let companyId = "";
    let resumeId = "";
    let count = 0;

    t.before(async () => {
        t.mock.method(emailService as any, "deliver", async () => ({ success: true, id: "test" }));
        const user = await prisma.user.create({
            data: {
                email: `agent-run-${Date.now()}@example.com`, password: "x",
                profile: { create: {
                    firstName: "Asha", lastName: "Rao", email: "asha@example.com", phone: "+10000000000",
                    educations: { create: { degree: "B.Tech", institution: "Example University" } },
                    experiences: { create: { company: "Acme", title: "Engineer" } },
                } },
            },
        });
        userId = user.id;
        companyId = (await prisma.company.create({ data: { userId, name: "Example" } })).id;
        resumeId = (await prisma.resume.create({ data: { userId, title: "Resume", originalName: "r.pdf", fileUrl: "/r.pdf", status: "READY" } })).id;
    });
    t.after(async () => { await prisma.user.delete({ where: { id: userId } }); });

    const createApplication = async (status: ApplicationStatus = "WAITING_FOR_USER") => {
        const job = await prisma.job.create({ data: { userId, companyId, title: `Engineer ${++count}`, location: "Pune", url: `https://example.com/jobs/${count}` } });
        return prisma.application.create({ data: { userId, jobId: job.id, resumeId, status } });
    };

    /** Runs the agent with a graph that stops for the candidate, as the worker does. */
    const startRun = async (applicationIds: string[], beforeStop?: () => Promise<void>) => {
        const invoke = t.mock.method(agentGraph as any, "invoke", async (state: object) => {
            await beforeStop?.();
            const applications = applicationIds.map((id) => ({ id, status: "WAITING_FOR_USER" }));
            return { ...state, application: applications[0], applications, plannerAction: "WAITING_FOR_USER", history: [], errors: [] };
        });
        const result = await agentService.run({ userId, query: "engineer", resumeId });
        invoke.mock.restore();
        const queueJob = await prisma.queueJob.create({ data: { userId, query: "engineer", runId: result.threadId, status: "WAITING_FOR_USER" } });
        return {
            result,
            status: async () => (await prisma.agentRun.findUniqueOrThrow({ where: { threadId: result.threadId } })).status,
            run: () => prisma.agentRun.findUniqueOrThrow({ where: { threadId: result.threadId } }),
            queue: async () => (await prisma.queueJob.findUniqueOrThrow({ where: { id: queueJob.id } })).status,
        };
    };
    const move = (applicationId: string, newStatus: ApplicationStatus, metadata?: Record<string, unknown>) =>
        ApplicationStateMachine.transition({ applicationId, newStatus, reason: `Test: ${newStatus}`, metadata });

    await t.test("a resolved checkpoint resumes the run, and the submission completes it", async () => {
        const application = await createApplication();
        const run = await startRun([application.id]);
        assert.equal(await run.status(), "WAITING_FOR_USER");

        const action = await humanActionService.createAction({ userId, applicationId: application.id, questions: [{ selector: "#city", label: "City", type: "text", required: true }] });
        await humanActionService.resolveAction(userId, action!.id, { "#city": "Pune" });
        assert.equal(await run.status(), "RUNNING");

        await move(application.id, "SUBMITTING");
        await move(application.id, "SUBMITTED", { confirmationCode: "ABC-1", proof: { source: "EMPLOYER", text: "Thank you for applying!" } });
        assert.equal(await run.status(), "COMPLETED");
        assert.equal(await run.queue(), "COMPLETED");
        await move(application.id, "APPLIED");
        assert.equal(await run.status(), "COMPLETED");
    });

    await t.test("a failed application fails the run and keeps the reason", async () => {
        const application = await createApplication();
        const run = await startRun([application.id]);
        await move(application.id, "FAILED");
        assert.equal(await run.status(), "FAILED");
        assert.equal(await run.queue(), "FAILED");
        assert.deepEqual((await run.run()).errors, ["Test: FAILED"]);
    });

    await t.test("the run waits until every one of its applications is finished", async () => {
        const [first, second, unrelated] = [await createApplication(), await createApplication(), await createApplication()];
        const run = await startRun([first.id, second.id]);
        const other = await startRun([unrelated.id]);

        await move(first.id, "FAILED");
        assert.equal(await run.status(), "WAITING_FOR_USER");
        await move(second.id, "SUBMITTING");
        assert.equal(await run.status(), "RUNNING");
        await move(second.id, "WAITING_FOR_USER");
        assert.equal(await run.status(), "WAITING_FOR_USER");
        await move(second.id, "SUBMITTING");
        await move(second.id, "APPLIED", { confirmationCode: "ABC-2", proof: { source: "EMPLOYER", text: "Thank you for applying!" } });
        assert.equal(await run.status(), "COMPLETED");
        assert.equal(await other.status(), "WAITING_FOR_USER");
    });

    await t.test("an application that finished before the run stopped does not leave it waiting", async () => {
        const application = await createApplication("SUBMITTING");
        const run = await startRun([application.id], async () => { await move(application.id, "SUBMITTED", { confirmationCode: "ABC-3", proof: { source: "EMPLOYER", text: "Thank you for applying!" } }); });
        assert.equal(run.result.status, "COMPLETED");
        assert.equal(await run.status(), "COMPLETED");
    });

    await t.test("withdrawing or deleting the application also ends the run", async () => {
        const [withdrawn, deleted] = [await createApplication(), await createApplication()];
        const [first, second] = [await startRun([withdrawn.id]), await startRun([deleted.id])];
        await applicationRepository.update(withdrawn.id, { status: "WITHDRAWN" });
        await applicationRepository.delete(deleted.id);
        assert.equal(await first.status(), "COMPLETED");
        assert.equal(await second.status(), "COMPLETED");
    });

    await t.test("only an explicit yes counts as approval", () => {
        const approval = (answers: unknown, resolvedAt: Date | null = new Date()) => [{ resolvedAt, answers, questions: [{ selector: "submission_approval", type: "approval", fingerprint: "seen" }] }];
        assert.equal(isSubmissionApproved(approval({ submission_approval: "true" }), "seen"), true);
        assert.equal(isSubmissionApproved(approval({ submission_approval: "true" }, null), "seen"), false);
        for (const answers of [null, {}, { city: "Pune" }, { submission_approval: "no" }, { submission_approval: "" }]) assert.equal(isSubmissionApproved(approval(answers), "seen"), false);
        assert.equal(isSubmissionApproved([{ resolvedAt: new Date(), answers: { submission_approval: "true" }, questions: [{ selector: "#city", type: "text" }] }], "seen"), false);
        assert.equal(isSubmissionApproved(approval({ submission_approval: "true" }), "changed"), false, "it covers only the answers that were shown");
    });

    await t.test("with approval on, a filled-in form waits until the candidate approves", async () => {
        const previous = process.env.REQUIRE_SUBMISSION_APPROVAL;
        process.env.REQUIRE_SUBMISSION_APPROVAL = "true";
        const apply = t.mock.method(applyService, "applyWithAdapter", async (context: any) => {
            assert.equal(context.isApproved?.({}), false);
            return { success: false, status: "WAITING_FOR_USER", stop: "approval", verificationType: "SUBMISSION_APPROVAL", failureReason: "Check your answers." };
        });
        const tailor = t.mock.method(tailoringService, "tailorForJob", async () => ({ confidence: "HIGH" }) as never);
        const slot = t.mock.method(atsRateLimiter, "waitForSlot", async () => {});
        try {
            const application = await createApplication("SAVED");
            await applicationQueueService.enqueue({ applicationId: application.id, userId });
            const attempt = async () => {
                const queueJob = await applicationQueueService.claim(application.id, "test");
                assert.ok(queueJob);
                assert.equal(await autoApplyService.execute(queueJob), false);
                assert.equal((await prisma.applicationCheckpoint.findUniqueOrThrow({ where: { applicationId: application.id } })).kind, "approval");
                assert.equal((await prisma.application.findUniqueOrThrow({ where: { id: application.id } })).status, "WAITING_FOR_USER");
            };
            await attempt();
            // Resolved without an answer, for example by an outdated page.
            const [pending] = await humanActionService.getPendingActions(userId, application.id);
            await humanActionService.resolveAction(userId, pending!.id, {});
            await attempt();
            assert.equal(apply.mock.callCount(), 2);
        } finally {
            tailor.mock.restore();
            slot.mock.restore();
            process.env.REQUIRE_SUBMISSION_APPROVAL = previous;
            apply.mock.restore();
        }
    });
});
