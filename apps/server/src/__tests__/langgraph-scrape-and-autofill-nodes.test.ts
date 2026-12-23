import { describe, it, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { agentGraph } from "../modules/agent/graph/graph.js";
import { AgentState, type AgentStateType } from "../modules/agent/graph/state.js";
import scrapeNode from "../modules/agent/nodes/scrape.node.js";
import autoFillNode from "../modules/agent/nodes/auto-fill.node.js";
import plannerService from "../modules/agent/planner/planner.service.js";
import webScraperSource, { isCanonicalJobUrl } from "../modules/sources/web-scraper.source.js";
import applicationRepository from "../modules/application/application.repository.js";
import applicationService from "../modules/application/application.service.js";
import applicationTool from "../modules/agent/tools/application.tool.js";
import auditService from "../modules/audit/audit.service.js";
import browserTool from "../modules/agent/tools/browser.tool.js";
import checkpointService from "../core/checkpoint/checkpoint.service.js";
import humanActionService from "../modules/human-action/human-action.service.js";

describe("LangGraph Web Scraping & Agentic AutoFill Nodes Audit Suite", () => {
    after(async () => {
        await browserTool.close().catch(() => {});
    });
    it("1. LangGraph graph compiles with scrape and autoFill nodes cleanly", () => {
        assert.ok(agentGraph, "agentGraph should exist and be compiled");
        assert.equal(typeof agentGraph.invoke, "function", "agentGraph should have invoke method");

        const nodes = (agentGraph as any).nodes || {};
        assert.ok("scrape" in nodes, "scrape node must be registered in agentGraph");
        assert.ok("autoFill" in nodes, "autoFill node must be registered in agentGraph");
    });

    it("2. Real discovery from career portals & open web feeds (Arbeitnow / RemoteOK / Portals)", async () => {
        const results = await webScraperSource.search({ keyword: "Engineer" });
        assert.ok(Array.isArray(results), "Results must be an array");
        assert.ok(results.length > 0, "Should discover active tech requisitions");

        let validCount = 0;
        let invalidCount = 0;

        for (const job of results) {
            if (isCanonicalJobUrl(job.url)) {
                validCount++;
            } else {
                invalidCount++;
            }
            assert.ok(job.title && job.title.trim().length > 0, "Discovered job must have title");
            assert.ok(job.company && job.company.trim().length > 0, "Discovered job must have company");
            assert.ok(job.url.startsWith("http"), "Discovered job URL must start with http/https");
        }

        assert.ok(validCount > 0, "Must have valid canonical URLs");
        assert.equal(invalidCount, 0, "Must not return non-canonical or local test URLs");
    });

    it("3. URL canonicalization and rejection of closed / invalid / malformed URLs", () => {
        assert.equal(isCanonicalJobUrl("https://stripe.com/jobs/search"), true);
        assert.equal(isCanonicalJobUrl("https://www.uber.com/careers/"), true);
        assert.equal(isCanonicalJobUrl("https://jobs.ashbyhq.com/zepto"), true);
        assert.equal(isCanonicalJobUrl("http://localhost:3000/jobs"), false);
        assert.equal(isCanonicalJobUrl("https://127.0.0.1:8080"), false);
        assert.equal(isCanonicalJobUrl("ftp://files.example.com"), false);
        assert.equal(isCanonicalJobUrl("invalid-url-string"), false);
        assert.equal(isCanonicalJobUrl(""), false);
    });

    it("4. Deduplication against PostgreSQL database and existing applications", async () => {
        const origFindByUserAndJob = applicationRepository.findByUserAndJob;

        try {
            // Mock that job "j-already-done" is already SUBMITTED in PostgreSQL
            applicationRepository.findByUserAndJob = async (userId: string, jobId: string) => {
                if (jobId.includes("already-done") || jobId.includes("dup")) {
                    return {
                        id: "app-done-1",
                        userId,
                        jobId,
                        status: "SUBMITTED",
                    } as any;
                }
                return null;
            };

            const state = {
                threadId: "test-dedup-thread",
                userId: "u-candidate-dedup",
                query: "Distributed Systems Engineer",
                jobs: [],
                selectedJobs: [],
                evaluated: false,
                ranked: false,
                scrapingCompleted: false,
                autofillCompleted: false,
                tailoringInstructions: [],
                history: [],
                errors: [],
                plannerAction: "SCRAPE",
                plannerReason: "Web scraping tech openings",
                applications: [],
            } as unknown as AgentStateType;

            const update = await scrapeNode.execute(state);
            assert.ok(Array.isArray(update.jobs));
            // Ensure no job marked with already-done exists
            const duplicateFound = update.jobs?.some((j) => j.id.includes("already-done") || j.id.includes("dup"));
            assert.equal(duplicateFound, false, "ScrapeNode must filter out already SUBMITTED jobs");
        } finally {
            applicationRepository.findByUserAndJob = origFindByUserAndJob;
        }
    });

    it("5. Planner routing, graph termination, and infinite loop prevention", async () => {
        // A. Routes to SCRAPE when scraping is requested and scrapingCompleted is false
        const initialSearchState: Partial<AgentStateType> = {
            query: "Web scrape MNC career portal openings",
            jobs: [],
            selectedJobs: [],
            evaluated: false,
            ranked: false,
            scrapingCompleted: false,
            autofillCompleted: false,
            tailoringInstructions: [],
            errors: [],
            history: [],
        };
        const decision1 = await plannerService.decide(initialSearchState as AgentStateType);
        assert.equal(decision1.action, "SCRAPE");

        // B. When scraping completed with 0 jobs found, terminates with END (NO infinite loop!)
        const scrapedEmptyState: Partial<AgentStateType> = {
            query: "Web scrape obscure niche nonexistent openings",
            jobs: [],
            selectedJobs: [],
            evaluated: false,
            ranked: false,
            scrapingCompleted: true,
            autofillCompleted: false,
            tailoringInstructions: [],
            errors: [],
            history: ["Web scraping finished with 0 jobs"],
        };
        const decision2 = await plannerService.decide(scrapedEmptyState as AgentStateType);
        assert.equal(decision2.action, "END", "Must terminate with END after scraping completed with 0 jobs");

        // C. When autofill completed, terminates with END instead of re-entering AUTO_FILL
        const autofillDoneState: Partial<AgentStateType> = {
            query: "Backend Developer",
            jobs: [{ id: "j1", title: "Backend Engineer", company: "Uber", url: "https://www.uber.com/careers" }],
            selectedJobs: [{ id: "j1", title: "Backend Engineer", company: "Uber", url: "https://www.uber.com/careers" }],
            evaluated: true,
            ranked: true,
            scrapingCompleted: true,
            autofillCompleted: true,
            tailoringInstructions: ["Focus Go"],
            errors: [],
            history: ["AutoFill completed"],
        };
        const decision3 = await plannerService.decide(autofillDoneState as AgentStateType);
        assert.notEqual(decision3.action, "AUTO_FILL", "Must not loop to AUTO_FILL after autofillCompleted is true");
        assert.equal(decision3.action, "END");

        // D. Iteration threshold guard prevents infinite execution
        const maxIterState: Partial<AgentStateType> = {
            query: "Infinite Loop Defense Test",
            jobs: [{ id: "j1", title: "SWE", company: "Acme", url: "https://example.com" }],
            selectedJobs: [],
            evaluated: false,
            ranked: false,
            history: Array.from({ length: 25 }, (_, i) => `Step ${i}`),
            errors: [],
        };
        const decision4 = await plannerService.decide(maxIterState as AgentStateType);
        assert.equal(decision4.action, "END", "Planner must terminate at max iteration bound");
    });

});
