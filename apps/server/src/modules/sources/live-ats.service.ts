import type { SourceJob, SourceSearchInput } from "./source.types.js";
import { canonicalizeLocation, normalizeLocation } from "./indian-locations.js";
import repository, { type OpeningSummary, type StoredOpening } from "./job-opening.repository.js";
import jobOpeningSync from "./job-opening.sync.js";
import { classifyLocation, locationAliases } from "./opening-location.js";
import { matchesQuery, parseQuery } from "./opening-query.js";

/** Employers that run their own career site instead of a hosted job board. */
export const CAREER_SITE_SOURCES = ["microsoft", "amazon", "apple", "oracle", "eightfold", "smartrecruiters"];
/**
 * Every source of jobs. Each one is the employer's own career system: job
 * aggregators republish adverts that nobody can verify, so none is used.
 */
export const EMPLOYER_SOURCES = ["greenhouse", "ashby", "lever", "workday", "google", ...CAREER_SITE_SOURCES];
/** Boards that auto-apply supports. */
export const AUTO_APPLY_SOURCES = ["greenhouse", "ashby", "lever", "workday"];

const employerOnly = (sources?: string[]) => (sources ? sources.filter((source) => EMPLOYER_SOURCES.includes(source)) : EMPLOYER_SOURCES);

export function toSourceJob(opening: StoredOpening): SourceJob {
    return {
        externalId: `${opening.source}-${opening.externalId}`,
        title: opening.title,
        company: opening.company,
        url: opening.url,
        applyUrl: opening.applyUrl ?? undefined,
        location: opening.location,
        allLocations: opening.allLocations,
        description: opening.description,
        source: opening.source,
        department: opening.department ?? undefined,
        employmentType: opening.employmentType ?? undefined,
        workMode: opening.workMode ?? undefined,
        isRemote: opening.isRemote,
        salaryText: opening.salaryText ?? undefined,
        skills: opening.skills,
        publishedAt: opening.publishedAt ?? undefined,
    };
}

/** Searches the openings collected from employers' job boards. */
class LiveAtsService {
    normalizeLocationQuery(location: string): string {
        return normalizeLocation(location);
    }

    normalizeLocationForMatch(location: string): string {
        return normalizeLocation(location);
    }

    isRemoteLocation(location: string): boolean {
        return /remote|global|anywhere|worldwide|wfh|work from home/i.test(location ?? "");
    }

    isIndiaLocation(location: string): boolean {
        return classifyLocation(location ?? "").isIndia || canonicalizeLocation(location ?? "") !== null;
    }

    async searchSources(
        sources: string[] | undefined, input: SourceSearchInput, limit?: number, accept?: (opening: OpeningSummary) => boolean,
    ): Promise<SourceJob[]> {
        const allowed = employerOnly(sources);
        await jobOpeningSync.ensureOpenings(allowed);
        const openings = await repository.search({
            keyword: input.keyword,
            location: input.location,
            remote: input.remote,
            indiaOnly: input.indiaOnly,
            sources: allowed,
            limit,
            accept,
            category: input.category,
            offset: input.offset,
        });
        return openings.map(toSourceJob);
    }

    countSources(sources: string[] | undefined, input: SourceSearchInput): Promise<number> {
        return repository.count({ keyword: input.keyword, location: input.location, remote: input.remote, indiaOnly: input.indiaOnly, category: input.category, sources: employerOnly(sources) });
    }

    searchGreenhouse(input: SourceSearchInput): Promise<SourceJob[]> {
        return this.searchSources(["greenhouse"], input);
    }

    searchAshby(input: SourceSearchInput): Promise<SourceJob[]> {
        return this.searchSources(["ashby"], input);
    }

    searchLever(input: SourceSearchInput): Promise<SourceJob[]> {
        return this.searchSources(["lever"], input);
    }

    searchAll(input: SourceSearchInput): Promise<SourceJob[]> {
        return this.searchSources(undefined, input, 500);
    }

    /** Applies the same search rules to results that are not stored. */
    filterJobs(jobs: SourceJob[], input: SourceSearchInput): SourceJob[] {
        const groups = parseQuery(input.keyword);
        const requested = (input.location ?? "").trim().toLowerCase();

        return jobs.filter((job) => {
            const location = job.location ?? "";
            const remote = this.isRemoteLocation(location);
            const { indiaCompatible } = classifyLocation(location);
            if (input.remote === true && !remote) return false;

            if (requested === "global remote" || requested === "remote") {
                if (!remote) return false;
            } else if (requested === "remote india") {
                if (!remote || !indiaCompatible) return false;
            } else if (requested === "india") {
                if (!indiaCompatible) return false;
            } else if (requested) {
                const matches = locationAliases(requested).some((alias) =>
                    new RegExp(`\\b${alias.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(location));
                if (!matches) return false;
            }
            return matchesQuery(groups, `${job.title} ${job.company}`, job.description);
        });
    }
}

export const liveAtsService = new LiveAtsService();
export { LiveAtsService };
export default liveAtsService;
