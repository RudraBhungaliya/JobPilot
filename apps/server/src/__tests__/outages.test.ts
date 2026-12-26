import test from "node:test";
import assert from "node:assert/strict";
import { prisma } from "@jobpilot/database";
import geminiProvider from "../core/llm/gemini.provider.js";
import { createDatabaseGuard } from "../middleware/database.middleware.js";
import humanActionService from "../modules/human-action/human-action.service.js";
import candidateMapper from "../modules/agent/candidate/candidate.mapper.js";
import { isAboutAnotherPerson } from "../modules/browser/form/answer-policy.js";

test("a missing database is reported as such", async () => {
    let running = false;
    const guard = createDatabaseGuard(async () => running);
    let status = 0;
    let body: any;
    const response: any = { status(code: number) { status = code; return this; }, json(value: unknown) { body = value; } };
    await guard({} as any, response, () => assert.fail("must not continue"));
    assert.equal(status, 503);
    assert.equal(body.error.code, "DATABASE_UNAVAILABLE");
    assert.match(body.message, /database is not running/);
    running = true;
    let continued = false;
    await guard({} as any, response, () => { continued = true; });
    assert.ok(continued, "continues as soon as the database is back");
});

test("the second model answers when the first one fails, and no request waits forever", async (t) => {
    const key = process.env.GEMINI_API_KEY;
    process.env.GEMINI_API_KEY = "test-key";
    t.after(() => { if (key === undefined) delete process.env.GEMINI_API_KEY; else process.env.GEMINI_API_KEY = key; });
    const urls: string[] = [];
    const fetchMock = t.mock.method(globalThis, "fetch", async (url: any) => {
        urls.push(String(url));
        return urls.length === 1 ? new Response("", { status: 503 }) : Response.json({ candidates: [{ content: { parts: [{ text: "ok" }] } }] });
    });
    assert.equal(await geminiProvider.generate("hi"), "ok");
    assert.equal(new Set(urls).size, 2);
    assert.ok(urls.every((url) => !url.includes("test-key")), "the key is not part of the address");

    fetchMock.mock.mockImplementation((_url: any, init: any) => new Promise((_, reject) => init.signal.addEventListener("abort", () => reject(new Error("aborted")))));
    // The timer of an abort signal alone does not keep the process running.
    const alive = setInterval(() => {}, 50);
    await assert.rejects(geminiProvider.generate("hi", { timeoutMs: 200 }), /too long/);
    clearInterval(alive);
});

test("legal questions are not answered with unrelated profile values", () => {
    const profile: any = { country: "India", currentCompany: "Example Labs", workAuthorization: "Indian citizen", sponsorshipRequired: false, nonCompeteAgreement: null, educations: [{ fieldOfStudy: "Computer Science" }] };
    const answer = (label: string) => candidateMapper.resolve("question", label, profile).value;
    assert.equal(answer("Are you legally authorized to work in the country where the job is located?"), "");
    assert.equal(answer("Will you require sponsorship in the country where this role is based?"), "");
    assert.equal(answer("Are you currently subject to any non-compete agreement?"), "");
    assert.notEqual(answer("How did you first learn about Acme as an employer?"), "Example Labs");
    assert.equal(answer("Current employer"), "Example Labs");
    assert.equal(isAboutAnotherPerson({ label: "Preferred Name", name: "", selector: "", type: "text", required: true } as any), false);
    assert.equal(isAboutAnotherPerson({ label: "Referred by", name: "", selector: "", type: "text", required: false } as any), true);
});

test("a removed application is not reopened by a late pause", async (t) => {
    const id = `removed-${Date.now()}`;
    t.after(() => prisma.user.deleteMany({ where: { id } }));
    await prisma.user.create({ data: { id, email: `${id}@example.com`, password: "x" } });
    const company = await prisma.company.create({ data: { name: id, userId: id } });
    const resume = await prisma.resume.create({ data: { userId: id, title: "CV", originalName: "cv.pdf", fileUrl: "/cv.pdf" } });
    const job = await prisma.job.create({ data: { userId: id, companyId: company.id, title: "Engineer", location: "Pune", url: `https://example.com/${id}` } });
    const application = await prisma.application.create({ data: { userId: id, jobId: job.id, resumeId: resume.id, status: "ARCHIVED" } });
    assert.equal(await humanActionService.createAction({ userId: id, applicationId: application.id, questions: [] } as any), null);
    assert.equal((await prisma.application.findUnique({ where: { id: application.id } }))?.status, "ARCHIVED");
});
