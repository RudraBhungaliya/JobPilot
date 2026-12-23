import { describe, it } from "node:test";
import assert from "node:assert/strict";
import sourceFactory from "../modules/sources/source.factory.js";
import universalDomAdapter from "../modules/browser/adapters/universal.dom-adapter.js";
import domAtsDetector from "../modules/browser/dom-adapter.detector.js";
import domAdapterBootstrap from "../modules/browser/dom-adapter.bootstrap.js";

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

describe("Universal DOM Adapter for Arbitrary Real Openings", () => {
    it("UniversalDomAdapter has name 'universal'", () => {
        assert.equal(universalDomAdapter.name, "universal");
    });

    it("UniversalDomAdapter registers cleanly in dom-adapter bootstrap and detector", () => {
        domAdapterBootstrap.initialize();
        const adapters = domAtsDetector.list();
        const names = adapters.map((a) => a.name);
        assert.ok(names.includes("universal"), "universal adapter should be registered in domAtsDetector");
        assert.ok(names.includes("greenhouse-dom"));
        assert.ok(names.includes("lever-dom"));
        assert.ok(names.includes("ashby-dom"));
        assert.ok(names.includes("workday-dom"));
    });
});
