import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { JOB_BOARDS } from "../modules/sources/job-boards.constants.js";
import { EMPLOYER_SOURCES } from "../modules/sources/live-ats.service.js";
import sourceFactory from "../modules/sources/source.factory.js";

describe("Web Scraper Source & Multi-Source Expansion", () => {
    it("Only employers' own career systems are searched", () => {
        const sources = sourceFactory.all();
        const names = sources.map((s) => s.name);
        assert.ok(names.includes("greenhouse"), "should have greenhouse");
        assert.ok(names.includes("lever"), "should have lever");
        assert.ok(names.includes("ashby"), "should have ashby");
        assert.ok(names.includes("workday"), "should have workday");
        assert.ok(names.includes("google"), "should have google");
        assert.ok(names.includes("web_scraper"), "should have web_scraper");
        assert.equal(sources.length, 6);
        // A board that is added later has to be listed as an employer's own system.
        assert.deepEqual(JOB_BOARDS.filter((board) => !EMPLOYER_SOURCES.includes(board.provider)), []);
    });
});
