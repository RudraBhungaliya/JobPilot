import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { prisma } from "@jobpilot/database";
import evaluationService from "../modules/agent/evaluation/evaluation.service.js";
import { unknownTitleStack } from "../modules/agent/evaluation/matching.service.js";
import type { CandidateContext } from "../modules/agent/candidate/candidate.types.js";
import ApplicationStateMachine from "../modules/application/application-state-machine.js";
import autoApplyService from "../modules/application/auto-apply.service.js";
import { retractSubmission } from "../modules/application/submission-retraction.js";
import humanActionService from "../modules/human-action/human-action.service.js";
import jobGate from "../modules/matching/job-gate.service.js";

const userId = `usr_retract_${randomUUID()}`;
const url = `https://job-boards.greenhouse.io/acme/jobs/${Date.now()}`;
const reason = "The page only thanked for the interest.";
let id = "";
let queueId = "";

before(async () => {
    await prisma.user.create({ data: { id: userId, email: `${userId}@example.com`, password: "x" } });
    const company = await prisma.company.create({ data: { userId, name: "Acme" } });
    const job = await prisma.job.create({ data: { userId, companyId: company.id, title: "Software Engineer", location: "Bangalore, India", url, description: "TypeScript" } });
    const resume = await prisma.resume.create({ data: { userId, title: "Resume", originalName: "r.pdf", fileUrl: "/r.pdf" } });
    id = (await prisma.application.create({ data: { userId, jobId: job.id, resumeId: resume.id, status: "APPLIED", appliedAt: new Date(), confirmationCode: "X-1" } })).id;
    await prisma.submissionProof.create({ data: { applicationId: id, source: "EMPLOYER", text: "Thank you for your interest in joining", url } });
    queueId = (await prisma.applicationQueue.create({ data: { applicationId: id, userId, status: "COMPLETED", completedAt: new Date() } })).id;
    await prisma.notification.create({ data: { userId, applicationId: id, type: "APPLICATION_SUBMITTED", title: "Submitted", message: "Submitted" } });
});
after(async () => { await prisma.user.deleteMany({ where: { id: userId } }); });

test("an unproven submission is taken back completely, and its history is kept", async () => {
    await retractSubmission(id, reason);
    const application = await prisma.application.findUniqueOrThrow({ where: { id }, include: { submissionProof: true, checkpoint: true, queueRecord: true } });
    assert.equal(application.status, "VERIFICATION_PENDING");
    assert.equal(application.appliedAt, null);
    assert.equal(application.confirmationCode, null);
    assert.equal(application.submissionProof, null);
    assert.equal(application.checkpoint?.submitAttempted, true);
    assert.equal(application.queueRecord?.status, "WAITING_FOR_USER");

    const transition = await prisma.applicationStatusTransition.findFirstOrThrow({ where: { applicationId: id } });
    assert.deepEqual([transition.previousStatus, transition.newStatus, transition.reason], ["APPLIED", "VERIFICATION_PENDING", reason]);
    assert.equal((transition.metadata as any).retractedProof.text, "Thank you for your interest in joining");
    assert.equal(await prisma.auditLog.count({ where: { applicationId: id, action: "SYSTEM" } }), 1);
    assert.equal(await prisma.notification.count({ where: { applicationId: id, type: "APPLICATION_SUBMITTED" } }), 0);
    assert.equal(await prisma.emailDelivery.count({ where: { applicationId: id } }), 0);
    await assert.rejects(retractSubmission(id, reason), /no submission to take back/);
});

test("the old proof cannot make it sent again, and the job cannot be queued from another record", async () => {
    await assert.rejects(ApplicationStateMachine.transition({ applicationId: id, newStatus: "APPLIED" }), /False-success prevention/);
    const result = await jobGate.evaluate(userId, { title: "Software Engineer", company: "Acme", location: "Bangalore, India", url });
    assert.equal(result.eligible, false);
    assert.equal(!result.eligible && result.code, "ALREADY_APPLIED");
});

test("nothing is sent until the candidate says what happened, and their word is recorded as theirs", async () => {
    const [question] = await humanActionService.getPendingActions(userId, id);
    assert.equal((question!.questions as any)[0].type, "outcome");
    await humanActionService.resolveAction(userId, question!.id, { submission_outcome: "submitted" });
    await autoApplyService.execute({ id: queueId, applicationId: id, userId } as never);
    const application = await prisma.application.findUniqueOrThrow({ where: { id }, include: { submissionProof: true } });
    assert.equal(application.status, "APPLIED");
    assert.equal(application.submissionProof?.source, "CANDIDATE");
});

test("jobs for beginners come before jobs built on an unknown technology", () => {
    const skills = ["TypeScript", "Node.js", "React", "PostgreSQL"];
    assert.deepEqual(unknownTitleStack("Fullstack Developer (.Net+Angular)", skills), [".NET", "Angular"]);
    assert.deepEqual(unknownTitleStack("Software Engineer, iOS", skills), ["iOS"]);
    assert.deepEqual(unknownTitleStack("Software Engineer (React/.NET)", skills), [], "one known technology is enough");
    assert.deepEqual(unknownTitleStack("Fullstack Engineer (.Net)", [...skills, "C#"]), []);
    assert.deepEqual(unknownTitleStack("Software Engineer", skills), []);

    const candidate = { currentTitle: "SDE Intern", yearsOfExperience: 0.1, skills: skills.map((name) => ({ name })), educations: [], city: "Ahmedabad", country: "India" } as unknown as CandidateContext;
    const score = (title: string) => evaluationService.evaluateCandidateForJob(candidate, { title, company: "Acme", location: "Bangalore, India", description: "TypeScript, Node.js, React and PostgreSQL" }, { targetJobTitles: ["Full Stack Engineer"] });
    const [junior, open, dotnet, senior] = ["Junior Software Engineer", "Software Engineer", "Software Engineer (.NET)", "Senior Software Engineer"].map(score);
    assert.ok(junior!.matchScore > open!.matchScore && open!.matchScore > dotnet!.matchScore, `${junior!.matchScore} > ${open!.matchScore} > ${dotnet!.matchScore}`);
    assert.equal(senior!.unsuitable?.reason, "seniority");
    assert.ok(senior!.matchScore <= 45);
});
