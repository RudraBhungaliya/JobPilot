import type { JobSource } from "./source.interface.js";
import type { SearchOptions, SourceJob } from "./source.types.js";
import liveAtsService, { CAREER_SITE_SOURCES } from "./live-ats.service.js";

export function isCanonicalJobUrl(value: string): boolean {
    try {
        const { protocol, hostname } = new URL(value.trim());
        return (protocol === "https:" || protocol === "http:")
            && hostname.includes(".")
            && !/^(127\.|0\.0\.0\.0|169\.254\.)|(^|\.)example\.com$/i.test(hostname);
    } catch {
        return false;
    }
}

/** Openings from the career sites of Microsoft, Amazon, Apple, JPMorgan, Netflix and others. */
export class WebScraperSource implements JobSource {
    readonly name = "web_scraper";

    search(options: SearchOptions): Promise<SourceJob[]> {
        return liveAtsService.searchSources(CAREER_SITE_SOURCES, options);
    }
}

export default new WebScraperSource();
