import { isPublicUrl } from "../../core/net/public-url.js";
import browserService from "../browser/browser.service.js";

class PageFetcherService {
    async fetch(url: string): Promise<{ html: string; redirectedUrl: string }> {
        try {
            new URL(url);
        } catch {
            throw new Error("A valid HTTPS job URL is required.");
        }
        if (!(await isPublicUrl(url))) {
            throw new Error("Only public external job URLs can be fetched.");
        }

        const page = await browserService.newPage();
        try {
            await page.route("**/*", async (route) => {
                if (await isPublicUrl(route.request().url())) {
                    await route.continue();
                } else {
                    await route.abort("blockedbyclient");
                }
            });
            await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30000 });
            await page.waitForLoadState("networkidle", { timeout: 4000 }).catch(() => {});
            const html = await page.content();
            const redirectedUrl = page.url();
            if (!(await isPublicUrl(redirectedUrl))) {
                throw new Error("The job page redirected to an unsafe host.");
            }
            return { html, redirectedUrl };
        } finally {
            await page.close();
        }
    }
}

export default new PageFetcherService();
