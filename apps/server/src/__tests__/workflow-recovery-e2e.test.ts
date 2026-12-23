import test from "node:test";
import { openGate } from "./fixtures/open-gate.js";
import assert from "node:assert/strict";
import { prisma } from "@jobpilot/database";
import applicationQueueService from "../modules/queue/application-queue.service.js";
import queueService from "../modules/queue/queue.service.js";
import checkpointService from "../core/checkpoint/checkpoint.service.js";
import agentService from "../modules/agent/agent.service.js";
import { agentGraph } from "../modules/agent/graph/graph.js";
import { persistAndDeduplicateAgentJobs } from "../modules/agent/tools/job-persistence.helper.js";
import applicationService from "../modules/application/application.service.js";
import humanActionService from "../modules/human-action/human-action.service.js";
import formTool from "../modules/agent/tools/form.tool.js";
import {
  generateCheckpointToken,
  verifyAccessToken,
  verifyCheckpointToken,
} from "../modules/auth/auth.tokens.js";
import { optionalAuthMiddleware } from "../modules/auth/auth.middleware.js";

test("End-to-End Workflow Recovery, Discovery Persistence & HITL Continuity Suite", async (t) => {
    openGate(t);
  const ts = Date.now();
  const userId = `usr_recovery_${ts}`;
  const email = `recovery_${ts}@example.com`;
  let companyId = "";
  let jobId = "";
  let resumeId = "";
  let appId = "";
  const createdThreadIds: string[] = [];
  const createdQueueJobIds: string[] = [];

  t.before(async () => {
    await prisma.user.create({
      data: {
        id: userId,
        email,
        password: "hashedpassword123",
        profile: {
          create: {
            firstName: "Aarav",
            lastName: "Mehta",
            email,
            phone: "+91 9876543210",
            city: "Bengaluru",
            country: "India",
            currentTitle: "Backend Engineer",
            currentCompany: "CloudScale",
            yearsOfExperience: 4,
            educations: {
              create: {
                institution: "NIT Surathkal",
                degree: "B.Tech",
              },
            },
            experiences: {
              create: {
                company: "CloudScale",
                title: "Backend Engineer",
                currentlyWorking: true,
              },
            },
          },
        },
      },
    });

    const company = await prisma.company.create({
      data: {
        userId,
        name: `StripeTest-${ts}`,
        domain: "stripe.com",
      },
    });
    companyId = company.id;

    const job = await prisma.job.create({
      data: {
        userId,
        companyId,
        title: "Staff Backend Engineer",
        location: "Bengaluru, India",
        url: `https://boards.greenhouse.io/stripe/jobs/${ts}`,
      },
    });
    jobId = job.id;

    const resume = await prisma.resume.create({
      data: {
        userId,
        title: "Aarav Resume",
        originalName: "aarav.pdf",
        fileUrl: "https://example.com/aarav.pdf",
        extractedText: "Backend Engineer experienced in TypeScript, Node.js, PostgreSQL.",
        status: "READY",
      },
    });
    resumeId = resume.id;

    const app = await prisma.application.create({
      data: {
        userId,
        jobId,
        resumeId,
        status: "QUEUED",
      },
    });
    appId = app.id;
  });

  t.after(async () => {
    for (const qId of createdQueueJobIds) {
      await prisma.queueJob.deleteMany({ where: { id: qId } }).catch(() => {});
    }
    for (const threadId of createdThreadIds) {
      await prisma.agentRun.deleteMany({ where: { threadId } }).catch(() => {});
    }
    await prisma.notification.deleteMany({ where: { userId } }).catch(() => {});
    await prisma.auditLog.deleteMany({ where: { userId } }).catch(() => {});
    await prisma.humanAction.deleteMany({ where: { userId } }).catch(() => {});
    await prisma.applicationQueue.deleteMany({ where: { userId } }).catch(() => {});
    await prisma.applicationStatusTransition.deleteMany({ where: { application: { userId } } }).catch(() => {});
    await prisma.application.deleteMany({ where: { userId } }).catch(() => {});
    await prisma.job.deleteMany({ where: { userId } }).catch(() => {});
    await prisma.company.deleteMany({ where: { userId } }).catch(() => {});
    await prisma.resume.deleteMany({ where: { userId } }).catch(() => {});
    await prisma.profile.deleteMany({ where: { userId } }).catch(() => {});
    await prisma.user.deleteMany({ where: { id: userId } }).catch(() => {});
  });

  await t.test("1. ApplicationQueue claims due RETRYING items and QueueService reclaims stale RUNNING jobs", async () => {
    const qRec = await applicationQueueService.enqueue({
      applicationId: appId,
      userId,
      priority: 9999,
      maxAttempts: 3,
    });
    assert.ok(qRec);

    await prisma.applicationQueue.update({
      where: { id: qRec.id },
      data: {
        status: "RETRYING",
        attempts: 1,
        availableAt: new Date(Date.now() - 5000),
      },
    });

    const claimed = await applicationQueueService.claimNext("worker-recovery-test");
    assert.ok(claimed, "claimNext must claim due RETRYING queue item");
    assert.equal(claimed.id, qRec.id);
    assert.equal(claimed.status, "PROCESSING");

    // Stale QueueJob recovery
    const staleJob = await prisma.queueJob.create({
      data: {
        type: "AGENT_RUN",
        status: "RUNNING",
        userId,
        query: "Recovery Query",
        attempts: 1,
        maxAttempts: 3,
        startedAt: new Date(Date.now() - 10 * 60 * 1000),
      },
    });
    createdQueueJobIds.push(staleJob.id);

    const reclaimedCount = await queueService.reclaimStaleRunningJobs(60 * 1000);
    assert.ok(reclaimedCount >= 1);

    const refreshed = await queueService.getJob(staleJob.id);
    assert.equal(refreshed?.status, "QUEUED", "Stale RUNNING QueueJob must be recovered back to QUEUED");
  });

  await t.test("2. AgentService restores LangGraph checkpoint state and updates RESUMED status", async () => {
    const threadId = `thread_recovery_${ts}`;
    createdThreadIds.push(threadId);

    await prisma.agentRun.create({
      data: {
        userId,
        threadId,
        query: "Staff Backend Engineer",
        status: "WAITING_FOR_USER",
      },
    });

    await prisma.application.update({
      where: { id: appId },
      data: { status: "RESUMED" },
    });

    await checkpointService.save({
      threadId,
      namespace: "autoFill",
      node: "autoFill",
      state: {
        jobs: [{ id: jobId, title: "Staff Backend Engineer", company: `StripeTest-${ts}`, url: `https://boards.greenhouse.io/stripe/jobs/${ts}`, source: "web_scraper" }],
        selectedJobs: [{ id: jobId, title: "Staff Backend Engineer", company: `StripeTest-${ts}`, url: `https://boards.greenhouse.io/stripe/jobs/${ts}`, source: "web_scraper" }],
        application: { id: appId, status: "WAITING_FOR_USER" },
        evaluated: true,
        ranked: true,
        scrapingCompleted: true,
        autofillCompleted: true,
        tailoringInstructions: ["Highlight distributed systems"],
        plannerAction: "WAITING_FOR_USER",
        history: ["Paused on CAPTCHA"],
      },
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    const origInvoke = (agentGraph as any).invoke;
    let capturedInitialState: any = null;
    (agentGraph as any).invoke = async (initialState: any) => {
      capturedInitialState = initialState;
      return {
        ...initialState,
        plannerAction: "END",
        application: { id: appId, status: "SUBMITTED" },
        history: [...(initialState.history || []), "Resumed and completed"],
        errors: [],
      };
    };

    try {
      const result = await agentService.run(
        { userId, query: "Staff Backend Engineer", resumeId },
        threadId,
      );
      assert.equal(result.status, "COMPLETED");
      assert.ok(capturedInitialState, "agentGraph.invoke must receive restored state");
      assert.equal(capturedInitialState.jobs.length, 1);
      assert.equal(capturedInitialState.selectedJobs.length, 1);
      assert.equal(capturedInitialState.application?.status, "RESUMED", "Restored application status must refresh from DB");
      assert.equal(capturedInitialState.plannerAction, "AUTO_FILL");
      assert.equal(capturedInitialState.autofillCompleted, false);
    } finally {
      (agentGraph as any).invoke = origInvoke;
    }
  });

  await t.test("3. persistAndDeduplicateAgentJobs saves real DB jobs so applicationService.findOrCreate succeeds", async () => {
    const newUrl = `https://jobs.lever.co/example/${ts}`;
    const persisted = await persistAndDeduplicateAgentJobs(userId, [
      {
        id: "ephemeral-hash-id",
        title: "Platform Engineer",
        company: `LeverCo-${ts}`,
        url: newUrl,
        location: "Remote",
        source: "lever",
      },
    ]);

    assert.equal(persisted.length, 1);
    assert.notEqual(persisted[0]!.id, "ephemeral-hash-id");

    const { application, created } = await applicationService.findOrCreate(userId, {
      jobId: persisted[0]!.id,
      resumeId,
    });
    assert.equal(created, true);
    assert.equal(application.jobId, persisted[0]!.id);
  });

  await t.test("4. HITL resolveAction syncs workAuthorization/sponsorship to Profile and FormTool reuses custom answers", async () => {
    await prisma.application.update({
      where: { id: appId },
      data: { status: "WAITING_FOR_USER" },
    });

    const action = await humanActionService.createAction({
      userId,
      applicationId: appId,
      questions: [
        { selector: "#work_auth", label: "Work Authorization", type: "text", required: true },
        { selector: "#sponsorship", label: "Visa Sponsorship Required", type: "boolean", required: true },
        { selector: "#why_stripe", label: "Why do you want to join Stripe?", type: "textarea", required: true },
      ],
    });
    assert.ok(action);

    await humanActionService.resolveAction(userId, action.id, {
      "Work Authorization": "Authorized to work in India",
      "Visa Sponsorship Required": "No",
      "#why_stripe": "Excited to build resilient high-throughput financial infrastructure.",
    });

    const refreshedProfile = await prisma.profile.findUnique({ where: { userId } });
    assert.equal(refreshedProfile?.workAuthorization, "Authorized to work in India");
    assert.equal(refreshedProfile?.sponsorshipRequired, false);

    // Verify FormTool fills custom question "#why_stripe" from resolved HumanAction.answers on resume
    const filledValues: Record<string, string> = {};
    const mockPage: any = {
      locator: (sel: string) => ({
        first: () => ({
          fill: async (val: string) => { filledValues[sel] = val; },
          inputValue: async () => filledValues[sel] || "",
          textContent: async () => filledValues[sel] || "",
        }),
      }),
    };

    const fillResults = await formTool.fillFields(
      mockPage,
      [
        {
          selector: "#why_stripe",
          name: "why_stripe",
          type: "textarea",
          label: "Why do you want to join Stripe?",
          required: true,
        },
      ],
      userId,
      resumeId,
      appId,
    );

    assert.equal(fillResults.length, 1);
    assert.equal(fillResults[0]?.filled, true);
    assert.equal(
      fillResults[0]?.value,
      "Excited to build resilient high-throughput financial infrastructure.",
    );
  });

  await t.test("5. Scoped checkpoint tokens cannot act as full access tokens and optionalAuth respects production", async () => {
    const chkToken = generateCheckpointToken(appId, userId);
    const verifiedChk = verifyCheckpointToken(chkToken);
    assert.equal(verifiedChk.applicationId, appId);

    assert.throws(
      () => verifyAccessToken(chkToken),
      /Scoped checkpoint token cannot be used as an access token/,
    );

    const origEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = "production";
    try {
      const req: any = { headers: {}, query: { token: chkToken } };
      let nextErr: any;
      await optionalAuthMiddleware(req, {} as any, (err?: any) => { nextErr = err; });
      assert.equal(nextErr, undefined);
      assert.equal(req.user, undefined, "optionalAuthMiddleware must not attach req.user for non-access tokens in production");
    } finally {
      process.env.NODE_ENV = origEnv;
    }
  });
});
