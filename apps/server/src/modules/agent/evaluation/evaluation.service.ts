import matchingService, { unknownTitleStack } from "./matching.service.js";
import scoringService from "./scoring.service.js";

import type {
    AgentJob,
} from "../agent.types.js";

import type {
    EvaluationResult,
    JobEvaluation,
    JobScorecard,
    RankedJobMatch,
    LoopCriteriaInput,
} from "./evaluation.types.js";

import { buildCandidateFit, canReach, classifySeniority, findSkillGap, findUnsuitable, roleFitScore, type UnsuitableReason } from "../../matching/job-suitability.js";
import type { CandidateContext } from "../candidate/candidate.types.js";

/** A job named after technologies that the candidate does not know. */
const UNKNOWN_STACK_PENALTY = 15;
/** Up to this many years, jobs that are explicitly for beginners come first. */
const BEGINNER_YEARS = 1;
const BEGINNER_BONUS = 5;

class EvaluationService {
    /**
     * Legacy evaluation method for agent workflow nodes and backward compatibility.
     */
    async evaluate(
        query: string,
        jobs: AgentJob[],
        candidateSkills: string[] = [],
    ): Promise<EvaluationResult> {
        const queryTerms = query
            .toLowerCase()
            .split(/\s+/)
            .filter(Boolean);

        const evaluations: JobEvaluation[] = [];
        const selectedJobIds: string[] = [];

        for (const job of jobs) {
            const matchesTerms =
                await matchingService.match(
                    query,
                    job.title,
                    job.company,
                );

            let score =
                await scoringService.score(
                    matchesTerms.length,
                    queryTerms.length,
                );

            // Boost score if job matches candidate's extracted resume skills
            const jobText = `${job.title} ${job.company} ${job.description || ""} ${job.location || ""}`.toLowerCase();
            const matchedSkills = candidateSkills.filter((s) => {
                if (!s || s.length < 2) return false;
                const lowerSkill = s.toLowerCase();
                return jobText.includes(lowerSkill);
            });

            if (matchedSkills.length > 0) {
                score = Math.min(100, score + matchedSkills.length * 15);
            }

            const reason =
                score >= 35
                    ? `Strong match with terms: ${matchesTerms.join(", ")}${
                          matchedSkills.length
                              ? ` (Matched resume skills: ${matchedSkills.slice(0, 5).join(", ")})`
                              : ""
                      }`
                    : "Weak match with query terms.";

            evaluations.push({
                jobId: job.id,
                score,
                matchesTerms,
                reason,
            });

            if (score >= 35) {
                selectedJobIds.push(job.id);
            }
        }

        return {
            evaluations: evaluations,
            selectedJobIds,
        };
    }

    /**
     * Real, multi-dimensional candidate evaluation for a specific job.
     * Evaluates skills, experience, education, location, and role preferences.
     */
    evaluateCandidateForJob(
        candidateContext: CandidateContext,
        job: {
            id?: string;
            title: string;
            company: string;
            description?: string | null;
            location: string;
            workMode?: string | null;
            url?: string;
            salaryRange?: string | null;
            createdAt?: Date;
            allLocations?: string | null;
            publishedAt?: Date | string | null;
        },
        loopCriteria?: LoopCriteriaInput,
        ignore: readonly UnsuitableReason[] = [],
    ): JobScorecard {
        const jobText = `${job.title} ${job.company} ${job.description || ""} ${job.location || ""}`.trim();

        // 1. Extract candidate skills from context
        const candidateSkills: string[] = [];
        if (Array.isArray(candidateContext.skills)) {
            for (const s of candidateContext.skills) {
                if (typeof s === "string") {
                    candidateSkills.push(s);
                } else if (s && typeof s.name === "string") {
                    candidateSkills.push(s.name);
                }
            }
        }
        // 2. Skills Match (40% weight)
        const skillRes = matchingService.matchSkills(candidateSkills, jobText);
        // One shared keyword in a posting that names one skill is weak evidence, not a perfect match.
        const evidence = Math.min(1, (skillRes.matchedSkills.length + skillRes.missingSkills.length) / 4);
        skillRes.score = Math.round(skillRes.score * evidence + 50 * (1 - evidence));

        // 3. Experience Match (20% weight)
        const expRes = matchingService.matchExperience(
            candidateContext.yearsOfExperience,
            job.description ?? "",
            candidateContext.currentTitle,
            job.title,
        );

        // 4. Education Match (10% weight)
        const eduRes = matchingService.matchEducation(
            candidateContext.educations || [],
            jobText,
        );

        // 5. Location Match (15% weight)
        const fit = buildCandidateFit(candidateContext, loopCriteria?.targetJobTitles ?? []);
        const locRes = canReach(fit, job)
            ? matchingService.matchLocation(
                candidateContext.city || candidateContext.country,
                [...(loopCriteria?.targetLocations ?? []), ...(candidateContext.preferredLocations ?? [])],
                loopCriteria?.remotePreference || candidateContext.workMode,
                job.location,
                job.workMode,
            )
            : { score: 20, reason: `Location (${job.location}) is not open to candidates in ${fit.country}` };

        // 6. Role / Title Match (15% weight)
        const roleScore = roleFitScore(fit, job.title);
        const roleRes = {
            score: roleScore,
            reason: roleScore >= 90
                ? `The role matches what you are looking for (${fit.targetTitles.join(", ")})`
                : roleScore >= 50 ? "The role is related to what you are looking for" : "The role is in a different field",
        };

        // 7. Calculate overall weighted score (0 - 100)
        const rawScore = (
            skillRes.score * 0.40 +
            expRes.score * 0.20 +
            locRes.score * 0.15 +
            roleRes.score * 0.15 +
            eduRes.score * 0.10
        );

        const unknownStack = unknownTitleStack(job.title, candidateSkills);
        const forBeginners = fit.years !== null && fit.years <= BEGINNER_YEARS && ["intern", "entry"].includes(classifySeniority(job.title).level ?? "");
        const adjusted = rawScore - (unknownStack.length > 0 ? UNKNOWN_STACK_PENALTY : 0) + (forBeginners ? BEGINNER_BONUS : 0);

        let matchScore = Math.max(0, Math.min(100, Math.round(adjusted)));

        // A job in another field, out of reach, or far above the candidate's level
        // is not a match, however many keywords it shares with the resume.
        const unsuitable = findUnsuitable(fit, job, ignore)
            ?? (ignore.includes("skills") ? null : findSkillGap(fit, job.title, skillRes.matchedSkills.length, skillRes.missingSkills.length));
        if (unsuitable) matchScore = Math.min(45, matchScore);

        // 8. Infer company tier
        const companyTier = (job as { companyTier?: JobScorecard["companyTier"] }).companyTier;

        // 9. Collect transparent reasons
        const reasons: string[] = [];
        if (unsuitable) reasons.push(unsuitable.message);
        if (unknownStack.length > 0) reasons.push(`It is a ${unknownStack.join(" and ")} role, which is not among your skills`);
        if (forBeginners) reasons.push("It is meant for candidates at the start of their career");
        if (skillRes.reason) reasons.push(skillRes.reason);
        if (expRes.reason) reasons.push(expRes.reason);
        if (locRes.reason) reasons.push(locRes.reason);
        if (roleRes.reason) reasons.push(roleRes.reason);
        if (companyTier === "S" || companyTier === "A") {
            reasons.push(`High priority employer tier: ${companyTier}-Tier (${job.company})`);
        }

        return {
            matchScore,
            matchedSkills: skillRes.matchedSkills,
            missingSkills: skillRes.missingSkills,
            skillScore: skillRes.score,
            experienceScore: expRes.score,
            educationScore: eduRes.score,
            locationScore: locRes.score,
            preferenceScore: roleRes.score,
            companyTier,
            unsuitable: unsuitable ?? undefined,
            rank: 1, // Will be assigned during ranking
            reasons,
            breakdown: {
                skills: skillRes.score,
                experience: expRes.score,
                education: eduRes.score,
                location: locRes.score,
                rolePreferences: roleRes.score,
            },
        };
    }

    /**
     * Match and rank a list of jobs according to the loop's criteria.
     */
    matchAndRankJobs<T extends {
        id?: string;
        title: string;
        company: string;
        description?: string | null;
        location: string;
        workMode?: string | null;
        url?: string;
        createdAt?: Date;
    }>(
        candidateContext: CandidateContext,
        jobs: T[],
        loopCriteria?: LoopCriteriaInput,
    ): RankedJobMatch<T>[] {
        if (!jobs || jobs.length === 0) return [];

        const evaluatedList = jobs.map((job) => {
            const scorecard = this.evaluateCandidateForJob(candidateContext, job, loopCriteria);
            return {
                job,
                scorecard,
                matchScore: scorecard.matchScore,
                rank: 1,
            };
        });

        // Ranking strategy
        const strategy = (loopCriteria?.priorityStrategy || "MNC_FIRST").toUpperCase();
        const tierWeights: Record<string, number> = { S: 4, A: 3, B: 2, C: 1 };

        evaluatedList.sort((a, b) => {
            const tierA = a.scorecard.companyTier ? tierWeights[a.scorecard.companyTier] || 1 : 1;
            const tierB = b.scorecard.companyTier ? tierWeights[b.scorecard.companyTier] || 1 : 1;

            if (strategy === "MNC_FIRST") {
                // Tier first, then matchScore
                if (tierA !== tierB) return tierB - tierA;
                return b.matchScore - a.matchScore;
            }

            if (strategy === "RECENT_FIRST") {
                const dateA = a.job.createdAt ? new Date(a.job.createdAt).getTime() : 0;
                const dateB = b.job.createdAt ? new Date(b.job.createdAt).getTime() : 0;
                if (dateA !== dateB) return dateB - dateA;
                return b.matchScore - a.matchScore;
            }

            // Default: MATCH_SCORE_FIRST
            if (b.matchScore !== a.matchScore) {
                return b.matchScore - a.matchScore;
            }
            return tierB - tierA;
        });

        // Assign 1-based ranks
        return evaluatedList.map((item, index) => {
            const rank = index + 1;
            item.rank = rank;
            item.scorecard.rank = rank;
            return item;
        });
    }
}

export default new EvaluationService();

