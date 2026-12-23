import { describe, it } from "node:test";
import assert from "node:assert/strict";
import sourceFactory from "../modules/sources/source.factory.js";

describe("Web Scraper Source & Multi-Source Expansion", () => {
    it("SourceFactory registers all 8 sources including web_scraper and remote", () => {
        const sources = sourceFactory.all();
        const names = sources.map((s) => s.name);
        assert.ok(names.includes("greenhouse"), "should have greenhouse");
        assert.ok(names.includes("lever"), "should have lever");
        assert.ok(names.includes("ashby"), "should have ashby");
        assert.ok(names.includes("workday"), "should have workday");
        assert.ok(names.includes("remote"), "should have remote");
        assert.ok(names.includes("google"), "should have google");
        assert.ok(names.includes("jsearch"), "should have jsearch");
        assert.ok(names.includes("web_scraper"), "should have web_scraper");
        assert.equal(sources.length, 8);
    });
});
