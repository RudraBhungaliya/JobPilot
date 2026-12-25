import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { prisma } from "@jobpilot/database";
import type { ApplicationStatus } from "@jobpilot/database";
import jobGate, { JobNotEligibleError } from "../modules/matching/job-gate.service.js";
import jobCleanup from "../modules/matching/job-cleanup.service.js";
import emailService from "../modules/notification/email.service.js";
import applicationQueueService from "../modules/queue/application-queue.service.js";
import jobLiveness, { type Liveness } from "../modules/sources/job-liveness.service.js";
import { JobOpeningSync } from "../modules/sources/job-opening.sync.js";

const DAY = 86_400_000;
const daysAgo = (days: number) => new Date(Date.now() - days * DAY);

test("Only real, suitable jobs reach the queue", async (t) => {
    let userId = "";
    let companyId = "";
    let resumeId = "";
    let count = 0;
    /** What the employer's board says about a URL. Everything else is open. */
    const board = new Map<string, Liveness>();
    const emails: unknown[] = [];

    t.before(async () => {
        t.mock.method(jobLiveness, "check", async (url: string) => board.get(url) ?? (url.includes("careers.example.com") ? "unknown" : "open"));
        t.mock.method(emailService as any, "deliver", async (mail: unknown) => { emails.push(mail); return { success: true, id: "test" }; });
        const user = await prisma.user.create({
            data: {
                email: `gate-${Date.now()}@example.com`, password: "x",
                profile: { create: {
                    firstName: "Asha", lastName: "Rao", email: "asha@example.com", phone: "+910000000000", city: "Pune", country: "India",
                    currentTitle: "Software Engineer Intern", yearsOfExperience: 0.5, willingToRelocate: true,
                    educations: { create: { degree: "B.Tech", institution: "Example University" } },
                    experiences: { create: { company: "Acme", title: "Software Engineer Intern" } },
                    skills: { create: ["TypeScript", "Node.js", "React", "PostgreSQL"].map((name) => ({ name })) },
                } },
            },
        });
        userId = user.id;
        companyId = (await prisma.company.create({ data: { userId, name: "Example" } })).id;
        resumeId = (await prisma.resume.create({ data: { userId, title: "Resume", originalName: "r.pdf", fileUrl: "/r.pdf", status: "READY" } })).id;
    });
    t.after(async () => { await prisma.user.delete({ where: { id: userId } }); });
    t.beforeEach(async () => {
        board.clear();
        await prisma.application.deleteMany({ where: { userId } });
    });

    const create = async (job: { title?: string; url?: string; description?: string; tags?: string[] } = {}, status: ApplicationStatus = "SAVED", updatedAt?: Date) => {
        const url = job.url ?? `https://boards.greenhouse.io/example/jobs/${Date.now()}${++count}`;
        const { id: jobId } = await prisma.job.create({
            data: { userId, companyId, tags: job.tags ?? [], title: job.title ?? "Software Engineer", location: "Bengaluru, India", url, description: job.description ?? "Build services with TypeScript, Node.js, React and PostgreSQL." },
        });
        const { id } = await prisma.application.create({ data: { userId, jobId, resumeId, status, updatedAt } });
        return { id, url };
    };
    const enqueue = (applicationId: string) => applicationQueueService.enqueue({ applicationId, userId });
    const refused = (applicationId: string, code: string) =>
        assert.rejects(enqueue(applicationId), (error: unknown) => error instanceof JobNotEligibleError && error.code === code, code);
    const read = (id: string) => prisma.application.findUniqueOrThrow({ where: { id }, include: { queueRecord: true } });

    await t.test("an open job that fits is queued", async () => {
        const { id } = await create();
        assert.equal((await enqueue(id))?.status, "QUEUED");
        const application = await read(id);
        assert.equal(application.status, "QUEUED");
        assert.ok(application.matchScore! >= 70, `score ${application.matchScore}`);
    });

    await t.test("everything else is refused with the reason, and never enters the queue", async () => {
        const closed = await create();
        const silent = await create();
        board.set(closed.url, "closed").set(silent.url, "unknown");
        await refused(closed.id, "JOB_CLOSED");
        await refused(silent.id, "NOT_VERIFIED");
        await refused((await create({ url: "https://remoteok.com/jobs/1" })).id, "UNTRUSTED_SOURCE");
        await refused((await create({ url: "http://boards.greenhouse.io/example/jobs/1" })).id, "UNTRUSTED_SOURCE");
        await refused((await create({ title: "Account Executive" })).id, "NOT_SUITABLE");
        await refused((await create({ title: "Staff Software Engineer" })).id, "NOT_SUITABLE");
        await refused((await create({ description: "React, Kubernetes, Terraform, Kafka, Scala, Spark, Hadoop, Azure and Jenkins." })).id, "LOW_MATCH");
        assert.equal(await prisma.applicationQueue.count({ where: { userId } }), 0);
    });

    await t.test("a job that was applied to is never queued again, under either of its addresses", async () => {
        for (const status of ["SUBMITTED", "APPLIED", "REJECTED"] as const) {
            const sent = await create({}, status);
            await refused(sent.id, "ALREADY_APPLIED");
        }
        const key = `greenhouse:applied-${Date.now()}`;
        await prisma.jobBoard.create({ data: { key, source: "greenhouse", company: "Example" } });
        const url = `https://boards.greenhouse.io/example/jobs/7${Date.now()}`;
        await prisma.jobOpening.create({ data: { boardKey: key, source: "greenhouse", externalId: url, title: "Software Engineer", company: "Example", location: "Pune, India", allLocations: "Pune, India", url, applyUrl: `${url}?apply=1`, description: "TypeScript", lastSeenAt: new Date() } });
        await create({ url: `${url}?apply=1` }, "APPLIED");
        await refused((await create({ url })).id, "ALREADY_APPLIED");
        await prisma.jobBoard.delete({ where: { key } });
    });

    await t.test("a loop can ask for a higher score than the general minimum, but not a lower one", async () => {
        const { id } = await create();
        await assert.rejects(applicationQueueService.enqueue({ applicationId: id, userId, minimumScore: 101 }), /At least 101% is needed/);
        const weak = await create({ description: "React, Kubernetes, Terraform, Kafka, Scala, Spark, Hadoop, Azure and Jenkins." });
        await assert.rejects(applicationQueueService.enqueue({ applicationId: weak.id, userId, minimumScore: 1 }), /At least 70% is needed/);
    });

    await t.test("a starting server releases locks of stopped processes only", async () => {
        const ids: string[] = [];
        for (let i = 0; i < 4; i++) { const { id } = await create(); await enqueue(id); ids.push(id); }
        const stopped = spawnSync(process.execPath, ["-e", ""]).pid;
        const owners = [`worker-${stopped}-abc`, `worker-${process.ppid}-abc`, `direct-${stopped}`, "another-machine"];
        for (const [i, id] of ids.entries()) await prisma.applicationQueue.update({ where: { applicationId: id }, data: { status: "PROCESSING", lockedAt: new Date(), lockedBy: owners[i]! } });
        await applicationQueueService.releaseAbandonedLocks();
        const states = await Promise.all(ids.map(async (id) => (await read(id)).queueRecord?.status));
        assert.deepEqual(states, ["QUEUED", "PROCESSING", "QUEUED", "PROCESSING"]);
    });

    await t.test("two workers never get the same application", async () => {
        const { id } = await create();
        await enqueue(id);
        const claims = await Promise.all(Array.from({ length: 6 }, (_, i) => applicationQueueService.claim(id, `worker-${i}`)));
        assert.equal(claims.filter(Boolean).length, 1);
    });

    await t.test("the daily limit covers every way into the queue", async () => {
        const applications = [];
        for (let i = 0; i < 11; i++) applications.push(await create());
        for (const { id } of applications.slice(0, 10)) await enqueue(id);
        await refused(applications[10]!.id, "DAILY_LIMIT");
        assert.equal(await jobGate.queuedToday(userId), 10);

        // Trying one of today's again does not need a second place.
        await prisma.applicationQueue.update({ where: { applicationId: applications[0]!.id }, data: { status: "FAILED" } });
        assert.equal((await enqueue(applications[0]!.id))?.status, "QUEUED");

        // An old one does.
        await prisma.applicationQueue.update({ where: { applicationId: applications[0]!.id }, data: { status: "FAILED", createdAt: daysAgo(3) } });
        await enqueue(applications[0]!.id);
        assert.equal(await jobGate.queuedToday(userId), 10);
    });

    await t.test("clean-up archives what is closed, unsuitable or stalled, and says why", async () => {
        const good = await create();
        const closed = await create();
        const unsuitable = await create({ title: "Field Engineer, Healthcare" });
        const stalled = await create({}, "SUBMITTING", daysAgo(60));
        const recent = await create({}, "SUBMITTING");
        const waiting = await create({ title: "Release Compliance Intern" }, "WAITING_FOR_USER");
        const submitted = await create({}, "SUBMITTED");
        const attempted = await create({}, "FAILED");
        await prisma.applicationCheckpoint.create({ data: { applicationId: attempted.id, url: attempted.url, submitAttempted: true } });
        for (const { url } of [closed, submitted, attempted]) board.set(url, "closed");
        emails.length = 0;

        const summary = await jobCleanup.cleanUser(userId);
        const status = async (item: { id: string }) => (await read(item.id)).status;

        assert.deepEqual({ closed: summary.closed, unsuitable: summary.unsuitable, stalled: summary.stalled }, { closed: 1, unsuitable: 1, stalled: 1 });
        assert.equal(await status(good), "SAVED");
        for (const item of [closed, unsuitable, stalled]) assert.equal(await status(item), "ARCHIVED");
        assert.match((await read(closed.id)).failureReason!, /closed this job/);
        assert.equal(await status(recent), "SUBMITTING", "It may still be running");
        assert.equal(await status(waiting), "WAITING_FOR_USER", "The candidate chose this one");
        assert.equal(await status(submitted), "SUBMITTED", "Sent applications are never touched");
        assert.equal(await status(attempted), "FAILED", "It may have been sent");
        assert.equal(emails.length, 0);
    });

    await t.test("a loop's job without a real posting is removed, but one added by hand stays", async () => {
        const url = "https://careers.example.com/jobs/sde-intern-bengaluru";
        const invented = await create({ url, tags: ["Loop", "score:90"] });
        const added = await create({ url: `${url}-2` });
        await jobCleanup.cleanUser(userId);
        assert.match((await read(invented.id)).failureReason!, /could not be verified/);
        assert.equal((await read(added.id)).status, "SAVED");
    });

    await t.test("a queued job that closes leaves the queue, unless a worker holds it", async () => {
        const queued = await create();
        const held = await create();
        await enqueue(queued.id);
        await enqueue(held.id);
        await prisma.applicationQueue.update({ where: { applicationId: held.id }, data: { status: "PROCESSING", lockedAt: new Date() } });
        board.set(queued.url, "closed").set(held.url, "closed");

        await jobCleanup.cleanUser(userId);
        assert.equal((await read(queued.id)).queueRecord?.status, "CANCELLED");
        assert.equal((await read(held.id)).status, "QUEUED");
    });
});

test("Closed openings are removed from the catalogue", async (t) => {
    const slug = `prune-${Date.now()}`;
    const key = `greenhouse:${slug}`;
    const definition = { key, provider: "greenhouse" as const, slug, company: `Company ${slug}` };
    t.after(async () => { await prisma.jobBoard.deleteMany({ where: { key } }); });
    await prisma.jobBoard.create({ data: { key, source: "greenhouse", company: definition.company } });
    const add = async (id: number, lastSeenAt: Date, closedAt: Date | null = null) => {
        const url = `https://boards.greenhouse.io/${slug}/jobs/${id}`;
        await prisma.jobOpening.create({ data: {
            boardKey: key, source: "greenhouse", externalId: `${slug}-${id}`, title: "Engineer", company: definition.company, location: "Pune, India",
            url, description: "", allLocations: "Pune, India", lastSeenAt, closedAt,
        } });
    };
    await add(1, new Date());
    await add(2, daysAgo(2));
    await add(3, daysAgo(2));
    await add(4, daysAgo(2));
    await add(5, daysAgo(9));
    await add(6, daysAgo(40), daysAgo(31));
    await add(7, daysAgo(10), daysAgo(5));

    const answers: Record<string, Liveness> = { "2": "closed", "3": "open", "4": "unknown", "5": "unknown" };
    const asked: string[] = [];
    const sync = new JobOpeningSync([definition], { check: async (url) => { const id = url.split("/").pop()!; asked.push(id); return answers[id]!; } });
    const summary = await sync.prune();

    assert.deepEqual(asked.sort(), ["2", "3", "4", "5"], "Openings seen today are not checked again");
    assert.deepEqual(summary, { closed: 2, confirmed: 1, purged: 1 });
    const open = await prisma.jobOpening.findMany({ where: { boardKey: key, closedAt: null }, select: { externalId: true } });
    assert.deepEqual(open.map((row) => row.externalId.split("-").pop()).sort(), ["1", "3", "4"]);
    assert.equal(await prisma.jobOpening.count({ where: { boardKey: key } }), 6);
});
