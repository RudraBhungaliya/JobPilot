import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import type { Request } from "express";
import { prisma } from "@jobpilot/database";
import app from "../app.js";
import providerFactory from "../core/llm/provider.factory.js";
import { publicMessage } from "../core/errors/public-message.js";
import { visitorAddress } from "../middleware/rate-limit.middleware.js";
import { generateAccessToken } from "../modules/auth/auth.tokens.js";
import resumeTailorService from "../modules/ai/resume-tailor.service.js";
import { AutoApplyService } from "../modules/application/auto-apply.service.js";
import applicationQueueService from "../modules/queue/application-queue.service.js";
import jobGate from "../modules/matching/job-gate.service.js";
import queueService from "../modules/queue/queue.service.js";
import loopService from "../modules/loop/loop.service.js";
import liveAtsService from "../modules/sources/live-ats.service.js";
import jobMatchingService from "../modules/matching/job-matching.service.js";

let counter = 0;
async function candidate(t: { after: (fn: () => Promise<unknown>) => void }) {
    const user = await prisma.user.create({ data: { email: `hardening-${Date.now()}-${++counter}@example.com`, password: "x" } });
    t.after(() => prisma.user.delete({ where: { id: user.id } }));
    return user;
}

async function application(userId: string, status: "FAILED" | "ARCHIVED" | "INTERVIEW") {
    const company = await prisma.company.create({ data: { userId, name: `Example ${++counter}` } });
    const job = await prisma.job.create({ data: { userId, companyId: company.id, title: "Engineer", description: "Build APIs", location: "Pune", url: `https://boards.greenhouse.io/example/jobs/${++counter}` } });
    const resume = await prisma.resume.create({ data: { userId, title: "R", originalName: "r.pdf", fileUrl: "/r.pdf", extractedText: "Built APIs in Go." } });
    return prisma.application.create({ data: { userId, jobId: job.id, resumeId: resume.id, status, failureReason: "An old problem" } });
}

const uploadResume = (userId: string) => prisma.resume.create({ data: { userId, title: "R", originalName: "r.pdf", fileUrl: fileURLToPath(import.meta.url), extractedText: "Built APIs in Go." } });

test("An application that is queued again starts over", async (t) => {
    const user = await candidate(t);
    // Whether the job fits is tested elsewhere.
    t.mock.method(jobGate, "assertQueueable", async () => undefined as any);
    for (const status of ["FAILED", "ARCHIVED"] as const) {
        const { id } = await application(user.id, status);
        await prisma.applicationQueue.create({ data: { userId: user.id, applicationId: id, status: status === "FAILED" ? "FAILED" : "CANCELLED", attempts: 3, maxAttempts: 3, lastError: "An old problem", completedAt: new Date() } });
        const queued = await applicationQueueService.enqueue({ applicationId: id, userId: user.id });
        assert.equal(queued?.status, "QUEUED");
        assert.equal(queued?.attempts, 0, "It has all its attempts again");
        assert.equal(queued?.lastError, null);
        const saved = await prisma.application.findUniqueOrThrow({ where: { id } });
        assert.equal(saved.status, "QUEUED", "Otherwise a worker would cancel it");
        assert.equal(saved.failureReason, null);
    }
});

test("Queueing the same application twice at once gives one entry to both", async (t) => {
    const user = await candidate(t);
    t.mock.method(jobGate, "assertQueueable", async () => undefined as any);
    const { id } = await application(user.id, "FAILED");
    const entries = await Promise.all([1, 2, 3].map(() => applicationQueueService.enqueue({ applicationId: id, userId: user.id })));
    assert.equal(new Set(entries.map((entry) => entry?.id)).size, 1);
    assert.ok(entries[0]?.id);
});

test("The queue entry of an application that is already with the employer is finished", async (t) => {
    const user = await candidate(t);
    const { id } = await application(user.id, "INTERVIEW");
    const entry = await prisma.applicationQueue.create({ data: { userId: user.id, applicationId: id, status: "PROCESSING", lockedBy: "worker", lockedAt: new Date() } });
    assert.equal(await new AutoApplyService().execute({ id: entry.id, applicationId: id, userId: user.id }), true);
    const after = await prisma.applicationQueue.findUniqueOrThrow({ where: { id: entry.id } });
    assert.equal(after.status, "COMPLETED");
    assert.equal(after.lockedBy, null);
    assert.equal((await prisma.application.findUniqueOrThrow({ where: { id } })).status, "INTERVIEW", "Its status does not go backwards");
});

test("An application without a real resume file gets the uploaded one", async (t) => {
    const user = await candidate(t);
    const { id, resumeId } = await application(user.id, "FAILED");
    const uploaded = await uploadResume(user.id);
    await prisma.application.update({ where: { id }, data: { status: "QUEUED" } });
    const entry = await prisma.applicationQueue.create({ data: { userId: user.id, applicationId: id, status: "PROCESSING" } });
    // Stops it before a page is opened.
    t.mock.method(jobGate, "findOpening", async () => { throw new Error("stopped by the test"); });
    await new AutoApplyService().execute({ id: entry.id, applicationId: id, userId: user.id });
    const after = await prisma.application.findUniqueOrThrow({ where: { id } });
    assert.notEqual(after.resumeId, resumeId);
    assert.equal(after.resumeId, uploaded.id);
});

test("An agent run that this process is working on is not stale", async (t) => {
    const user = await candidate(t);
    const job = await prisma.queueJob.create({ data: { userId: user.id, query: "x", status: "RUNNING", startedAt: new Date(Date.now() - 3_600_000), attempts: 1, maxAttempts: 3 } });
    await queueService.reclaimStaleRunningJobs(undefined, [job.id]);
    assert.equal((await prisma.queueJob.findUniqueOrThrow({ where: { id: job.id } })).status, "RUNNING");
    await queueService.reclaimStaleRunningJobs();
    assert.notEqual((await prisma.queueJob.findUniqueOrThrow({ where: { id: job.id } })).status, "RUNNING");
});

test("A search loop runs once at a time and stays paused", async (t) => {
    const user = await candidate(t);
    await uploadResume(user.id);
    const loop = await loopService.createLoop(user.id, { name: "L", targetJobTitles: ["Engineer"] } as any);
    t.mock.method(jobMatchingService, "getRealCandidateContext", async () => ({ firstName: "A", skills: [], experiences: [], educations: [] }) as any);
    let searches = 0;
    const search = t.mock.method(liveAtsService, "searchAll", async () => {
        searches++;
        // The candidate pauses it while it is searching.
        await loopService.updateLoop(user.id, loop.id, { status: "PAUSED" } as any);
        return [{ externalId: "1", title: "Engineer", company: "Example", url: "https://boards.greenhouse.io/example/jobs/77", location: "Pune", source: "greenhouse", description: "" }] as any;
    });
    await Promise.all([loopService.runLoop(user.id, loop.id, { syncPipeline: false }), loopService.runLoop(user.id, loop.id, { syncPipeline: false })]);
    assert.equal(searches, 1);
    assert.equal((await prisma.jobSearchLoop.findUniqueOrThrow({ where: { id: loop.id } })).status, "PAUSED");
    const company = await prisma.company.findFirst({ where: { userId: user.id } });
    assert.equal(company?.domain ?? null, null, "The web address of an employer is never guessed");

    search.mock.mockImplementation(async () => { throw new Error("offline"); });
    await loopService.runLoop(user.id, loop.id, { syncPipeline: false }).catch(() => undefined);
    assert.equal((await prisma.jobSearchLoop.findUniqueOrThrow({ where: { id: loop.id } })).status, "PAUSED", "A failure does not schedule it again");
});

test("Nothing is called tailored unless a language model has written it", async (t) => {
    const provider = { isConfigured: () => true, generate: async (): Promise<string> => { throw new Error("quota"); } };
    t.mock.method(providerFactory, "getProvider", () => provider as any);
    const input = { resumeText: "Built APIs in Go.", jobDescription: "Go engineer" };
    await assert.rejects(resumeTailorService.tailor(input), /could not be tailored/);
    provider.generate = async () => "Go engineer who built APIs.";
    assert.equal((await resumeTailorService.tailor(input)).tailoredResume, "Go engineer who built APIs.");
    provider.isConfigured = () => false;
    await assert.rejects(resumeTailorService.tailor(input), /not set up/);
});

test("Cover letters are written once, from the resume, and never with a gap", async (t) => {
    const user = await candidate(t);
    const { id } = await application(user.id, "FAILED");
    const full = await prisma.application.findUniqueOrThrow({ where: { id }, include: { job: true, resume: true, user: { include: { profile: true } } } });
    let written = 0;
    let letter = `Dear [Hiring Manager], ${"I built APIs in Go. ".repeat(20)}`;
    t.mock.method(providerFactory, "getProvider", () => ({ isConfigured: () => true, generate: async () => { written++; return letter; } }) as any);
    const write = () => (new AutoApplyService() as any).writeCoverLetter(full, "Example") as Promise<string | null>;
    assert.equal(await write(), null, "A letter with a placeholder is thrown away");
    letter = `Dear Example team, ${"I built APIs in Go. ".repeat(20)}`;
    const first = await write();
    assert.ok(first?.startsWith("Dear Example team"));
    letter = `Something else entirely. ${"I built APIs in Go. ".repeat(20)}`;
    assert.equal(await write(), first, "The letter that was approved is the one that is sent");
    assert.equal(written, 2);
});

test("Errors in the log keep their message, and secrets do not appear", () => {
    const file = new URL("../core/logger/logger.ts", import.meta.url).href;
    const { stdout, stderr } = spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", `
        const { default: logger } = await import(${JSON.stringify(file)});
        logger.error({ err: new Error("first cause") }, "a");
        logger.error("b", { error: new Error("second cause"), token: "secret-value" });
    `], { encoding: "utf8", env: { ...process.env, LOG_LEVEL: "error" } });
    assert.match(stdout, /first cause/, stderr);
    assert.match(stdout, /second cause/);
    assert.doesNotMatch(stdout, /secret-value/);
});

test("The server reads its .env file before anything needs a setting", (t) => {
    const folder = mkdtempSync(path.join(tmpdir(), "jobpilot-env-"));
    t.after(() => rmSync(folder, { recursive: true, force: true }));
    writeFileSync(path.join(folder, ".env"), "JWT_SECRET=from-the-file-from-the-file-from-the-file\n");
    const server = readFileSync(new URL("../server.ts", import.meta.url), "utf8");
    assert.equal(server.match(/^import .*$/m)?.[0], 'import "./config/load-env-files.js";');
    const at = (file: string) => JSON.stringify(new URL(file, import.meta.url).href);
    const { JWT_SECRET: _, ...env } = process.env;
    const { status, stderr } = spawnSync(process.execPath, ["--import", import.meta.resolve("tsx"), "--input-type=module", "-e", `await import(${at("../config/load-env-files.ts")}); await import(${at("../core/logger/logger.ts")});`], { cwd: folder, encoding: "utf8", env });
    assert.equal(status, 0, stderr);
});

test("Customers do not read the inside of the server", () => {
    const database = Object.assign(new Error("Invalid `prisma.user.findMany()` invocation"), { name: "PrismaClientKnownRequestError" });
    assert.equal(publicMessage(database, "Not saved."), "Not saved.");
    assert.equal(publicMessage(new TypeError("x is undefined"), "Not saved."), "Not saved.");
    assert.equal(publicMessage(new Error("This loop was not found."), "Not saved."), "This loop was not found.");
});

test("The visitor's address is believed only from the web app", (t) => {
    const before = process.env.WEB_PROXY_SECRET;
    t.after(() => { if (before === undefined) delete process.env.WEB_PROXY_SECRET; else process.env.WEB_PROXY_SECRET = before; });
    const request = (headers: Record<string, string>) => ({ ip: "10.0.0.1", get: (name: string) => headers[name.toLowerCase()] }) as unknown as Request;
    const claimed = { "x-jobpilot-client-ip": "203.0.113.7" };
    delete process.env.WEB_PROXY_SECRET;
    assert.equal(visitorAddress(request({ ...claimed, "x-jobpilot-proxy-secret": "" })), "10.0.0.1");
    process.env.WEB_PROXY_SECRET = "shared";
    assert.equal(visitorAddress(request(claimed)), "10.0.0.1");
    assert.equal(visitorAddress(request({ ...claimed, "x-jobpilot-proxy-secret": "wrong!" })), "10.0.0.1");
    assert.equal(visitorAddress(request({ ...claimed, "x-jobpilot-proxy-secret": "shared" })), "203.0.113.7");
    assert.equal(visitorAddress(request({ "x-jobpilot-client-ip": "nonsense", "x-jobpilot-proxy-secret": "shared" })), "10.0.0.1");
});

test("The API refuses wrong loops, lists only own companies, and answers in JSON", async (t) => {
    const user = await candidate(t);
    const other = await candidate(t);
    await uploadResume(user.id);
    await prisma.company.create({ data: { userId: other.id, name: "Somebody else's" } });
    await prisma.company.create({ data: { userId: user.id, name: "Mine" } });
    const server = app.listen(0);
    t.after(async () => { server.closeAllConnections(); server.close(); });
    const headers = { "content-type": "application/json", authorization: `Bearer ${generateAccessToken({ userId: user.id, email: user.email, role: user.role } as any)}` };
    const call = async (path: string, init: RequestInit = {}) => {
        const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`, { headers, ...init });
        return { status: response.status, body: await response.json() as any };
    };

    const missing = await call("/api/v1/nothing-here");
    assert.equal(missing.status, 404);
    assert.equal(missing.body.success, false);

    for (const body of [{}, { name: "L" }, { name: "L", targetJobTitles: "Engineer" }, { name: "L", targetJobTitles: Array(11).fill("Engineer") }]) {
        const refused = await call("/api/v1/loops", { method: "POST", body: JSON.stringify(body) });
        assert.equal(refused.status, 400, JSON.stringify(refused.body));
        assert.ok(refused.body.message);
    }
    const created = await call("/api/v1/loops", { method: "POST", body: JSON.stringify({ name: " L ", targetJobTitles: ["Engineer"], resumeId: null, status: "ERROR" }) });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    assert.equal(created.body.data.name, "L");
    assert.equal(created.body.data.status, "ACTIVE");
    assert.equal((await call(`/api/v1/loops/${created.body.data.id}`, { method: "PATCH", body: JSON.stringify({ status: "COMPLETED" }) })).status, 400);
    assert.equal((await call(`/api/v1/loops/${created.body.data.id}`, { method: "PATCH", body: JSON.stringify({ status: "PAUSED" }) })).body.data.status, "PAUSED");

    const companies = await call("/api/v1/companies");
    const list = companies.body.data ?? companies.body;
    assert.deepEqual(list.map((company: any) => company.name), ["Mine"]);
});
