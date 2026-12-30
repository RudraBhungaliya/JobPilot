import type { Request, Response } from "express";

import { isPublicUrl } from "../../core/net/public-url.js";
import jobService from "./job.service.js";
import {
    createJobSchema,
    updateJobSchema,
} from "./job.validators.js";
import { getEnv } from "../../config/env.js";
import type { CandidateContext } from "../agent/candidate/candidate.types.js";
import jobMatchingService from "../matching/job-matching.service.js";
import { MIN_LISTED_SCORE, buildCandidateFit, diversify, findUnsuitable, isTechnicalRole, vacancyKey, type UnsuitableReason } from "../matching/job-suitability.js";
import { employerCategory, type EmployerCategory, type OpeningSummary } from "../sources/job-opening.repository.js";
import liveAtsService, { AUTO_APPLY_SOURCES, EMPLOYER_SOURCES } from "../sources/live-ats.service.js";
import { verifyAccessToken } from "../auth/auth.tokens.js";
import { TheJobsApiSource } from "../sources/thejobsapi.source.js";
import logger from "../../core/logger/logger.js";
import { Recent } from "../../core/recent.js";
import type { SourceJob } from "../sources/source.types.js";
import crawlerService from "../crawler/crawler.service.js";
import { crawlSchema } from "../crawler/crawler.validators.js";
import { prisma } from "@jobpilot/database";

const CATEGORIES: EmployerCategory[] = ["TIER_1_MNC", "TIER_2_UNICORN", "REMOTE"];

type Match = ReturnType<typeof jobMatchingService.matchJob>;
interface Ranking {
    ranked: Array<{ job: SourceJob; match: Match | null }>;
    storedCount: number;
    jobCount: number;
    everyMatch: number;
    large: number;
    medium: number;
    inCategory: number;
    totalOpen: number;
    hiddenCount: number;
    technicalCount: number;
}

/** Scoring every job for a profile takes long, and each page and filter of a search needs the same list. */
const rankings = new Recent<Ranking>(60_000, 50);

class JobController {
    /**
     * Searches the stored openings. Without a location it returns the ones a
     * candidate in India can take; pass location=ALL to search everywhere.
     *
     * A signed-in candidate sees only jobs that fit their profile. Searching for
     * a role or a place overrides that part of the profile, and relevant=false
     * shows everything. `total` counts every match, and `page` and `limit` choose
     * which of them are returned.
     */
    async liveJobs(req: Request, res: Response) {
        const text = (name: string) => (typeof req.query[name] === "string" ? (req.query[name] as string).trim() : "");
        const keyword = text("keyword").slice(0, 200);
        const requested = (text("city") || text("location")).slice(0, 100);
        const everywhere = /^(all|anywhere|worldwide)$/i.test(requested);
        const input = {
            keyword,
            location: requested && !everywhere ? requested : undefined,
            remote: req.query.remoteOnly === "true" ? true : undefined,
            indiaOnly: !requested,
        };
        const category = CATEGORIES.find((name) => name === text("category"));
        const whole = (name: string, fallback: number, most: number) => Math.min(Math.max(Math.trunc(Number(text(name))) || fallback, 1), most);
        const page = whole("page", 1, 10_000);
        const pageSize = whole("limit", 40, 200);
        const offset = (page - 1) * pageSize;

        try {
            let candidate: CandidateContext | null = null;
            let reason = "Sign in and complete your profile to see match scores.";
            if (req.user?.id) {
                try {
                    candidate = await jobMatchingService.getRealCandidateContext(req.user.id);
                } catch (error) {
                    reason = error instanceof Error ? error.message : reason;
                }
            }

            const relevant = req.query.relevant !== "false";
            const filtered = candidate !== null && relevant;
            const fit = candidate ? buildCandidateFit(candidate) : null;
            const ignore: UnsuitableReason[] = [...(keyword ? ["role", "skills"] as const : []), ...(requested ? ["location"] as const : [])];
            const rank = async (): Promise<Ranking> => {
                let hiddenCount = 0;
                let technicalCount = 0;
                const accept = filtered && fit
                    ? (opening: OpeningSummary) => {
                        const suitable = findUnsuitable(fit, opening, ignore) === null;
                        if (!suitable) hiddenCount++;
                        return suitable;
                    }
                    // Nobody's profile to compare with: only technical jobs, unless everything is asked for.
                    : relevant && !keyword ? (opening: OpeningSummary) => isTechnicalRole(opening.title) && ++technicalCount > 0 : undefined;
                // Without a profile there is no score to sort by, so only the requested page is read.
                const needed = !accept ? pageSize : filtered || category ? 5_000 : offset + pageSize;

                // Jobs that need checking are read together, so the total and every page come from the same list.
                const countStored = (name?: EmployerCategory) => (accept ? 0 : liveAtsService.countSources(EMPLOYER_SOURCES, { ...input, category: name }));
                const [stored, everyMatch, large, medium, inCategory, totalOpen] = await Promise.all([
                    liveAtsService.searchSources(EMPLOYER_SOURCES, accept ? input : { ...input, category, offset }, needed, accept),
                    countStored(), countStored("TIER_1_MNC"), countStored("TIER_2_UNICORN"), category === "REMOTE" ? countStored(category) : 0,
                    liveAtsService.countSources(EMPLOYER_SOURCES, { keyword: "" }),
                ]);
                const jobs = [...new Map(stored.map((job) => [job.url.replace(/\/$/, "").toLowerCase(), job])).values()];

                let ranked = jobs.map((job) => ({
                    job,
                    match: candidate ? jobMatchingService.matchJob(candidate, { ...job, location: job.location ?? "" }, undefined, ignore) : null,
                }));
                if (filtered) {
                    const seen = new Set<string>();
                    ranked = ranked
                        .filter(({ match }) => match && !match.unsuitable && (keyword || match.matchScore >= MIN_LISTED_SCORE))
                        .sort((a, b) => b.match!.matchScore - a.match!.matchScore)
                        .filter(({ job }) => {
                            const key = vacancyKey(job);
                            return seen.has(key) ? false : seen.add(key);
                        });
                    hiddenCount += jobs.length - ranked.length;
                    ranked = diversify(ranked, ({ match }) => match!.matchScore, ({ job }) => job.company);
                }
                return { ranked, storedCount: stored.length, jobCount: jobs.length, everyMatch, large, medium, inCategory, totalOpen, hiddenCount, technicalCount };
            };
            // The profile is part of the key, so a changed profile is scored again at once.
            const { storedCount, jobCount, everyMatch, large, medium, inCategory, totalOpen, hiddenCount, technicalCount, ...found } = filtered
                ? await rankings.get(JSON.stringify([req.user.id, candidate, input]), rank)
                : await rank();
            let { ranked } = found;
            const accept = relevant && (filtered || !keyword);
            const categoryOf = (job: SourceJob) => employerCategory({ source: job.source, company: job.company, isRemote: job.isRemote ?? false });
            let categories = { TIER_1_MNC: large, TIER_2_UNICORN: medium, REMOTE: everyMatch - large - medium };
            let total = (category === "TIER_1_MNC" ? large : category === "TIER_2_UNICORN" ? medium : category ? inCategory : everyMatch) + jobCount - storedCount;
            if (accept) {
                const inTier = (name: EmployerCategory) => ranked.filter(({ job }) => categoryOf(job) === name).length;
                categories = { TIER_1_MNC: inTier("TIER_1_MNC"), TIER_2_UNICORN: inTier("TIER_2_UNICORN"), REMOTE: inTier("REMOTE") };
                // Remote jobs of large employers belong to both filters.
                if (category) ranked = ranked.filter(({ job }) => (category === "REMOTE" ? job.isRemote : categoryOf(job) === category));
                total = filtered || category ? ranked.length : technicalCount;
            }

            const minimum = getEnv().MIN_QUEUE_MATCH_SCORE;
            const data = (accept ? ranked.slice(offset, offset + pageSize) : ranked).map(({ job, match }) => ({
                id: job.externalId,
                title: job.title,
                company: job.company,
                location: job.location,
                source: job.source,
                sourceUrl: job.url,
                applicationUrl: job.applyUrl ?? job.url,
                url: job.url,
                description: job.description,
                department: job.department ?? null,
                employmentType: job.employmentType ?? null,
                workMode: job.workMode ?? null,
                isRemote: job.isRemote ?? /remote/i.test(job.workMode ?? job.location ?? ""),
                category: categoryOf(job),
                salaryRange: job.salaryText ?? null,
                publishedAt: job.publishedAt ?? null,
                tags: job.skills ?? [],
                matchScore: match?.matchScore ?? null,
                matchedSkills: match?.matchedSkills ?? [],
                missingSkills: match?.missingSkills ?? [],
                unsuitableReason: match?.unsuitable?.message ?? null,
                // The queue checks this again, together with the employer's board.
                autoApply: AUTO_APPLY_SOURCES.includes(job.source) && (match === null || (!match.unsuitable && match.matchScore >= minimum)),
                evaluationStatus: match ? "available" : "unavailable",
                evaluationReason: match ? undefined : reason,
            }));

            return res.status(200).json({ success: true, count: data.length, total, totalOpen, categories, page, pageSize, hasMore: offset + data.length < total, filtered, hiddenCount, data });
        } catch (error) {
            logger.error("Job search failed", { error: error instanceof Error ? error.message : String(error) });
            return res.status(503).json({ success: false, count: 0, total: 0, data: [], message: "Job search is temporarily unavailable. Please try again." });
        }
    }

    /** How many openings are stored and how fresh each source is. */
    async sourceStatus(_req: Request, res: Response) {
        const [open, india, boards] = await Promise.all([
            liveAtsService.countSources(EMPLOYER_SOURCES, { keyword: "" }),
            liveAtsService.countSources(EMPLOYER_SOURCES, { keyword: "", indiaOnly: true }),
            prisma.jobBoard.findMany({
                orderBy: { company: "asc" },
                select: { key: true, source: true, company: true, openingCount: true, lastSyncedAt: true, failures: true },
            }),
        ]);
        return res.status(200).json({ success: true, data: { open, india, boards } });
    }

    async discover(req: Request, res: Response) {
        const keyword = typeof req.query.keyword === "string" ? req.query.keyword.slice(0, 200) : "";
        const location = typeof req.query.location === "string" ? req.query.location.slice(0, 100) : undefined;
        const input = { keyword, location, remote: req.query.remote === "true" ? true : undefined };
        if (req.query.source === "thejobsapi-demo" || req.query.source === "thejobsapi") {
            let key: string | null = null;
            if (req.query.source === "thejobsapi") {
                const env = getEnv();
                // Development auth also accepts x-user-id. Only a signed token may spend credits.
                const token = req.headers.authorization?.match(/^Bearer (\S+)$/)?.[1];
                let userId: string | undefined;
                try {
                    userId = token ? verifyAccessToken(token).userId : undefined;
                } catch {
                    return res.status(401).json({ success: false, message: "Invalid access token." });
                }
                if (!userId || userId !== env.THEJOBSAPI_USER_ID) {
                    return res.status(403).json({ success: false, message: "Account search is not enabled for this user." });
                }
                key = env.THEJOBSAPI_KEY ?? "";
            }
            const data = await new TheJobsApiSource(key).search(input);
            return res.set("Cache-Control", "private, no-store").status(200).json({ success: true, count: data.length, data });
        }
        const data = await liveAtsService.searchSources(undefined, input, 200);
        return res.status(200).json({ success: true, count: data.length, data });
    }

    async ingest(req: Request, res: Response) {
        const { url: inputUrl } = crawlSchema.parse({ url: req.body?.url });
        const url = new URL(inputUrl!);
        if (url.protocol !== "https:") return res.status(400).json({ success: false, message: "Only HTTPS job URLs can be ingested." });
        const [job] = await crawlerService.crawl({ url: url.toString() });
        if (!job?.title?.trim() || !job.company?.trim() || !job.location?.trim() || !job.url) {
            return res.status(422).json({ success: false, message: "The source did not provide the required job title, company, location, and URL." });
        }
        const atsProvider = job.platform === "GREENHOUSE" ? "Greenhouse" : job.platform === "LEVER" ? "Lever" : job.platform === "ASHBY" ? "Ashby" : job.platform === "WORKDAY" ? "Workday" : undefined;
        const result = await prisma.$transaction(async (tx) => {
            const company = await tx.company.upsert({
                where: { userId_name: { userId: req.user.id, name: job.company } },
                update: {},
                create: {
                    userId: req.user.id,
                    name: job.company,
                    website: `${url.protocol}//${url.host}`,
                    domain: url.hostname,
                    verifiedAts: atsProvider,
                },
            });
            const existing = await tx.job.findFirst({ where: { userId: req.user.id, url: job.url }, include: { company: true } });
            if (existing) return { job: existing, created: false };
            const saved = await tx.job.create({
                data: {
                    userId: req.user.id,
                    companyId: company.id,
                    title: job.title,
                    location: job.location,
                    url: job.url,
                    description: job.description || null,
                    atsProvider,
                },
                include: { company: true },
            });
            return { job: saved, created: true };
        });
        return res.status(result.created ? 201 : 200).json({ success: true, data: result.job, created: result.created });
    }

    async create(
        req: Request,
        res: Response,
    ) {
        const data = createJobSchema.parse(req.body);
        const company = await prisma.company.findFirst({ where: { id: data.companyId, userId: req.user.id }, select: { id: true } });
        if (!company) return res.status(404).json({ success: false, message: "Company not found." });
        // The browser of the server opens this address later.
        if (!(await isPublicUrl(data.url))) return res.status(400).json({ success: false, message: "Enter the public address of the job." });

        const job = await jobService.createJob(
            req.user.id,
            data,
        );

        return res.status(201).json({
            success: true,
            data: job,
        });
    }

    async getAll(
        req: Request,
        res: Response,
    ) {
        const jobs = await jobService.getJobs(req.user.id);

        return res.status(200).json({
            success: true,
            data: jobs,
        });
    }

    async getOne(
        req: Request,
        res: Response,
    ) {
        const id = Array.isArray(req.params.id)
            ? req.params.id[0]
            : req.params.id;

        const job = await jobService.getJob(id);

        if (!job || job.userId !== req.user.id) {
            return res.status(404).json({
                message: "Job not found.",
            });
        }

        return res.status(200).json({
            success: true,
            data: job,
        });
    }

    async update(
        req: Request,
        res: Response,
    ) {
        const id = Array.isArray(req.params.id)
            ? req.params.id[0]
            : req.params.id;

        const existing = await jobService.getJob(id);
        if (!existing || existing.userId !== req.user.id) {
            return res.status(404).json({
                message: "Job not found.",
            });
        }

        const body = updateJobSchema.parse(req.body);

        const job = await jobService.updateJob(
            id,
            body,
        );

        return res.status(200).json({
            success: true,
            data: job,
        });
    }

    async delete(
        req: Request,
        res: Response,
    ) {
        const id = Array.isArray(req.params.id)
            ? req.params.id[0]
            : req.params.id;

        const existing = await jobService.getJob(id);
        if (!existing || existing.userId !== req.user.id) {
            return res.status(404).json({
                message: "Job not found.",
            });
        }

        await jobService.deleteJob(id);

        return res.sendStatus(204);
    }
}

export default new JobController();
