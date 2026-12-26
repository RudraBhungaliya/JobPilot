import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import jwt from "jsonwebtoken";
import { prisma } from "@jobpilot/database";
import app from "../app.js";
import { isPublicUrl } from "../core/net/public-url.js";
import { generateAccessToken, generateCheckpointToken } from "../modules/auth/auth.tokens.js";
import emailService from "../modules/notification/email.service.js";
import { resolveRecipient } from "../modules/notification/email-recipient.js";
import { UPLOAD_DIR } from "../modules/resume/resume.service.js";

const PASSWORD = "Correct-Horse-9";
const stamp = Date.now();
const address = (name: string) => `${name}-${stamp}@example.com`;
let server: Server;
let base: string;
let devAuth: string | undefined;

before(async () => {
    devAuth = process.env.DEV_AUTH_ENABLED;
    process.env.DEV_AUTH_ENABLED = "false";
    server = app.listen(0);
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`;
});
after(async () => {
    process.env.DEV_AUTH_ENABLED = devAuth;
    server.closeAllConnections();
    server.close();
    await prisma.user.deleteMany({ where: { email: { endsWith: `-${stamp}@example.com` } } });
});

async function call(method: string, route: string, options: { body?: object; cookie?: string; headers?: Record<string, string> } = {}) {
    const response = await fetch(base + route, {
        method,
        headers: { "Content-Type": "application/json", ...(options.cookie ? { Cookie: options.cookie } : {}), ...options.headers },
        body: options.body ? JSON.stringify(options.body) : undefined,
    });
    const text = await response.text();
    let data: any = text;
    try { data = JSON.parse(text); } catch { /* No JSON. */ }
    return { status: response.status, data, text, cookie: response.headers.getSetCookie()[0]?.split(";")[0], setCookie: response.headers.getSetCookie()[0] ?? "" };
}

test("an account from sign-up to deletion", async (t) => {
    const links: string[] = [];
    t.mock.method(emailService, "sendUpdate", async (input: any) => { links.push(input.action.url); return { success: true, delivered: true }; });
    const token = () => links.at(-1)!.split("#token=")[1]!;
    const email = address("Owner");

    assert.equal((await call("POST", "/auth/register", { body: { email, password: "short" } })).status, 400);
    const registered = await call("POST", "/auth/register", { body: { email, password: PASSWORD } });
    assert.equal(registered.status, 201);
    assert.doesNotMatch(registered.text, /\$2[aby]\$/, "no password hash in the answer");
    assert.equal((await call("POST", "/auth/register", { body: { email: email.toLowerCase(), password: PASSWORD } })).status, 409);

    const early = await call("POST", "/auth/login", { body: { email, password: PASSWORD } });
    assert.deepEqual([early.status, early.data.error.code, early.cookie], [403, "EMAIL_NOT_VERIFIED", undefined]);
    const verifyToken = token();
    assert.equal((await call("POST", "/auth/reset-password", { body: { token: verifyToken, password: PASSWORD } })).status, 400, "a link only works for its purpose");
    assert.equal((await call("GET", "/auth/me", { headers: { Authorization: `Bearer ${verifyToken}` } })).status, 401);
    assert.equal((await call("POST", "/auth/verify-email", { body: { token: verifyToken } })).status, 200);

    assert.equal((await call("POST", "/auth/login", { body: { email, password: "Wrong-Horse-9" } })).status, 401);
    const login = await call("POST", "/auth/login", { body: { email, password: PASSWORD } });
    assert.equal(login.status, 200);
    assert.match(login.setCookie, /HttpOnly/);
    assert.match(login.setCookie, /SameSite=Lax/);
    assert.doesNotMatch(login.text, /\$2[aby]\$/);
    const first = login.cookie!;
    assert.equal((await call("GET", "/auth/me", { cookie: first })).data.user.email, email.toLowerCase());

    // A new password ends every other session, and its link works once.
    assert.equal((await call("POST", "/auth/forgot-password", { body: { email } })).status, 200);
    const resetToken = token();
    const reset = await call("POST", "/auth/reset-password", { body: { token: resetToken, password: `${PASSWORD}x` } });
    assert.equal(reset.status, 200);
    assert.equal((await call("GET", "/auth/me", { cookie: first })).status, 401);
    assert.equal((await call("POST", "/auth/reset-password", { body: { token: resetToken, password: PASSWORD } })).status, 400);
    const unknown = await call("POST", "/auth/forgot-password", { body: { email: address("nobody") } });
    assert.equal(unknown.status, 200, "does not tell whether an account exists");

    const cookie = reset.cookie!;
    const { data: { user } } = await call("GET", "/auth/me", { cookie });
    const file = path.join(UPLOAD_DIR, `${stamp}.txt`);
    await fs.writeFile(file, "resume");
    await prisma.resume.create({ data: { userId: user.id, title: "CV", originalName: "cv.txt", fileUrl: file } });
    const exported = await call("GET", "/auth/export", { cookie });
    assert.equal(exported.data.resumes.length, 1);
    assert.doesNotMatch(exported.text, /\$2[aby]\$|sessionVersion/);

    assert.equal((await call("POST", "/auth/delete-account", { cookie, body: { password: "Wrong-Horse-9" } })).status, 400);
    assert.equal((await call("POST", "/auth/delete-account", { cookie, body: { password: `${PASSWORD}x` } })).status, 200);
    assert.equal(await prisma.user.findUnique({ where: { id: user.id } }), null);
    await assert.rejects(fs.access(file), "the uploaded file is deleted too");
    assert.equal((await call("GET", "/auth/me", { cookie })).status, 401);
});

test("nobody gets in without a session", async () => {
    const user = await prisma.user.create({ data: { email: address("target"), password: "x" } });
    const secret = process.env.JWT_ACCESS_SECRET || process.env.JWT_SECRET!;
    const attempts: Record<string, string>[] = [
        {},
        { "x-user-id": user.id },
        { Authorization: `Bearer ${generateCheckpointToken("app", user.id)}` },
        { Authorization: `Bearer ${jwt.sign({ userId: user.id, email: user.email, role: "ADMIN" }, secret)}` },
        { Authorization: `Bearer ${jwt.sign({ userId: user.id, purpose: "access" }, "another-secret-that-is-long-enough-123")}` },
    ];
    for (const headers of attempts) {
        for (const route of ["/profile", "/applications", "/resumes", "/loops", "/notifications", "/queue/user", "/analytics/overview", "/audit", "/companies", "/jobs", "/events"]) {
            assert.equal((await call("GET", route, { headers })).status, 401, `${route} with ${JSON.stringify(headers)}`);
        }
        assert.equal((await call("POST", "/resumes/parse-text", { headers, body: { text: "Asha Rao" } })).status, 401);
    }
});

test("ten wrong passwords lock the sign-in for a while", async () => {
    const body = { email: address("guess"), password: "Wrong-Horse-9" };
    for (let attempt = 0; attempt < 10; attempt++) assert.equal((await call("POST", "/auth/login", { body })).status, 401);
    assert.equal((await call("POST", "/auth/login", { body })).status, 429);
});

test("one customer cannot reach the data of another", async () => {
    const [owner, other] = await Promise.all(["alice", "mallory"].map((name) => prisma.user.create({ data: { email: address(name), password: "x" } })));
    const userId = owner!.id;
    const company = await prisma.company.create({ data: { userId, name: "Secret Employer" } });
    const job = await prisma.job.create({ data: { userId, companyId: company.id, title: "Secret Role", location: "Pune", url: "https://example.com/secret" } });
    const resume = await prisma.resume.create({ data: { userId, title: "Secret CV", originalName: "cv.pdf", fileUrl: "/cv.pdf" } });
    const application = await prisma.application.create({ data: { userId, jobId: job.id, resumeId: resume.id, status: "WAITING_FOR_USER" } });
    await prisma.applicationQueue.create({ data: { userId, applicationId: application.id, status: "WAITING_FOR_USER" } });
    const loop = await prisma.jobSearchLoop.create({ data: { userId, name: "Secret Loop", targetJobTitles: ["Engineer"] } as any });
    const notification = await prisma.notification.create({ data: { userId, type: "SYSTEM", title: "Secret", message: "Secret" } as any });
    const audit = await prisma.auditLog.create({ data: { userId, action: "APPLICATION_CREATED", description: "Secret" } as any });
    await prisma.profile.create({ data: { userId, firstName: "Secret", lastName: "Person" } as any });

    const Authorization = `Bearer ${generateAccessToken({ userId: other!.id, email: other!.email, role: "USER" })}`;
    const app = `/applications/${application.id}`;
    const requests: Array<[string, string, object?]> = [
        ["GET", app], ["PATCH", app, { status: "WITHDRAWN" }], ["DELETE", app], ["POST", `${app}/resolve-checkpoint`, { answers: { a: "b" } }],
        ["POST", `${app}/resume`, { answers: { a: "b" } }], ["POST", `${app}/live-browser`], ["GET", `${app}/human-actions`],
        ["POST", "/queue/application", { applicationId: application.id }], ["POST", "/queue/resume", { applicationId: application.id }], ["POST", "/queue/dispatch-batch", { jobIds: [job.id] }],
        ["GET", `/jobs/${job.id}`], ["PATCH", `/jobs/${job.id}`, { notes: "x" }], ["DELETE", `/jobs/${job.id}`],
        ["GET", `/companies/${company.id}`], ["PATCH", `/companies/${company.id}`, { name: "x" }], ["DELETE", `/companies/${company.id}`],
        ["GET", `/resumes/${resume.id}`], ["DELETE", `/resumes/${resume.id}`],
        ["GET", `/loops/${loop.id}`], ["PATCH", `/loops/${loop.id}`, { name: "x" }], ["POST", `/loops/${loop.id}/run`], ["GET", `/loops/${loop.id}/matches`],
        ["GET", `/loops/${loop.id}/pipeline`], ["POST", `/loops/${loop.id}/sync`], ["DELETE", `/loops/${loop.id}`],
        ["GET", `/notifications/${notification.id}`], ["PATCH", `/notifications/${notification.id}/read`], ["DELETE", `/notifications/${notification.id}`],
        ["GET", `/audit/${audit.id}`], ["GET", `/audit/applications/${application.id}`], ["GET", "/audit"],
        ["GET", "/applications"], ["GET", "/jobs"], ["GET", "/companies"], ["GET", "/resumes"], ["GET", "/loops"], ["GET", "/notifications"], ["GET", "/profile"], ["GET", "/queue/user"],
        ["POST", "/loops/execute-due"],
        ["POST", "/jobs", { companyId: company.id, title: "x", location: "x", url: "https://example.com/x" }],
    ];
    const read = async () => JSON.stringify([
        await prisma.application.findUnique({ where: { id: application.id }, include: { queueItem: true } as any }).catch(() => prisma.application.findUnique({ where: { id: application.id } })),
        await prisma.job.findMany({ where: { companyId: company.id } }), await prisma.company.findUnique({ where: { id: company.id } }), await prisma.resume.findUnique({ where: { id: resume.id } }),
        await prisma.jobSearchLoop.findUnique({ where: { id: loop.id } }), await prisma.notification.findUnique({ where: { id: notification.id } }),
        await prisma.applicationQueue.findUnique({ where: { applicationId: application.id } }),
    ]);
    const beforeAll = await read();
    const problems: string[] = [];
    for (const [method, route, body] of requests) {
        const { status, text } = await call(method, route, { headers: { Authorization }, body });
        if (/Secret/.test(text)) problems.push(`${method} ${route} shows the data`);
        if (status >= 500) problems.push(`${method} ${route} answers ${status}: ${text.slice(0, 150)}`);
        if (await read() !== beforeAll) { problems.push(`${method} ${route} changed the data`); break; }
    }
    assert.deepEqual(problems, []);
});

test("links that lead inside the network are refused", async () => {
    for (const url of ["http://127.0.0.1/", "http://2130706433/", "http://[::1]/", "http://[::ffff:10.0.0.1]/", "http://10.1.2.3/", "http://100.64.0.1/", "http://169.254.169.254/", "http://localhost:8000/", "http://db.internal/", "file:///etc/passwd", "nonsense"]) {
        assert.equal(await isPublicUrl(url), false, url);
    }
    assert.equal(await isPublicUrl("https://8.8.8.8/"), true);
});

test("updates go to the confirmed address, not to one from a resume", () => {
    const profile = { email: "stranger@example.com" };
    assert.equal(resolveRecipient({ email: "asha@example.com", emailVerifiedAt: new Date(), profile }), "asha@example.com");
    assert.equal(resolveRecipient({ email: "candidate@jobpilot.io", profile }), "stranger@example.com");
});
