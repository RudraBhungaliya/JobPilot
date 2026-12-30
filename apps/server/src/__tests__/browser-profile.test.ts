import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import browserProfiles from "../modules/browser/browser-profile.js";
import { withoutGoogle } from "../modules/browser/browser-session.service.js";

const server = createServer((_request, response) => {
    response.setHeader("Set-Cookie", "account=remembered; Max-Age=3600; Path=/");
    response.setHeader("Content-Type", "text/html");
    response.end('<a href="/popup" target="_blank">Continue with Google</a>');
});
let url = "";
before(async () => {
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
});
after(() => { server.closeAllConnections(); server.close(); });

const accountOf = async (context: { cookies: (url: string) => Promise<Array<{ value: string }>> }) => (await context.cookies(url))[0]?.value;

test("a sign-in is remembered after the browser was closed, but only for the same candidate", async () => {
    const first = await browserProfiles.openWindow("candidate-a");
    await first.page.goto(url);
    await first.close();

    const again = await browserProfiles.openWindow("candidate-a");
    const other = await browserProfiles.openWindow("candidate-b");
    try {
        assert.notEqual(again.context, first.context);
        assert.equal(await accountOf(again.context), "remembered");
        assert.equal(await accountOf(other.context), undefined);
    } finally {
        await Promise.all([again.close(), other.close()]);
    }
});

test("two applications share the browser and keep their own tabs", async () => {
    const [one, two] = await Promise.all([browserProfiles.openWindow("candidate-c"), browserProfiles.openWindow("candidate-c")]);
    assert.equal(one.context, two.context);
    assert.notEqual(one.page, two.page);
    await one.page.goto(url);
    await Promise.all([one.page.waitForEvent("popup"), one.page.click("a")]);
    assert.equal(one.pages().length, 2, "a sign-in popup belongs to the application that opened it");
    assert.equal(two.pages().length, 1);
    await one.close();
    assert.equal(two.page.isClosed(), false);
    // A window that is opened while the browser closes waits for it.
    const closing = two.close();
    const next = await browserProfiles.openWindow("candidate-c");
    await closing;
    assert.equal(next.page.isClosed(), false);
    await next.close();
});

test("the Google account itself is never stored with an employer's session", () => {
    const cookie = (domain: string) => ({ name: "n", value: "v", domain, path: "/", expires: -1, httpOnly: true, secure: true, sameSite: "Lax" as const });
    const domains = [".google.com", "accounts.google.com", ".google.co.in", ".youtube.com", "acme.wd5.myworkdayjobs.com", "notgoogle.com"];
    const state = { cookies: domains.map(cookie), origins: [{ origin: "https://accounts.google.com", localStorage: [] }, { origin: "https://acme.wd5.myworkdayjobs.com", localStorage: [] }] };
    const kept = withoutGoogle(state, "acme.wd5.myworkdayjobs.com");
    assert.deepEqual(kept.cookies.map(({ domain }) => domain), ["acme.wd5.myworkdayjobs.com", "notgoogle.com"]);
    assert.deepEqual(kept.origins.map(({ origin }) => origin), ["https://acme.wd5.myworkdayjobs.com"]);
    assert.equal(withoutGoogle(state, "www.google.com"), state, "Google as the employer still needs its session");
});
