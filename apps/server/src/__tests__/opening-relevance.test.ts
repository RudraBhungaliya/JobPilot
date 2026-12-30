import test from "node:test";
import assert from "node:assert/strict";
import { prisma } from "@jobpilot/database";
import jobController from "../modules/job/job.controller.js";
import { diversify, isTechnicalRole } from "../modules/matching/job-suitability.js";
import { detectJobSkills } from "../modules/agent/evaluation/matching.service.js";
import liveAts from "../modules/sources/live-ats.service.js";
import repository from "../modules/sources/job-opening.repository.js";

test("Engineering skills are found only in engineering jobs", () => {
    for (const title of ["Retail Sales Associate", "Account Executive", "Store Manager", "Recruiter", "Registered Nurse"]) {
        assert.equal(isTechnicalRole(title), false, title);
        assert.deepEqual(detectJobSkills(title, "Experience with React, Next.js, REST APIs, AWS and Docker."), [], title);
    }
    for (const title of ["Software Engineer", "Backend Developer", "SDE II", "Data Engineer", "DevOps Engineer", "Machine Learning Intern"]) {
        assert.equal(isTechnicalRole(title), true, title);
    }

    const stack = ["C++", "Go", "TypeScript", "Node.js", "React", "Next.js", "PostgreSQL", "Redis", "Docker", "Kafka", "AWS"];
    assert.deepEqual(stack.filter((skill) => !detectJobSkills("Software Engineer", `We use ${stack.join(", ")}.`).includes(skill)), []);
    assert.deepEqual(detectJobSkills("Software Engineer", "Go the extra mile, take the next step, enjoy the rest, react to change and express yourself."), []);
});

test("One employer cannot fill the top of the list", () => {
    const jobs = [["A", 90], ["A", 89], ["A", 88], ["B", 86]] as const;
    assert.deepEqual(diversify([...jobs], ([, score]) => score, ([name]) => name).map(([name]) => name), ["A", "A", "B", "A"]);
});

test("Totals, pages and categories come from the database", async (t) => {
    const slug = `relevance-${Date.now()}`;
    const boardKey = `greenhouse:${slug}`;
    // A word that no other opening contains
    const keyword = `zq${Date.now()}`;
    t.after(async () => { await prisma.jobBoard.deleteMany({ where: { key: boardKey } }); });
    await prisma.jobBoard.create({ data: { key: boardKey, source: "greenhouse", company: slug } });
    const add = (id: number, data: Record<string, unknown> = {}) => prisma.jobOpening.create({ data: {
        boardKey, source: "greenhouse", externalId: `${slug}-${id}`, title: `Software Engineer ${keyword}`, company: slug, location: "Pune, India", allLocations: "Pune, India",
        url: `https://boards.greenhouse.io/${slug}/jobs/${id}`, description: "TypeScript", isIndia: true, indiaCompatible: true, lastSeenAt: new Date(), ...data,
    } });
    await prisma.jobOpening.deleteMany({ where: { boardKey } });
    for (let id = 0; id < 230; id++) await add(id, { isRemote: id < 30 });
    await add(900, { closedAt: new Date() });
    await add(901, { lastSeenAt: new Date(Date.now() - 3 * 86_400_000) });
    await add(904, { publishedAt: new Date(Date.now() - 200 * 86_400_000) });
    await add(905, { title: `Join our Talent Community ${keyword}` });

    await add(902, { url: "", applyUrl: "" });
    await add(903, { url: "javascript:alert(1)" });

    await t.test("closed, stale and unusable openings are not counted, and nothing is capped", async () => {
        assert.equal(await repository.count({ keyword }), 230);
        assert.equal(await repository.count({ keyword, category: "REMOTE" }), 30);
        assert.equal(await repository.count({ keyword, category: "TIER_2_UNICORN" }), 200);
        assert.equal(await repository.count({ keyword, category: "TIER_1_MNC" }), 0);
        const first = await repository.search({ keyword, limit: 100 });
        const second = await repository.search({ keyword, limit: 100, offset: 100 });
        assert.equal(new Set([...first, ...second].map((opening) => opening.id)).size, 200);
    });

    await t.test("adverts from a repost site are never shown", async () => {
        const { id } = await add(906, { source: "remoteok" });
        assert.equal(await liveAts.countSources(undefined, { keyword }), 230);
        assert.equal(await liveAts.countSources(["greenhouse", "remoteok"], { keyword }), 230);
        await prisma.jobOpening.delete({ where: { id } });
    });

    await t.test("the search endpoint returns one page and the real total", async () => {
        const ask = async (query: Record<string, string>) => {
            let body: any;
            const res = { status: () => res, json: (value: unknown) => { body = value; return res; } };
            await jobController.liveJobs({ query: { keyword, ...query } } as any, res as any);
            return body;
        };
        const page = await ask({ limit: "50", page: "5" });
        assert.equal(page.total, 230);
        assert.equal(page.data.length, 30);
        assert.equal(page.hasMore, false);
        assert.equal((await ask({ limit: "50" })).hasMore, true);
        assert.equal((await ask({ category: "REMOTE" })).total, 30);
    });

    await t.test("openings without a usable address are closed, and missing apply addresses filled in", async () => {
        assert.equal(await repository.closeWithoutUrl(new Date(), [boardKey]), 2);
        assert.equal(await prisma.jobOpening.count({ where: { boardKey, closedAt: null, applyUrl: null } }), 0);
        assert.equal(await liveAts.countSources(undefined, { keyword }), 230);
    });
});
