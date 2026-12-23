import test from "node:test";
import assert from "node:assert/strict";
import { JobLivenessService, parseTrustedPosting } from "../modules/sources/job-liveness.service.js";

const answer = (status: number, body: unknown = {}) => {
    const requested: string[] = [];
    const service = new JobLivenessService((async (url: string) => {
        requested.push(url);
        return new Response(JSON.stringify(body), { status });
    }) as unknown as typeof fetch);
    return { service, requested };
};

test("Only the four supported boards are trusted", () => {
    const provider = (url: string, board?: string) => parseTrustedPosting(url, board)?.provider ?? null;
    assert.equal(provider("https://job-boards.greenhouse.io/gitlab/jobs/8775507002"), "greenhouse");
    assert.equal(provider("https://jobs.lever.co/cred/7a1b"), "lever");
    assert.equal(provider("https://jobs.ashbyhq.com/supabase/b75ba81e"), "ashby");
    assert.equal(provider("https://nvidia.wd5.myworkdayjobs.com/en-US/Site/job/Pune/Engineer_JR1"), "workday");
    assert.equal(provider("https://wd5.myworkdaysite.com/recruiting/guidewire/external/job/Bangalore/Intern_JR1"), "workday");

    assert.equal(provider("https://stripe.com/jobs/search?gh_jid=8070949"), null);
    assert.equal(provider("https://stripe.com/jobs/search?gh_jid=8070949", "greenhouse:stripe"), "greenhouse");
    for (const url of ["http://jobs.lever.co/cred/1", "https://jobs.lever.co.evil.com/cred/1", "https://127.0.0.1/jobs/1", "https://remoteok.com/jobs/1", "https://jobs.lever.co/", "not a url"]) {
        assert.equal(provider(url), null, url);
    }
});

test("A removed posting is closed, and a board that fails proves nothing", async () => {
    const url = "https://boards.greenhouse.io/acme/jobs/1";
    assert.equal(await answer(200, { id: 1 }).service.check(url), "open");
    assert.equal(await answer(404).service.check(url), "closed");
    assert.equal(await answer(410).service.check(url), "closed");
    for (const status of [403, 429, 500]) assert.equal(await answer(status).service.check(url), "unknown");
    const offline = new JobLivenessService((async () => { throw new Error("offline"); }) as unknown as typeof fetch);
    assert.equal(await offline.check(url), "unknown");
});

test("Workday says when a posting no longer takes applications", async () => {
    const url = "https://acme.wd1.myworkdayjobs.com/Careers/job/Pune/Engineer_JR1";
    assert.equal(await answer(200, { jobPostingInfo: { canApply: true, posted: true } }).service.check(url), "open");
    assert.equal(await answer(200, { jobPostingInfo: { canApply: false } }).service.check(url), "closed");
});

test("Ashby is asked once for all the postings of a board", async () => {
    const { service, requested } = answer(200, { jobs: [{ id: "AAA", isListed: true }, { id: "BBB", isListed: false }] });
    const states = await Promise.all(["aaa", "bbb", "ccc"].map((id) => service.check(`https://jobs.ashbyhq.com/acme/${id}`)));
    assert.deepEqual(states, ["open", "closed", "closed"]);
    assert.equal(requested.length, 1);
});

test("Nothing is requested for an address outside the supported boards", async () => {
    const { service, requested } = answer(200, { id: 1 });
    assert.equal(await service.check("http://169.254.169.254/latest/meta-data"), "unknown");
    assert.equal(requested.length, 0);
});
