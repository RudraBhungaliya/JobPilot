import test from "node:test";
import assert from "node:assert/strict";
import { prisma } from "@jobpilot/database";
import { cleanPlace, collectBoard, htmlToText } from "../modules/sources/job-board.clients.js";
import type { JobBoardDefinition } from "../modules/sources/job-boards.constants.js";
import { JOB_BOARDS } from "../modules/sources/job-boards.constants.js";
import repository from "../modules/sources/job-opening.repository.js";
import { JobOpeningSync } from "../modules/sources/job-opening.sync.js";
import { classifyLocation } from "../modules/sources/opening-location.js";
import { matchesQuery, parseQuery } from "../modules/sources/opening-query.js";

const slug = `test-${Date.now()}`;
const company = `Company ${slug}`;
const board: JobBoardDefinition = { key: `greenhouse:${slug}`, provider: "greenhouse", slug, company };

const job = (id: number, title: string, location: string, content: string) => ({
    id, title, absolute_url: `https://boards.greenhouse.io/${slug}/jobs/${id}`, location: { name: location },
    content: content.replace(/</g, "&lt;").replace(/>/g, "&gt;"), first_published: "2026-12-01T00:00:00Z",
});
const respond = (body: unknown, status = 200) => (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;

const jobs = [
    job(1, "Software Engineer Intern", "Bangalore, India", "<p>Work with Python</p>"),
    job(2, "Senior Backend Engineer", "Remote - India", "<p>Build APIs in Go and Kafka</p>"),
    job(3, "Recruiter", "Pune, India", "<p>Hire each software engineer, internally and internationally</p>"),
    job(4, "Software Engineer", "Berlin, Germany", "<p>React</p>"),
];

test("Location rules", () => {
    assert.deepEqual(classifyLocation("Bengaluru-VTP, India"), { isRemote: false, isIndia: true, indiaCompatible: true });
    assert.equal(classifyLocation("Indianapolis, Indiana").isIndia, false);
    assert.equal(classifyLocation("Remote - US").indiaCompatible, false);
    assert.equal(classifyLocation("Remote, Worldwide").indiaCompatible, true);
    assert.equal(classifyLocation("Remote").indiaCompatible, true);
});

test("Addresses are tidied", () => {
    assert.equal(cleanPlace("pune, , India"), "Pune, India");
    assert.equal(cleanPlace("(do not use) Mumbai Nirlon Know. Pk B7"), "Mumbai Nirlon Know. Pk B7");
    assert.equal(cleanPlace("Hyderabad, //TS, India"), "Hyderabad, TS, India");
    assert.equal(cleanPlace("Bengaluru, KA, India"), "Bengaluru, KA, India");
    assert.equal(cleanPlace(null), "");
});

test("Query rules", () => {
    const intern = parseQuery("SDE Intern");
    assert.equal(matchesQuery(intern, "Software Engineer - Intern", ""), true);
    assert.equal(matchesQuery(intern, "Software Engineer", "internal tools"), false);
    assert.equal(matchesQuery(parseQuery("python"), "Data Analyst", "Strong Python skills"), true);
    assert.equal(matchesQuery(parseQuery("C++"), "Engineer", "Modern C++ and Rust"), true);
    assert.deepEqual(parseQuery("  jobs in the "), []);
});

test("HTML is turned into readable text", () => {
    assert.equal(htmlToText("<script>x()</script><p>A &amp; B</p><ul><li>One</li></ul>"), "A & B\n\n• One");
});

test("Job boards are uniquely identified", () => {
    assert.equal(new Set(JOB_BOARDS.map((item) => item.key)).size, JOB_BOARDS.length);
});

test("Google careers page is read", async () => {
    const row: unknown[] = ["42", "Software Engineer", "https://www.google.com/apply", [null, "<ul><li>Ship</li></ul>"], [null, "<p>Python</p>"], "", null, "Google", "en-US",
        [["Bengaluru, Karnataka, India"]], [null, "<p>About</p>"], [2], [1797228440, 0]];
    const html = `<script>AF_initDataCallback({key: 'ds:1', hash: '2', data:${JSON.stringify([[row], null, 1, 20])}, sideChannel: {}});</script>`;
    const google = JOB_BOARDS.find((item) => item.provider === "google")!;
    const result = await collectBoard(google, { fetcher: (async () => new Response(html)) as unknown as typeof fetch });
    assert.equal(result.complete, true);
    assert.equal(result.openings[0]?.isIndia, true);
    assert.match(result.openings[0]!.description, /About[\s\S]*Ship[\s\S]*Python/);
    await assert.rejects(() => collectBoard(google, { fetcher: (async () => new Response("<html>")) as unknown as typeof fetch }), /no longer contains/);
});

test("A Lever posting without plain text keeps its description", async () => {
    const definition: JobBoardDefinition = { key: "lever:x", provider: "lever", slug: "x", company: "X" };
    const posting = { id: "1", text: "Engineer", hostedUrl: "https://jobs.lever.co/x/1", categories: { location: "Pune, India" }, descriptionPlain: "", description: "<p>Build services in Node.js</p>", lists: [], additionalPlain: "", additional: "<p>Hybrid</p>" };
    const result = await collectBoard(definition, { fetcher: (async () => new Response(JSON.stringify([posting]))) as unknown as typeof fetch });
    assert.match(result.openings[0]!.description, /Build services in Node\.js[\s\S]*Hybrid/);
    assert.ok(result.openings[0]!.skills.includes("Node.js"));
});

test("Details are requested only for new jobs", async () => {
    const definition: JobBoardDefinition = { key: "smartrecruiters:x", provider: "smartrecruiters", slug: "x", company: "X" };
    const requested: string[] = [];
    const fetcher = (async (url: string) => {
        requested.push(url);
        return new Response(JSON.stringify(url.includes("?")
            ? { totalFound: 2, content: [{ id: "1" }, { id: "2" }] }
            : { name: "Analyst", postingUrl: "https://jobs.smartrecruiters.com/x/2", location: { fullLocation: "Pune, India", country: "in" }, jobAd: { sections: { a: { title: "Role", text: "<p>Text</p>" } } } }));
    }) as unknown as typeof fetch;
    const result = await collectBoard(definition, { fetcher, knownIds: new Set(["x-1"]) });
    assert.deepEqual(result.unchangedIds, ["x-1"]);
    assert.deepEqual(result.openings.map((opening) => opening.externalId), ["x-2"]);
    assert.equal(requested.length, 2);
});

test("Stored openings", async (t) => {
    const sync = new JobOpeningSync([board]);
    const search = async (input: Parameters<typeof repository.search>[0]) =>
        (await repository.search({ ...input, keyword: `${input.keyword ?? ""} ${slug}`, limit: 500 })).map((opening) => opening.externalId.split("-").pop()).sort();

    t.after(async () => {
        await prisma.jobOpening.deleteMany({ where: { boardKey: board.key } });
        await prisma.jobBoard.deleteMany({ where: { key: board.key } });
    });

    await t.test("are searchable by role, skill and place", async () => {
        await sync.syncDue({ fetcher: respond({ jobs }) });
        assert.deepEqual(await search({}), ["1", "2", "3", "4"]);
        assert.deepEqual(await search({ keyword: "SDE intern", location: "Bengaluru" }), ["1"]);
        assert.deepEqual(await search({ keyword: "software engineer" }), ["1", "2", "4"]);
        assert.deepEqual(await search({ keyword: "kafka", location: "Remote India" }), ["2"]);
        assert.deepEqual(await search({ indiaOnly: true }), ["1", "2", "3"]);
        assert.deepEqual(await search({ remote: false, location: "Pune" }), ["3"]);
        assert.deepEqual(await search({ keyword: "'); DROP TABLE x; --" }), []);
    });

    await t.test("stay available when the board is down, which is then retried later", async () => {
        await prisma.jobBoard.update({ where: { key: board.key }, data: { nextSyncAt: new Date(0) } });
        const summary = await sync.syncDue({ fetcher: respond({}, 503) });
        assert.equal(summary.failed, 1);
        assert.equal((await search({})).length, 4);
        const state = await prisma.jobBoard.findUniqueOrThrow({ where: { key: board.key } });
        assert.equal(state.failures, 1);
        assert.ok(state.nextSyncAt > new Date());
        assert.equal((await sync.syncDue({ fetcher: respond({ jobs }) })).boards, 0, "not due yet");
    });

    await t.test("are closed when the employer removes them and reopened if they return", async () => {
        await sync.syncBoard(board, { fetcher: respond({ jobs: jobs.slice(0, 2) }) });
        assert.deepEqual(await search({}), ["1", "2"]);
        await sync.syncBoard(board, { fetcher: respond({ jobs: [] }) });
        assert.deepEqual(await search({}), ["1", "2"], "an empty answer does not close everything");
        await sync.syncBoard(board, { fetcher: respond({ jobs }) });
        assert.equal((await search({})).length, 4);
        assert.equal(await prisma.jobOpening.count({ where: { boardKey: board.key } }), 4, "no duplicates");
    });
});
