import { z } from "zod";
import { AppError } from "../../core/errors/AppError.js";
import type { JobSource } from "./source.interface.js";
import type { SearchOptions, SourceJob } from "./source.types.js";

const posting = z.object({
    id: z.number().int().positive(),
    title: z.string().trim().min(1),
    organization: z.string().trim().min(1),
    url: z.url({ protocol: /^https$/ }),
    apply_url: z.url({ protocol: /^https$/ }).nullish().catch(null),
    locations: z.array(z.object({ label: z.string() })).nullish(),
    description_text: z.string().nullish(),
    posted_at: z.iso.datetime({ offset: true }).nullish().catch(null),
    remote: z.boolean().nullish(),
    work_arrangement: z.string().nullish(),
    country: z.literal("US").optional(),
    status: z.literal("active").optional(),
});

// Only used by manual discovery. Registering this in SourceFactory would also
// send results to discoverAndApply and scheduled crawls.
export class TheJobsApiSource implements JobSource {
    readonly name = "thejobsapi";

    constructor(private readonly key: string | null, private readonly fetcher = fetch) {}

    async search(input: SearchOptions): Promise<SourceJob[]> {
        if (input.indiaOnly) return [];
        if (!input.keyword.trim()) throw new AppError("A job title is required.", 400);
        const demo = this.key === null;
        const url = new URL(demo ? "https://api.thejobsapi.com/v1/demo/jobs" : "https://api.thejobsapi.com/v1/jobs");
        const headers: Record<string, string> = {};
        if (!demo) {
            if (!this.key?.trim()) throw new AppError("The Jobs API is not configured.", 503);
            headers.Authorization = `Bearer ${this.key.trim()}`;
            url.searchParams.set("country", "US");
            url.searchParams.set("description", "text");
        }
        url.searchParams.set("title", input.keyword.trim());
        if (input.location?.trim()) url.searchParams.set("city", input.location.trim());
        if (input.remote) url.searchParams.set("remote", "true");

        const jobs = new Map<number, SourceJob>();
        let remaining = 25;
        for (let page = 0; page < 3; page++) {
            url.searchParams.set("limit", String(remaining));
            const res = await this.fetcher(url.href, {
                headers, signal: AbortSignal.timeout(8000), redirect: "error",
            }).catch(() => { throw new AppError("The Jobs API is unavailable.", 502); });
            if (res.status === 400) throw new AppError("Check the job title and US city.", 400);
            if (res.status === 429) throw new AppError("The Jobs API rate limit or allowance was reached.", 429);
            if (!res.ok) throw new AppError(`The Jobs API returned HTTP ${res.status}.`, 502);
            const result = z.object({
                jobs: z.array(z.unknown()), next_cursor: z.string().nullish(),
            }).safeParse(await res.json().catch(() => null));
            if (!result.success) throw new AppError("Invalid response from The Jobs API.", 502);
            for (const raw of result.data.jobs.slice(0, remaining)) {
                remaining--;
                const parsed = posting.safeParse(raw);
                if (!parsed.success) continue;
                const job = parsed.data;
                const places = job.locations?.map(place => place.label);
                jobs.set(job.id, {
                    externalId: `thejobsapi-${job.id}`,
                    source: this.name,
                    title: job.title,
                    company: job.organization,
                    url: job.url,
                    applyUrl: job.apply_url ?? job.url,
                    location: places?.[0] || (job.remote ? "Remote, US" : "US"),
                    allLocations: places?.join("; "),
                    description: job.description_text ?? "",
                    workMode: job.work_arrangement ?? (job.remote ? "remote" : undefined),
                    publishedAt: job.posted_at ? new Date(job.posted_at) : undefined,
                });
            }
            const cursor = result.data.next_cursor;
            if (!remaining || !cursor || cursor === url.searchParams.get("cursor")) break;
            url.searchParams.set("cursor", cursor);
        }
        return [...jobs.values()];
    }
}
