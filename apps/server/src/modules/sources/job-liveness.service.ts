import logger from "../../core/logger/logger.js";

/**
 * Asks the employer's own job board whether a posting is still open.
 *
 * Only the four supported boards are asked, at addresses built from the parts
 * of the job URL, so a URL supplied by a user never decides where a request goes.
 */
export type Liveness = "open" | "closed" | "unknown";
export type TrustedProvider = "greenhouse" | "lever" | "ashby" | "workday";

export interface TrustedPosting {
    provider: TrustedProvider;
    /** Answers for one posting, or for the whole board on Ashby. */
    api: string;
    id: string;
}

const TIMEOUT_MS = 12_000;
const BOARD_CACHE_MS = 5 * 60_000;
const SLUG = /^[\w.-]+$/;

/** Null when the URL is not a job posting on a supported board. */
export function parseTrustedPosting(jobUrl: string, boardKey?: string | null): TrustedPosting | null {
    let url: URL;
    try {
        url = new URL(jobUrl);
    } catch {
        return null;
    }
    if (url.protocol !== "https:") return null;
    const host = url.hostname.toLowerCase();
    const parts = url.pathname.split("/").filter(Boolean);
    const greenhouse = (board: string | undefined, id: string | null | undefined): TrustedPosting | null =>
        board && SLUG.test(board) && id && /^\d+$/.test(id)
            ? { provider: "greenhouse", id, api: `https://boards-api.greenhouse.io/v1/boards/${board}/jobs/${id}` }
            : null;

    if (/^(boards|job-boards)(\.eu)?\.greenhouse\.io$/.test(host)) {
        if (parts[0] === "embed") return greenhouse(url.searchParams.get("for") ?? undefined, url.searchParams.get("token"));
        return greenhouse(parts[0], parts[1] === "jobs" ? parts[2] : url.searchParams.get("gh_jid"));
    }
    // Employers can show Greenhouse jobs on their own site. The board is then known only from our own catalogue.
    if (boardKey?.startsWith("greenhouse:")) {
        const id = url.searchParams.get("gh_jid") ?? [...parts].reverse().find((part) => /^\d{5,}$/.test(part));
        return greenhouse(boardKey.slice("greenhouse:".length), id);
    }

    const eu = host === "jobs.eu.lever.co";
    if ((host === "jobs.lever.co" || eu) && parts.length >= 2 && SLUG.test(parts[0]!) && SLUG.test(parts[1]!)) {
        return { provider: "lever", id: parts[1]!, api: `https://api.${eu ? "eu." : ""}lever.co/v0/postings/${parts[0]}/${parts[1]}` };
    }
    if (host === "jobs.ashbyhq.com" && parts.length >= 2) {
        return { provider: "ashby", id: parts[1]!.toLowerCase(), api: `https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(decodeURIComponent(parts[0]!))}` };
    }

    const jobAt = parts.indexOf("job");
    const id = parts.at(-1)!;
    if (/^[\w-]+\.wd\d+\.myworkdayjobs\.com$/.test(host) && jobAt >= 1 && jobAt < parts.length - 1) {
        return { provider: "workday", id, api: `https://${host}/wday/cxs/${host.split(".")[0]}/${parts[jobAt - 1]}/${parts.slice(jobAt).join("/")}` };
    }
    if (/^wd\d+\.myworkdaysite\.com$/.test(host) && jobAt >= 3 && jobAt < parts.length - 1) {
        return { provider: "workday", id, api: `https://${host}/wday/cxs/${parts[jobAt - 2]}/${parts[jobAt - 1]}/${parts.slice(jobAt).join("/")}` };
    }
    return null;
}

export class JobLivenessService {
    private readonly boards = new Map<string, { at: number; ids: Promise<Set<string> | null> }>();

    constructor(private readonly fetcher: typeof fetch = (...args) => fetch(...args)) {}

    /** "unknown" when the board cannot be asked or does not give a clear answer. */
    async check(jobUrl: string, boardKey?: string | null): Promise<Liveness> {
        const posting = parseTrustedPosting(jobUrl, boardKey);
        if (!posting) return "unknown";
        try {
            if (posting.provider === "ashby") {
                const ids = await this.ashbyBoard(posting.api);
                return ids === null ? "closed" : ids.has(posting.id) ? "open" : "closed";
            }
            const response = await this.request(posting.api);
            if (response.status === 404 || response.status === 410) return "closed";
            if (!response.ok) return "unknown";
            const body: any = await response.json();
            if (posting.provider === "workday") {
                const info = body?.jobPostingInfo;
                if (!info) return "unknown";
                return info.posted === false || info.canApply === false ? "closed" : "open";
            }
            return body?.id ? "open" : "unknown";
        } catch (error) {
            logger.debug("Job posting could not be checked", { url: posting.api, error: error instanceof Error ? error.message : String(error) });
            return "unknown";
        }
    }

    private request(url: string): Promise<Response> {
        return this.fetcher(url, {
            headers: { Accept: "application/json", "User-Agent": "JobPilot/1.0 (job search)" },
            signal: AbortSignal.timeout(TIMEOUT_MS),
        });
    }

    /** Ashby has no address for a single posting. Null means that the board does not exist. */
    private ashbyBoard(api: string): Promise<Set<string> | null> {
        const cached = this.boards.get(api);
        if (cached && Date.now() - cached.at < BOARD_CACHE_MS) return cached.ids;
        const ids = this.request(api).then(async (response) => {
            if (response.status === 404) return null;
            if (!response.ok) throw new Error(`Ashby responded with HTTP ${response.status}`);
            const body: any = await response.json();
            if (!Array.isArray(body?.jobs)) throw new Error("Ashby returned no job list");
            return new Set<string>(body.jobs.filter((job: any) => job.isListed !== false).map((job: any) => String(job.id).toLowerCase()));
        });
        this.boards.set(api, { at: Date.now(), ids });
        ids.catch(() => this.boards.delete(api));
        return ids;
    }
}

export default new JobLivenessService();
