import type { JobBoardDefinition } from "./job-boards.constants.js";
import { KNOWN_TECH_SKILLS } from "../agent/evaluation/matching.service.js";
import { classifyLocation } from "./opening-location.js";

const USER_AGENT = "JobPilot/1.0 (job search)";
const WORKDAY_PAGE_SIZE = 20;
const WORKDAY_MAX_PAGES = 5;
const DETAIL_CONCURRENCY = 3;
/** Details are requested one job at a time, so large boards fill up over several refreshes. */
const MAX_DETAILS_PER_SYNC = 200;
const MAX_DESCRIPTION = 30_000;

export interface CollectedOpening {
    source: string;
    externalId: string;
    boardKey: string;
    title: string;
    company: string;
    department: string | null;
    employmentType: string | null;
    url: string;
    applyUrl: string | null;
    location: string;
    allLocations: string;
    workMode: string | null;
    isRemote: boolean;
    isIndia: boolean;
    indiaCompatible: boolean;
    description: string;
    skills: string[];
    salaryText: string | null;
    publishedAt: string | null;
}

export interface BoardResult {
    openings: CollectedOpening[];
    /** Listed ids whose details did not need fetching again. */
    unchangedIds: string[];
    /** False when only part of the board was read, so absence does not mean closed. */
    complete: boolean;
}

export interface CollectOptions {
    fetcher?: typeof fetch;
    timeoutMs?: number;
    knownIds?: ReadonlySet<string>;
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“", ndash: "–", mdash: "—", bull: "•", hellip: "…" };

function decodeEntities(value: string): string {
    return value.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, code: string) => {
        if (code[0] === "#") {
            const point = code[1]?.toLowerCase() === "x" ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
            return point > 0 && point <= 0x10ffff ? String.fromCodePoint(point) : "";
        }
        return ENTITIES[code.toLowerCase()] ?? whole;
    });
}

export function htmlToText(html: string): string {
    return decodeEntities(
        html
            .replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, "")
            .replace(/<li\b[^>]*>/gi, "\n• ")
            .replace(/<br\s*\/?>|<\/(p|div|h[1-6]|ul|ol|tr)>/gi, "\n")
            .replace(/<[^>]+>/g, ""),
    )
        .replace(/\u0000/g, "")
        .replace(/[ \t\u00a0]+/g, " ")
        .replace(/ *\n */g, "\n")
        .replace(/\n{3,}/g, "\n\n")
        .trim();
}

function isoDate(value: unknown): string | null {
    if (typeof value !== "string" && typeof value !== "number") return null;
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

interface RawOpening {
    id: string | number;
    title?: string;
    company?: string;
    department?: string | null;
    employmentType?: string | null;
    url?: string;
    applyUrl?: string | null;
    locations: Array<string | null | undefined>;
    remote?: boolean;
    workMode?: string | null;
    description?: string;
    salaryText?: string | null;
    publishedAt?: unknown;
}

function httpsUrl(value: string | null | undefined): string | null {
    try {
        const url = new URL(value ?? "");
        return url.protocol === "https:" ? url.toString() : null;
    } catch {
        return null;
    }
}

function normalizeWorkMode(raw: string | null | undefined, isRemote: boolean): string | null {
    const value = (raw ?? "").toLowerCase();
    if (value.includes("hybrid")) return "Hybrid";
    if (value.includes("remote") || isRemote) return "Remote";
    if (value.includes("site") || value.includes("office")) return "Onsite";
    return null;
}

function normalize(board: JobBoardDefinition, raw: RawOpening): CollectedOpening | null {
    const url = httpsUrl(raw.url);
    const title = raw.title?.trim();
    const company = raw.company?.trim() || board.company;
    if (!url || !title) return null;

    const locations = [...new Set(raw.locations.map((place) => place?.trim()).filter((place): place is string => !!place))];
    const allLocations = locations.join(" | ");
    const place = classifyLocation(allLocations, raw.remote);
    const description = (raw.description ?? "").slice(0, MAX_DESCRIPTION);
    const searchable = `${title} ${description}`;

    return {
        source: board.provider,
        externalId: `${board.slug}-${raw.id}`,
        boardKey: board.key,
        title,
        company,
        department: raw.department?.trim() || null,
        employmentType: raw.employmentType?.trim() || null,
        url,
        applyUrl: httpsUrl(raw.applyUrl),
        location: locations[0] ?? (place.isRemote ? "Remote" : "Location not stated"),
        allLocations,
        workMode: normalizeWorkMode(raw.workMode ?? (/hybrid/i.test(allLocations) ? "hybrid" : null), place.isRemote),
        ...place,
        description,
        skills: KNOWN_TECH_SKILLS.filter((skill) => skill.pattern.test(searchable)).map((skill) => skill.name).slice(0, 20),
        salaryText: raw.salaryText?.trim() || null,
        publishedAt: isoDate(raw.publishedAt),
    };
}

function money(min: number, max: number, currency: string, suffix = ""): string {
    const format = (value: number) => value.toLocaleString("en-US", { maximumFractionDigits: 0 });
    return `${currency} ${min === max ? format(min) : `${format(min)} – ${format(max)}`}${suffix}`;
}

async function mapLimit<T, R>(items: T[], limit: number, work: (item: T) => Promise<R>): Promise<R[]> {
    const results: R[] = [];
    let next = 0;
    await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
        while (next < items.length) {
            const index = next++;
            results[index] = await work(items[index]!);
        }
    }));
    return results;
}

export async function collectBoard(board: JobBoardDefinition, options: CollectOptions = {}): Promise<BoardResult> {
    const fetcher = options.fetcher ?? fetch;
    const request = async (url: string, accept: string, init: RequestInit = {}): Promise<Response> => {
        const response = await fetcher(url, {
            ...init,
            headers: { Accept: accept, "User-Agent": USER_AGENT, ...init.headers },
            signal: AbortSignal.timeout(options.timeoutMs ?? 30_000),
        });
        if (!response.ok) throw new Error(`${board.key} responded with HTTP ${response.status}`);
        return response;
    };
    const requestJson = async (url: string, init?: RequestInit): Promise<any> => (await request(url, "application/json", init)).json();
    const requestText = async (url: string): Promise<string> => (await request(url, "text/html")).text();
    const finish = (raw: RawOpening[], complete = true, unchangedIds: string[] = []): BoardResult => ({
        openings: raw.map((item) => normalize(board, item)).filter((item): item is CollectedOpening => item !== null),
        unchangedIds,
        complete,
    });
    const slug = encodeURIComponent(board.slug);

    /** Reads a paged list. A failure after the first page keeps what was already read. */
    const readPages = async (
        size: number, maxPages: number, read: (offset: number) => Promise<{ items: any[]; total?: number }>, pauseMs = 0,
    ): Promise<{ items: any[]; complete: boolean }> => {
        const items: any[] = [];
        for (let page = 0; page < maxPages; page++) {
            if (page > 0 && pauseMs > 0) await new Promise((resolve) => setTimeout(resolve, pauseMs));
            try {
                const result = await read(page * size);
                items.push(...result.items);
                if (result.items.length === 0 || items.length >= (result.total ?? Infinity) || (result.total === undefined && result.items.length < size)) {
                    return { items, complete: true };
                }
            } catch (error) {
                if (page === 0) throw error;
                break;
            }
        }
        return { items, complete: false };
    };

    /** Requests details only for jobs that are not stored yet. */
    const withDetails = async <T extends { id: string | number }>(
        listed: T[], complete: boolean, read: (item: T) => Promise<RawOpening>,
    ): Promise<BoardResult> => {
        const isKnown = (item: T) => options.knownIds?.has(`${board.slug}-${item.id}`) ?? false;
        const fresh = listed.filter((item) => !isKnown(item));
        const batch = fresh.slice(0, MAX_DETAILS_PER_SYNC);
        let lastError: unknown;
        const details = await mapLimit(batch, DETAIL_CONCURRENCY, async (item) => {
            try {
                return await read(item);
            } catch (error) {
                lastError = error;
                return null;
            }
        });
        const raw = details.filter((item): item is RawOpening => item !== null);
        if (batch.length > 0 && raw.length === 0) throw lastError;
        return finish(raw, complete && raw.length === fresh.length, listed.filter(isKnown).map((item) => `${board.slug}-${item.id}`));
    };

    switch (board.provider) {
        case "greenhouse": {
            const data = await requestJson(`https://boards-api.greenhouse.io/v1/boards/${slug}/jobs?content=true&pay_transparency=true`);
            return finish((data.jobs ?? []).map((job: any): RawOpening => {
                const pay = job.pay_input_ranges?.[0];
                return {
                    id: job.id,
                    title: job.title,
                    department: job.departments?.[0]?.name,
                    url: job.absolute_url,
                    locations: [job.location?.name],
                    // Greenhouse double-encodes the HTML it returns.
                    description: htmlToText(decodeEntities(job.content ?? "")),
                    salaryText: pay?.min_cents ? money(pay.min_cents / 100, pay.max_cents / 100, pay.currency_type) : null,
                    publishedAt: job.first_published ?? job.updated_at,
                };
            }));
        }
        case "ashby": {
            const data = await requestJson(`https://api.ashbyhq.com/posting-api/job-board/${slug}?includeCompensation=true`);
            return finish((data.jobs ?? []).filter((job: any) => job.isListed !== false).map((job: any): RawOpening => ({
                id: job.id,
                title: job.title,
                department: job.department,
                employmentType: job.employmentType?.replace(/([a-z])([A-Z])/g, "$1 $2"),
                url: job.jobUrl,
                applyUrl: job.applyUrl,
                locations: [job.location, ...(job.secondaryLocations ?? []).map((place: any) => place.location), job.address?.postalAddress?.addressCountry],
                remote: job.isRemote === true,
                workMode: job.workplaceType,
                description: job.descriptionPlain ?? htmlToText(job.descriptionHtml ?? ""),
                salaryText: job.compensation?.compensationTierSummary,
                publishedAt: job.publishedAt,
            })));
        }
        case "lever": {
            const data = await requestJson(`https://api.lever.co/v0/postings/${slug}?mode=json`);
            return finish((Array.isArray(data) ? data : []).map((job: any): RawOpening => {
                const pay = job.salaryRange;
                const lists = (job.lists ?? []).map((list: any) => `${list.text}\n${htmlToText(list.content ?? "")}`);
                return {
                    id: job.id,
                    title: job.text,
                    department: job.categories?.department ?? job.categories?.team,
                    employmentType: job.categories?.commitment,
                    url: job.hostedUrl,
                    applyUrl: job.applyUrl,
                    locations: [job.categories?.location, ...(job.categories?.allLocations ?? [])],
                    remote: job.workplaceType === "remote",
                    workMode: job.workplaceType,
                    // Some postings only have the HTML version.
                    description: [job.descriptionPlain || htmlToText(job.description ?? ""), ...lists, job.additionalPlain || htmlToText(job.additional ?? "")].filter(Boolean).join("\n\n"),
                    salaryText: pay?.min && pay?.max ? money(pay.min, pay.max, pay.currency ?? "", pay.interval ? ` (${pay.interval.replace(/-/g, " ")})` : "") : null,
                    publishedAt: job.createdAt,
                };
            }));
        }
        case "workday": {
            // Workday sites list tens of thousands of jobs worldwide, so only
            // the ones that mention India are collected.
            const api = `https://${board.host}/wday/cxs/${slug}/${encodeURIComponent(board.site ?? "")}`;
            const paths: string[] = [];
            let total = 0;
            for (let page = 0; page < WORKDAY_MAX_PAGES; page++) {
                const data = await requestJson(`${api}/jobs`, {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ appliedFacets: {}, limit: WORKDAY_PAGE_SIZE, offset: page * WORKDAY_PAGE_SIZE, searchText: "India" }),
                });
                if (page === 0) total = data.total ?? 0;
                const postings: any[] = data.jobPostings ?? [];
                paths.push(...postings.map((posting) => posting.externalPath).filter((path) => typeof path === "string" && path.startsWith("/job/")));
                if (postings.length < WORKDAY_PAGE_SIZE) break;
            }
            const result = await withDetails(
                paths.map((path) => ({ id: path.split("/").pop()!, path })),
                total <= WORKDAY_MAX_PAGES * WORKDAY_PAGE_SIZE,
                async ({ id, path }) => {
                    const info = (await requestJson(`${api}${path}`)).jobPostingInfo;
                    return {
                        id,
                        title: info.title,
                        employmentType: info.timeType,
                        url: info.externalUrl ?? `https://${board.host}/${board.site}${path}`,
                        locations: [info.location, ...(info.additionalLocations ?? []), info.country?.descriptor],
                        workMode: info.remoteType,
                        description: htmlToText(info.jobDescription ?? ""),
                        publishedAt: info.startDate,
                    };
                },
            );
            result.openings = result.openings.filter((opening) => opening.isIndia);
            return result;
        }
        case "smartrecruiters": {
            const api = `https://api.smartrecruiters.com/v1/companies/${slug}/postings`;
            const { items, complete } = await readPages(100, 10, async (offset) => {
                const data = await requestJson(`${api}?country=in&limit=100&offset=${offset}`);
                return { items: data.content ?? [], total: data.totalFound };
            });
            return withDetails(items, complete, async (listed: any) => {
                const job = await requestJson(`${api}/${encodeURIComponent(listed.id)}`);
                const sections = Object.values<any>(job.jobAd?.sections ?? {}).filter((section) => section?.text);
                return {
                    id: listed.id,
                    title: job.name,
                    department: job.department?.label ?? job.function?.label,
                    employmentType: job.typeOfEmployment?.label,
                    url: job.postingUrl,
                    applyUrl: job.applyUrl,
                    locations: [job.location?.fullLocation ?? job.location?.city, job.location?.country === "in" ? "India" : null],
                    remote: job.location?.remote === true,
                    workMode: job.location?.hybrid ? "hybrid" : null,
                    description: sections.map((section) => `${section.title ?? ""}\n${htmlToText(section.text)}`.trim()).join("\n\n"),
                    publishedAt: job.releasedDate,
                };
            });
        }
        case "oracle": {
            const api = `https://${board.host}/hcmRestApi/resources/latest`;
            const { items, complete } = await readPages(25, 20, async (offset) => {
                const data = await requestJson(
                    `${api}/recruitingCEJobRequisitions?onlyData=true&expand=requisitionList.secondaryLocations`
                    + `&finder=findReqs;siteNumber=${board.site},limit=25,offset=${offset},location=India,locationId=${board.locationId},sortBy=POSTING_DATES_DESC`,
                );
                const page = data.items?.[0];
                return { items: page?.requisitionList ?? [], total: page?.TotalJobsCount };
            });
            return withDetails(items.map((job: any) => ({ id: String(job.Id), job })), complete, async ({ id, job }) => {
                const data = await requestJson(
                    `${api}/recruitingCEJobRequisitionDetails?expand=all&onlyData=true&finder=ById;Id=%22${encodeURIComponent(id)}%22,siteNumber=${board.site}`,
                );
                const detail = data.items?.[0] ?? {};
                return {
                    id,
                    title: detail.Title ?? job.Title,
                    department: detail.Category,
                    employmentType: detail.JobSchedule,
                    url: `https://${board.host}/hcmUI/CandidateExperience/en/sites/${board.site}/job/${encodeURIComponent(id)}`,
                    locations: [job.PrimaryLocation, ...(job.secondaryLocations ?? []).map((place: any) => place.Name)],
                    workMode: detail.WorkplaceType,
                    description: [detail.ExternalDescriptionStr, detail.ExternalResponsibilitiesStr, detail.ExternalQualificationsStr]
                        .filter(Boolean).map((part: string) => htmlToText(part)).join("\n\n"),
                    publishedAt: detail.ExternalPostedStartDate ?? job.PostedDate,
                };
            });
        }
        case "eightfold": {
            const api = `https://${board.host}/api/apply/v2/jobs`;
            const { items, complete } = await readPages(10, 40, async (offset) => {
                const data = await requestJson(`${api}?domain=${board.site}&location=India&num=10&start=${offset}`);
                return { items: data.positions ?? [], total: data.count };
            });
            return withDetails(items, complete, async (listed: any) => {
                const job = await requestJson(`${api}/${listed.id}?domain=${board.site}`);
                return {
                    id: listed.id,
                    title: job.name,
                    department: job.department,
                    url: job.canonicalPositionUrl,
                    locations: job.locations?.length ? job.locations : [job.location],
                    workMode: listed.work_location_option,
                    description: htmlToText(job.job_description ?? ""),
                    publishedAt: typeof job.t_create === "number" ? job.t_create * 1000 : null,
                };
            });
        }
        case "microsoft": {
            const host = "https://apply.careers.microsoft.com";
            const { items, complete } = await readPages(10, 40, async (offset) => {
                const data = await requestJson(`${host}/api/pcsx/search?domain=microsoft.com&query=&location=India&start=${offset}&sort_by=timestamp`);
                return { items: data.data?.positions ?? [], total: data.data?.count };
            }, 400);
            return withDetails(items, complete, async (listed: any) => {
                const job = (await requestJson(`${host}/api/pcsx/position_details?position_id=${listed.id}&domain=microsoft.com&hl=en`)).data;
                return {
                    id: listed.id,
                    title: listed.name,
                    department: listed.department,
                    url: `${host}${listed.positionUrl}`,
                    locations: listed.locations ?? [],
                    workMode: listed.workLocationOption,
                    description: htmlToText(job?.jobDescription ?? ""),
                    publishedAt: typeof listed.postedTs === "number" ? listed.postedTs * 1000 : null,
                };
            });
        }
        case "amazon": {
            const { items, complete } = await readPages(100, 15, async (offset) => {
                const data = await requestJson(`https://www.amazon.jobs/en/search.json?normalized_country_code%5B%5D=IND&result_limit=100&offset=${offset}&sort=recent`);
                return { items: data.jobs ?? [], total: data.hits };
            });
            return finish(items.map((job: any): RawOpening => ({
                id: job.id_icims,
                title: job.title,
                department: job.job_category,
                employmentType: job.job_schedule_type,
                url: `https://www.amazon.jobs${job.job_path}`,
                applyUrl: job.url_next_step,
                locations: [job.normalized_location ?? job.location, "India"],
                description: [
                    htmlToText(job.description ?? ""),
                    job.basic_qualifications && `Basic qualifications\n${htmlToText(job.basic_qualifications)}`,
                    job.preferred_qualifications && `Preferred qualifications\n${htmlToText(job.preferred_qualifications)}`,
                ].filter(Boolean).join("\n\n"),
                publishedAt: job.posted_date ? `${job.posted_date} UTC` : null,
            })), complete);
        }
        case "google": {
            const base = "https://www.google.com/about/careers/applications/jobs/results/";
            const { items, complete } = await readPages(20, 25, async (offset) => {
                const html = await requestText(`${base}?location=India&page=${offset / 20 + 1}`);
                const found = html.match(/AF_initDataCallback\(\{key: 'ds:1'[\s\S]*?data:([\s\S]*?), sideChannel: \{\}\}\);/);
                if (!found) throw new Error("The Google careers page no longer contains the expected data");
                const data = JSON.parse(found[1]!);
                return { items: data[0] ?? [], total: data[2] };
            }, 300);
            return finish(items.map((job: any): RawOpening => ({
                id: job[0],
                title: job[1],
                company: job[7],
                url: `${base}${job[0]}`,
                applyUrl: job[2],
                locations: (job[9] ?? []).map((place: any) => place[0]),
                description: [job[10]?.[1], job[3]?.[1] && `<h3>Responsibilities</h3>${job[3][1]}`, job[4]?.[1]]
                    .filter(Boolean).map((part: string) => htmlToText(part)).join("\n\n"),
                publishedAt: Array.isArray(job[12]) ? job[12][0] * 1000 : null,
            })), complete);
        }
        case "apple": {
            const site = "https://jobs.apple.com/en-in";
            const readState = async (url: string): Promise<any> => {
                const found = (await requestText(url)).match(/__staticRouterHydrationData = JSON\.parse\(("(?:[^"\\]|\\.)*")\)/);
                if (!found) throw new Error("The Apple careers page no longer contains the expected data");
                return JSON.parse(JSON.parse(found[1]!)).loaderData;
            };
            const { items, complete } = await readPages(20, 20, async (offset) => {
                const search = (await readState(`${site}/search?location=india-INDC&sort=newest&page=${offset / 20 + 1}`)).search;
                return { items: search?.searchResults ?? [], total: search?.totalRecords };
            }, 300);
            return withDetails(items, complete, async (listed: any) => {
                const url = `${site}/details/${listed.positionId}/${listed.transformedPostingTitle}`;
                const job = (await readState(url).catch(() => null))?.jobDetails?.jobsData ?? {};
                return {
                    id: listed.id,
                    title: listed.postingTitle,
                    department: listed.team?.teamName,
                    url,
                    locations: (listed.locations ?? []).flatMap((place: any) => [[...new Set([place.name, place.countryName].filter(Boolean))].join(", ")]),
                    remote: listed.homeOffice === true,
                    description: [job.jobSummary ?? listed.jobSummary, job.description, job.responsibilities, job.minimumQualifications, job.preferredQualifications]
                        .filter((part): part is string => typeof part === "string" && part.length > 0).map(htmlToText).join("\n\n"),
                    publishedAt: listed.postDateInGMT,
                };
            });
        }
        case "arbeitnow": {
            const data = await requestJson("https://www.arbeitnow.com/api/job-board-api");
            return finish((data.data ?? []).map((job: any): RawOpening => ({
                id: job.slug,
                title: job.title,
                company: job.company_name,
                employmentType: job.job_types?.[0],
                url: job.url,
                // Arbeitnow is a German board: its remote jobs are remote within Germany.
                locations: [job.location || "Germany", job.remote ? "Remote (Germany)" : null],
                remote: job.remote === true,
                description: htmlToText(job.description ?? ""),
                publishedAt: typeof job.created_at === "number" ? job.created_at * 1000 : null,
            })), false);
        }
        case "remoteok": {
            const data = await requestJson("https://remoteok.com/api");
            return finish((Array.isArray(data) ? data : []).filter((job: any) => job.id && job.position).map((job: any): RawOpening => ({
                id: job.id,
                title: job.position,
                company: job.company,
                url: job.url,
                applyUrl: job.apply_url,
                locations: [job.location || "Remote"],
                remote: true,
                description: htmlToText(job.description ?? ""),
                salaryText: job.salary_min && job.salary_max ? money(job.salary_min, job.salary_max, "USD") : null,
                publishedAt: job.date,
            })), false);
        }
    }
}
