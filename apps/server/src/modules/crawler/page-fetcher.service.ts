import browserService from "../browser/browser.service.js";

class PageFetcherService {
    private isSafePublicUrl(value: string): boolean {
        try {
            const parsed = new URL(value);
            const host = parsed.hostname.toLowerCase();
            if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return false;
            // Prevent SSRF to local/internal network
            if (
                host === "localhost" ||
                host === "::1" ||
                host === "[::1]" ||
                host.includes("127.0.0.1") ||
                host === "0.0.0.0" ||
                host.includes("169.254.169.254") ||
                host.endsWith(".local") ||
                host.endsWith(".internal") ||
                /^(?:10|127|172\.(?:1[6-9]|2[0-9]|3[01])|192\.168)\./.test(host)
            ) {
                return false;
            }
            return true;
        } catch {
            return false;
        }
    }

    async fetch(url: string): Promise<{ html: string; redirectedUrl: string }> {
        try {
            new URL(url);
        } catch {
            throw new Error("A valid HTTPS job URL is required.");
        }
        if (!this.isSafePublicUrl(url)) {
            throw new Error("Only public external job URLs can be fetched.");
        }

        const page = await browserService.newPage();
        try {
            await page.route("**/*", async (route) => {
                if (this.isSafePublicUrl(route.request().url())) {
                    await route.continue();
                } else {
                    await route.abort("blockedbyclient");
                }
            });
            await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30000 });
            await page.waitForLoadState("networkidle", { timeout: 4000 }).catch(() => {});
            const html = await page.content();
            const redirectedUrl = page.url();
            if (!this.isSafePublicUrl(redirectedUrl)) {
                throw new Error("The job page redirected to an unsafe host.");
            }
            return { html, redirectedUrl };
        } finally {
            await page.close();
        }
    }
}

export default new PageFetcherService();
