import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { chromium, type BrowserContext } from "playwright";
import { stateOfSite } from "../modules/browser/browser-session.service.js";
import { EverydayBrowserError, EverydayBrowsers, browserFrom, showsJob } from "../modules/browser/everyday-browser.js";

const server = createServer((_request, response) => {
    response.setHeader("Set-Cookie", "employer=signed-in; Path=/");
    response.setHeader("Content-Type", "text/html");
    response.end('<title>page</title><a href="/popup" target="_blank">Continue with Google</a><script>localStorage.setItem("portal", "1")</script>');
});
let url = "";
let directory = "";
/** Stands in for the candidate's browser, which runs on its own. */
let own: BrowserContext;
before(async () => {
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
    directory = await mkdtemp(path.join(tmpdir(), "jobpilot-everyday-"));
    own = await chromium.launchPersistentContext(directory, { headless: true, args: ["--remote-debugging-port=0"] });
    await own.pages()[0]!.goto(url);
    await own.addCookies([{ name: "private", value: "secret", domain: "bank.example", path: "/" }]);
});
after(async () => {
    await own.close();
    server.closeAllConnections();
    server.close();
    await rm(directory, { recursive: true, force: true });
});

test("knows which browser JobPilot is open in", () => {
    assert.equal(browserFrom('"Brave";v="159", "Not/A)Brand";v="8", "Chromium";v="159"'), "Brave");
    assert.equal(browserFrom('"Chromium";v="159", "Google Chrome";v="159"'), "Chrome");
    assert.equal(browserFrom('"Chromium";v="159", "Microsoft Edge";v="159"'), "Edge");
    assert.equal(browserFrom('"Chromium";v="159"'), undefined);
    assert.equal(browserFrom(undefined), undefined);
});

test("uses only its own tabs, and leaves the browser running", async () => {
    const browsers = new EverydayBrowsers(() => directory);
    const [one, two] = await Promise.all([browsers.openWindow("Brave"), browsers.openWindow("Brave")]);
    assert.equal(one.context, two.context, "the candidate is asked once");
    await one.page.goto(url);
    await Promise.all([one.page.waitForEvent("popup"), one.page.click("a")]);
    assert.equal(one.pages().length, 2);
    assert.equal(two.pages().length, 1);
    await one.close();
    assert.equal(two.page.isClosed(), false);
    await two.close();
    assert.equal(two.context.browser()?.isConnected(), false, "JobPilot lets go of the browser");
    assert.equal(own.pages().length, 1);
    assert.equal(await own.pages()[0]!.title(), "page", "the candidate's tab is still there");

    const again = await browsers.openWindow("Brave");
    await again.close();
});

test("continues in the tab that shows the job, and leaves it open", async () => {
    const browsers = new EverydayBrowsers(() => directory);
    const tab = await own.newPage();
    const job = `${url}job/Engineer_R123`;
    try {
        assert.equal(await browsers.adoptTab("Brave", job), null, "no tab shows this job");
        await tab.goto(`${url}login?redirect=${encodeURIComponent("/job/Engineer_R123/apply")}`);
        const before = own.pages().length;
        const adopted = await browsers.adoptTab("Brave", job);
        assert.equal(adopted?.page.url(), tab.url());
        await adopted!.close();
        const opened = await browsers.openWindow("Brave", job);
        assert.equal(opened.adopted, true);
        assert.equal(own.pages().length, before, "no second tab");
        await opened.close();
        assert.equal(tab.isClosed(), false);
    } finally {
        await tab.close();
    }
});

test("tells the job's tab from others", () => {
    const job = "https://blackrock.wd1.myworkdayjobs.com/BlackRock_Professional/job/New-York/Algo-Engineer_R254321";
    assert.ok(showsJob(job, job));
    assert.ok(showsJob("https://blackrock.wd1.myworkdayjobs.com/en-US/BlackRock_Professional/job/New-York/Algo-Engineer_R254321/apply/applyManually?source=x", job));
    assert.equal(showsJob("https://blackrock.wd1.myworkdayjobs.com/BlackRock_Professional/job/New-York/Analyst_R111111", job), false);
    assert.equal(showsJob("https://other.wd1.myworkdayjobs.com/BlackRock_Professional/job/New-York/Algo-Engineer_R254321", job), false);
    assert.equal(showsJob("http://localhost:3000/checkpoint/abc", job), false);
    assert.ok(showsJob("https://jobs.example.com/apply?gh_jid=12&x=1", "https://jobs.example.com/careers?gh_jid=12"));
    assert.equal(showsJob("https://jobs.example.com/careers?gh_jid=13", "https://jobs.example.com/careers?gh_jid=12"), false);
    assert.equal(showsJob("about:blank", job), false);
});

test("keeps the employer's session and nothing of other sites", async () => {
    const opened = await new EverydayBrowsers(() => directory).openWindow("Brave");
    try {
        await opened.page.goto(url);
        const state = await stateOfSite(opened.context, url, opened.pages());
        assert.deepEqual(state.cookies.map(({ name }) => name), ["employer"]);
        assert.deepEqual(state.origins, [{ origin: new URL(url).origin, localStorage: [{ name: "portal", value: "1" }] }]);
    } finally {
        await opened.close();
    }
});

test("does not answer the dialogs of the candidate's tabs", async () => {
    const opened = await new EverydayBrowsers(() => directory).openWindow("Brave");
    try {
        const shown = own.waitForEvent("dialog");
        const answer = own.pages()[0]!.evaluate(() => confirm("Delete?"));
        await new Promise((resolve) => setTimeout(resolve, 500));
        await (await shown).accept();
        assert.equal(await answer, true);
    } finally {
        await opened.close();
    }
});

test("explains how to allow it", async () => {
    const empty = await mkdtemp(path.join(tmpdir(), "jobpilot-everyday-"));
    try {
        await assert.rejects(new EverydayBrowsers(() => empty).openWindow("Brave"), (error) => error instanceof EverydayBrowserError && error.message.includes("brave://inspect/#remote-debugging"));
    } finally {
        await rm(empty, { recursive: true, force: true });
    }
    assert.match(await readFile(path.join(directory, "DevToolsActivePort"), "utf8"), /devtools/);
});
