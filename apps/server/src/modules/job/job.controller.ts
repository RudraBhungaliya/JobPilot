import type { Request, Response } from "express";

import jobService from "./job.service.js";
import {
    createJobSchema,
    updateJobSchema,
} from "./job.validators.js";
import { getEnv } from "../../config/env.js";
import type { CandidateContext } from "../agent/candidate/candidate.types.js";
import jobMatchingService from "../matching/job-matching.service.js";
import { MIN_LISTED_SCORE, buildCandidateFit, findUnsuitable, vacancyKey, type UnsuitableReason } from "../matching/job-suitability.js";
import type { OpeningSummary } from "../sources/job-opening.repository.js";
import liveAtsService, { AUTO_APPLY_SOURCES, EMPLOYER_SOURCES } from "../sources/live-ats.service.js";
import { verifyAccessToken } from "../auth/auth.tokens.js";
import { TheJobsApiSource } from "../sources/thejobsapi.source.js";
import jsearchSource from "../sources/jsearch.source.js";
import logger from "../../core/logger/logger.js";
import crawlerService from "../crawler/crawler.service.js";
import { crawlSchema } from "../crawler/crawler.validators.js";
import { prisma } from "@jobpilot/database";

class JobController {
    /**
     * Searches the stored openings. Without a location it returns the ones a
     * candidate in India can take; pass location=ALL to search everywhere.
     *
     * A signed-in candidate sees only jobs that fit their profile. Searching for
     * a role or a place overrides that part of the profile, and relevant=false
     * shows everything.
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

            const filtered = candidate !== null && req.query.relevant !== "false";
            const fit = candidate ? buildCandidateFit(candidate) : null;
            const ignore: UnsuitableReason[] = [...(keyword ? ["role", "skills"] as const : []), ...(requested ? ["location"] as const : [])];
            let hiddenCount = 0;
            const accept = filtered && fit
                ? (opening: OpeningSummary) => {
                    const suitable = findUnsuitable(fit, opening, ignore) === null;
                    if (!suitable) hiddenCount++;
                    return suitable;
                }
                : undefined;

            const [stored, external] = await Promise.all([
                liveAtsService.searchSources(EMPLOYER_SOURCES, input, filtered ? 1_500 : 200, accept),
                keyword && !filtered ? jsearchSource.search(input) : Promise.resolve([]),
            ]);
            const jobs = [...new Map([...external, ...stored].map((job) => [job.url.replace(/\/$/, "").toLowerCase(), job])).values()];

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
            }

            const minimum = getEnv().MIN_QUEUE_MATCH_SCORE;
            const data = ranked.slice(0, 200).map(({ job, match }) => ({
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

            return res.status(200).json({ success: true, count: data.length, filtered, hiddenCount, data });
        } catch (error) {
            logger.error("Job search failed", { error: error instanceof Error ? error.message : String(error) });
            return res.status(503).json({ success: false, count: 0, data: [], message: "Job search is temporarily unavailable. Please try again." });
        }
    }

    /** How many openings are stored and how fresh each source is. */
    async sourceStatus(_req: Request, res: Response) {
        const [open, india, boards] = await Promise.all([
            prisma.jobOpening.count({ where: { closedAt: null } }),
            prisma.jobOpening.count({ where: { closedAt: null, indiaCompatible: true } }),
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
