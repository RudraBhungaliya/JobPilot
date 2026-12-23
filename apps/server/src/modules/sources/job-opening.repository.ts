import { prisma, Prisma } from "@jobpilot/database";
import type { CollectedOpening } from "./job-board.clients.js";
import { locationAliases } from "./opening-location.js";
import { parseQuery } from "./opening-query.js";

/** Openings not seen for this long are treated as closed even if their board is unreachable. */
export const OPENING_MAX_AGE_DAYS = 7;
const UPSERT_CHUNK = 100;

export interface OpeningSearch {
    keyword?: string;
    location?: string;
    /** true: remote only. false: exclude remote. */
    remote?: boolean;
    sources?: string[];
    /** Limit to openings a candidate in India can take. */
    indiaOnly?: boolean;
    limit?: number;
    /** Checked before descriptions are loaded, so the limit counts only accepted openings. */
    accept?: (opening: OpeningSummary) => boolean;
}

export type OpeningSummary = Pick<StoredOpening, "id" | "title" | "company" | "location" | "allLocations" | "workMode" | "publishedAt">;

export interface StoredOpening {
    id: string;
    source: string;
    externalId: string;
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
    description: string;
    skills: string[];
    salaryText: string | null;
    publishedAt: Date | null;
    lastSeenAt: Date;
}

const TITLE_VECTOR = Prisma.sql`to_tsvector('simple', "title" || ' ' || "company" || ' ' || coalesce("department", ''))`;
const DESCRIPTION_VECTOR = Prisma.sql`to_tsvector('simple', "description")`;

function escapeRegex(value: string): string {
    return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

class JobOpeningRepository {
    async upsertMany(openings: CollectedOpening[], seenAt: Date): Promise<void> {
        const unique = [...new Map(openings.map((opening) => [`${opening.source}:${opening.externalId}`, opening])).values()];
        for (let start = 0; start < unique.length; start += UPSERT_CHUNK) {
            const rows = JSON.stringify(unique.slice(start, start + UPSERT_CHUNK));
            await prisma.$executeRaw`
                INSERT INTO "JobOpening" (
                    "id", "source", "externalId", "boardKey", "title", "company", "department", "employmentType", "url", "applyUrl",
                    "location", "allLocations", "workMode", "isRemote", "isIndia", "indiaCompatible", "description", "skills",
                    "salaryText", "publishedAt", "firstSeenAt", "lastSeenAt"
                )
                SELECT gen_random_uuid()::text, r."source", r."externalId", r."boardKey", r."title", r."company", r."department",
                    r."employmentType", r."url", r."applyUrl", r."location", r."allLocations", r."workMode", r."isRemote", r."isIndia",
                    r."indiaCompatible", r."description", ARRAY(SELECT jsonb_array_elements_text(r."skills")), r."salaryText",
                    r."publishedAt" AT TIME ZONE 'UTC', ${seenAt}, ${seenAt}
                FROM jsonb_to_recordset(${rows}::jsonb) AS r(
                    "source" text, "externalId" text, "boardKey" text, "title" text, "company" text, "department" text,
                    "employmentType" text, "url" text, "applyUrl" text, "location" text, "allLocations" text, "workMode" text,
                    "isRemote" boolean, "isIndia" boolean, "indiaCompatible" boolean, "description" text, "skills" jsonb,
                    "salaryText" text, "publishedAt" timestamptz
                )
                ON CONFLICT ("source", "externalId") DO UPDATE SET
                    "boardKey" = EXCLUDED."boardKey", "title" = EXCLUDED."title", "company" = EXCLUDED."company",
                    "department" = EXCLUDED."department", "employmentType" = EXCLUDED."employmentType", "url" = EXCLUDED."url",
                    "applyUrl" = EXCLUDED."applyUrl", "location" = EXCLUDED."location", "allLocations" = EXCLUDED."allLocations",
                    "workMode" = EXCLUDED."workMode", "isRemote" = EXCLUDED."isRemote", "isIndia" = EXCLUDED."isIndia",
                    "indiaCompatible" = EXCLUDED."indiaCompatible", "description" = EXCLUDED."description",
                    "skills" = EXCLUDED."skills", "salaryText" = EXCLUDED."salaryText", "publishedAt" = EXCLUDED."publishedAt",
                    "lastSeenAt" = EXCLUDED."lastSeenAt", "closedAt" = NULL`;
        }
    }

    async markSeen(source: string, externalIds: string[], seenAt: Date): Promise<void> {
        if (externalIds.length === 0) return;
        await prisma.jobOpening.updateMany({
            where: { source, externalId: { in: externalIds } },
            data: { lastSeenAt: seenAt, closedAt: null },
        });
    }

    async closeMissing(boardKey: string, seenAt: Date): Promise<number> {
        const { count } = await prisma.jobOpening.updateMany({
            where: { boardKey, closedAt: null, lastSeenAt: { lt: seenAt } },
            data: { closedAt: seenAt },
        });
        return count;
    }

    async knownIds(boardKey: string): Promise<Set<string>> {
        const rows = await prisma.jobOpening.findMany({ where: { boardKey }, select: { externalId: true } });
        return new Set(rows.map((row) => row.externalId));
    }

    async countOpen(sources?: string[]): Promise<number> {
        return prisma.jobOpening.count({ where: { closedAt: null, ...(sources ? { source: { in: sources } } : {}) } });
    }

    async findByUrl(url: string) {
        return prisma.jobOpening.findFirst({ where: { OR: [{ url }, { applyUrl: url }] }, orderBy: { lastSeenAt: "desc" } });
    }

    async search(input: OpeningSearch): Promise<StoredOpening[]> {
        const oldest = new Date(Date.now() - OPENING_MAX_AGE_DAYS * 86_400_000);
        const where: Prisma.Sql[] = [Prisma.sql`"closedAt" IS NULL AND "lastSeenAt" > ${oldest}`];
        if (input.sources) where.push(Prisma.sql`"source" = ANY(${input.sources})`);
        if (input.indiaOnly) where.push(Prisma.sql`"indiaCompatible"`);

        const requested = (input.location ?? "").trim().toLowerCase();
        let remote = input.remote;
        if (requested && requested !== "all") {
            if (requested === "india") {
                where.push(Prisma.sql`"indiaCompatible"`);
            } else if (requested === "remote india") {
                remote = true;
                where.push(Prisma.sql`"indiaCompatible"`);
            } else if (["remote", "global remote", "worldwide", "anywhere"].includes(requested)) {
                remote = true;
            } else {
                const pattern = `\\m(${locationAliases(requested).map(escapeRegex).join("|")})\\M`;
                where.push(Prisma.sql`"allLocations" ~* ${pattern}`);
            }
        }
        if (remote !== undefined) where.push(Prisma.sql`"isRemote" = ${remote}`);

        const groups = parseQuery(input.keyword).map((group) => ({
            ...group,
            query: Prisma.sql`(${Prisma.join(group.synonyms.map((phrase) => Prisma.sql`phraseto_tsquery('simple', ${phrase})`), " || ")})`,
        }));
        for (const group of groups) {
            where.push(group.titleOnly
                ? Prisma.sql`${TITLE_VECTOR} @@ ${group.query}`
                : Prisma.sql`(${TITLE_VECTOR} @@ ${group.query} OR ${DESCRIPTION_VECTOR} @@ ${group.query})`);
        }
        const loose = groups.filter((group) => !group.titleOnly);
        const order = [
            ...(loose.length > 0
                ? [Prisma.sql`(${Prisma.join(loose.map((group) => Prisma.sql`(${TITLE_VECTOR} @@ ${group.query})::int`), " + ")}) DESC`]
                : []),
            // Newest opening of every company first, then every second one, so one large employer cannot fill the page.
            Prisma.sql`"isIndia" DESC, "companyRank", "publishedAt" DESC NULLS LAST, "id"`,
        ];

        const limit = Math.min(Math.max(input.limit ?? 200, 1), input.accept ? 1_500 : 500);
        const ranked = Prisma.sql`
            FROM "JobOpening"
            JOIN (
                SELECT "id" AS "rankedId", row_number() OVER (PARTITION BY "company", "isIndia" ORDER BY "publishedAt" DESC NULLS LAST, "id") AS "companyRank"
                FROM "JobOpening"
                WHERE ${Prisma.join(where, " AND ")}
            ) AS "ranked" ON "rankedId" = "id"
            ORDER BY ${Prisma.join(order, ", ")}`;

        if (input.accept) {
            const summaries = await prisma.$queryRaw<OpeningSummary[]>`
                SELECT "id", "title", "company", "location", "allLocations", "workMode", "publishedAt" ${ranked}`;
            const ids = summaries.filter(input.accept).slice(0, limit).map((opening) => opening.id);
            const found = new Map((await prisma.jobOpening.findMany({ where: { id: { in: ids } } })).map((opening) => [opening.id, opening]));
            return ids.map((id) => found.get(id)).filter((opening) => opening !== undefined);
        }

        return prisma.$queryRaw<StoredOpening[]>`
            SELECT "id", "source", "externalId", "title", "company", "department", "employmentType", "url", "applyUrl", "location", "allLocations",
                "workMode", "isRemote", "isIndia", "description", "skills", "salaryText", "publishedAt", "lastSeenAt" ${ranked}
            LIMIT ${limit}`;
    }
}

export default new JobOpeningRepository();
