import { it } from "node:test";
import assert from "node:assert/strict";
import type { Request, Response as ExpressResponse } from "express";
import { resetEnvCacheForTesting } from "../config/env.js";
import { generateAccessToken } from "../modules/auth/auth.tokens.js";
import jobController from "../modules/job/job.controller.js";
import { TheJobsApiSource } from "../modules/sources/thejobsapi.source.js";

const job = {
    id: 1, title: "Engineer", organization: "Example", url: "https://example.org/jobs/1",
    description_text: "Build things.", locations: [{ label: "Austin, TX" }],
    posted_at: "2026-01-01T12:00:00Z",
};

it("keeps demo requests keyless and follows short pages without duplicating jobs", async () => {
    const source = new TheJobsApiSource(null, async (url, init) => {
        const request = new URL(String(url));
        assert.equal(request.pathname, "/v1/demo/jobs");
        assert.equal(request.searchParams.get("city"), "Austin, TX");
        assert.equal(request.searchParams.get("title"), "Engineer");
        assert.equal(new Headers(init?.headers).has("authorization"), false);
        return request.searchParams.has("cursor")
            ? Response.json({ jobs: [job, job, {}, { ...job, id: 2, url: "file:///bad" }] })
            : Response.json({ jobs: [], next_cursor: "two" });
    });
    const jobs = await source.search({ keyword: "Engineer", location: "Austin, TX" });
    assert.equal(jobs.length, 1);
    assert.equal(jobs[0].externalId, "thejobsapi-1");
    assert.equal(jobs[0].publishedAt?.getTime(), Date.parse(job.posted_at));
    assert.equal(jobs[0].location, "Austin, TX");
});

it("never reads the US sample for India-only searches", async () => {
    const source = new TheJobsApiSource(null, async () => assert.fail("unexpected request"));
    assert.deepEqual(await source.search({ keyword: "Engineer", indiaOnly: true }), []);
});

it("limits account access to the configured signed-in user, even with development auth", async (t) => {
    const original = [process.env.THEJOBSAPI_USER_ID, process.env.THEJOBSAPI_KEY];
    t.after(() => {
        for (const [index, name] of ["THEJOBSAPI_USER_ID", "THEJOBSAPI_KEY"].entries()) {
            if (original[index] === undefined) delete process.env[name];
            else process.env[name] = original[index];
        }
        resetEnvCacheForTesting();
    });
    process.env.THEJOBSAPI_USER_ID = "owner";
    process.env.THEJOBSAPI_KEY = "example";
    resetEnvCacheForTesting();
    const fetcher = t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
        assert.equal(new URL(url).pathname, "/v1/jobs");
        assert.equal(new Headers(init.headers).get("authorization"), "Bearer example");
        assert.ok(!url.includes("example"));
        return Response.json({ jobs: [job] });
    });
    const discover = async (id?: string) => {
        const token = id && generateAccessToken({ userId: id, email: "user@example.org", role: "USER" });
        const req = {
            query: { keyword: "Engineer", source: "thejobsapi" },
            headers: { "x-user-id": "owner", authorization: token && `Bearer ${token}` },
        } as unknown as Request;
        let status = 0;
        const res = {
            status(code: number) { status = code; return this; },
            set() { return this; },
            json() {},
        } as unknown as ExpressResponse;
        await jobController.discover(req, res);
        return status;
    };
    assert.equal(await discover(), 403);
    assert.equal(await discover("other"), 403);
    assert.equal(fetcher.mock.callCount(), 0);
    assert.equal(await discover("owner"), 200);
    assert.equal(fetcher.mock.callCount(), 1);
});

it("keeps rate limits and other errors out of retries and hides upstream details", async () => {
    for (const status of [401, 402, 403, 429, 503]) {
        let calls = 0;
        const source = new TheJobsApiSource("example", async () => {
            calls++;
            return new Response("private", { status });
        });
        await assert.rejects(source.search({ keyword: "Engineer" }), {
            statusCode: status === 429 ? 429 : 502,
            message: /^(?!.*private)/,
        });
        assert.equal(calls, 1);
    }
});

it("bounds page requests even if a new cursor keeps arriving", async () => {
    let calls = 0;
    const source = new TheJobsApiSource(null, async () =>
        Response.json({ jobs: [], next_cursor: String(++calls) }));
    assert.deepEqual(await source.search({ keyword: "Engineer" }), []);
    assert.equal(calls, 3);
});

it("does not send missing account credentials or expose transport errors", async () => {
    const offline = async () => { throw new Error("private"); };
    const input = { keyword: "Engineer" };
    await assert.rejects(new TheJobsApiSource("").search(input), /not configured/);
    await assert.rejects(new TheJobsApiSource("example", offline).search(input),
        { statusCode: 502, message: "The Jobs API is unavailable." });
});
