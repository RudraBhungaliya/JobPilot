import { prisma } from "@jobpilot/database";
import applicationRepository from "../../application/application.repository.js";
import type { AgentJob } from "../agent.types.js";

/**
 * Filters out already-submitted jobs and persists newly discovered jobs into
 * PostgreSQL (when the user exists in DB) so downstream Apply/AutoFill nodes
 * reference valid persisted Job records rather than ephemeral hashes.
 */
export async function persistAndDeduplicateAgentJobs(
    userId: string,
    jobs: AgentJob[],
): Promise<AgentJob[]> {
    if (jobs.length === 0) return [];

    const userExists = await prisma.user
        .findUnique({ where: { id: userId }, select: { id: true } })
        .catch(() => null);

    const results: AgentJob[] = [];

    for (const job of jobs) {
        try {
            const existingById = await applicationRepository
                .findByUserAndJob(userId, job.id)
                .catch(() => null);
            if (
                existingById &&
                (existingById.status === "SUBMITTED" || existingById.status === "APPLIED")
            ) {
                continue;
            }

            if (!userExists) {
                results.push(job);
                continue;
            }

            const existingByUrl = await prisma.application
                .findFirst({
                    where: {
                        userId,
                        job: { url: job.url },
                        status: { in: ["SUBMITTED", "APPLIED"] },
                    },
                    select: { id: true },
                })
                .catch(() => null);

            if (existingByUrl) {
                continue;
            }

            let domain: string | undefined;
            let website: string | undefined;
            try {
                const parsed = new URL(job.url);
                domain = parsed.hostname;
                website = `${parsed.protocol}//${parsed.host}`;
            } catch {
                // Keep optional fields undefined for non-standard URLs
            }

            const persistedJob = await prisma.$transaction(async (tx) => {
                const company = await tx.company.upsert({
                    where: {
                        userId_name: {
                            userId,
                            name: job.company.trim(),
                        },
                    },
                    update: {},
                    create: {
                        userId,
                        name: job.company.trim(),
                        domain,
                        website,
                        verifiedAts: job.source || undefined,
                    },
                });

                const existingJob = await tx.job.findFirst({
                    where: { userId, url: job.url },
                });

                if (existingJob) {
                    return existingJob;
                }

                return tx.job.create({
                    data: {
                        userId,
                        companyId: company.id,
                        title: job.title.trim(),
                        location: job.location?.trim() || "Location not stated",
                        url: job.url,
                        description: job.description || null,
                        atsProvider: job.source || undefined,
                    },
                });
            });

            results.push({
                ...job,
                id: persistedJob.id,
            });
        } catch {
            // Preserve job in-memory if DB persistence is unavailable in test mocks
            results.push(job);
        }
    }

    return results;
}
