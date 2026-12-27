import { prisma, Prisma } from "@jobpilot/database";
import type { CollectedOpening } from "./job-board.clients.js";
import { locationAliases } from "./opening-location.js";
import { parseQuery } from "./opening-query.js";
import { NOT_A_VACANCY } from "./vacancy.js";

/** Openings not seen for this long are treated as closed even if their board is unreachable. */
export const OPENING_MAX_AGE_DAYS = 7;
/** Boards are read every six hours. An opening is shown only if its employer listed it this recently. */
const LISTED_WITHIN_DAYS = 2;
/** Employers leave adverts up for years to collect resumes. */
const POSTED_WITHIN_DAYS = 180;
const NOT_A_VACANCY_SQL = NOT_A_VACANCY.source.replace(/\\b/g, "\\y");
const UPSERT_CHUNK = 100;

export type EmployerCategory = "TIER_1_MNC" | "TIER_2_UNICORN" | "REMOTE";
const LARGE_SOURCES = ["google", "microsoft", "amazon", "apple", "workday", "oracle", "eightfold", "smartrecruiters"];
const LARGE_COMPANIES = "stripe|figma|databricks|airbnb|coinbase|cloudflare|mongodb|snowflake|openai|anthropic|datadog|reddit|dropbox|pinterest|twilio|okta|elastic|gitlab";
const LARGE_COMPANY = new RegExp(`^(${LARGE_COMPANIES})\\b`, "i");

export function employerCategory(job: { source: string; company: string; isRemote: boolean }): EmployerCategory {
    if (LARGE_SOURCES.includes(job.source) || LARGE_COMPANY.test(job.company)) return "TIER_1_MNC";
    return job.isRemote ? "REMOTE" : "TIER_2_UNICORN";
}

/** A posting without a working address cannot be applied to, so it is never shown as open. */
const APPLY_URL = Prisma.sql`COALESCE(NULLIF("applyUrl", ''), "url")`;
const VALID_URL = "^https://[^/[:space:]]+[.][^/[:space:]]+";

export interface OpeningSearch {
    keyword?: string;
    location?: string;
    /** true: remote only. false: exclude remote. */
    remote?: boolean;
    sources?: string[];
    /** Limit to openings a candidate in India can take. */
    indiaOnly?: boolean;
    category?: EmployerCategory;
    limit?: number;
    offset?: number;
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

    /** Fills in missing apply addresses, and closes openings whose address cannot work. */
    async closeWithoutUrl(now: Date, boardKeys?: string[]): Promise<number> {
        const scope = boardKeys ? Prisma.sql`AND "boardKey" = ANY(${boardKeys})` : Prisma.empty;
        await prisma.$executeRaw`UPDATE "JobOpening" SET "applyUrl" = "url" WHERE "closedAt" IS NULL AND COALESCE("applyUrl", '') = '' AND "url" ~* ${VALID_URL} ${scope}`;
        return prisma.$executeRaw`UPDATE "JobOpening" SET "closedAt" = ${now} WHERE "closedAt" IS NULL AND ${APPLY_URL} !~* ${VALID_URL} ${scope}`;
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
        return this.count({ sources });
    }

    async findByUrl(url: string) {
        return prisma.jobOpening.findFirst({ where: { OR: [{ url }, { applyUrl: url }] }, orderBy: { lastSeenAt: "desc" } });
    }

    /** Rules that decide which openings a search returns. */
    private conditions(input: OpeningSearch) {
        const oldest = new Date(Date.now() - LISTED_WITHIN_DAYS * 86_400_000);
        const where: Prisma.Sql[] = [Prisma.sql`"closedAt" IS NULL AND "lastSeenAt" > ${oldest} AND ${APPLY_URL} ~* ${VALID_URL}
            AND ("publishedAt" IS NULL OR "publishedAt" > ${new Date(Date.now() - POSTED_WITHIN_DAYS * 86_400_000)}) AND "title" !~* ${NOT_A_VACANCY_SQL}`];
        if (input.sources) where.push(Prisma.sql`"source" = ANY(${input.sources})`);
        if (input.indiaOnly) where.push(Prisma.sql`"indiaCompatible"`);

        const large = Prisma.sql`("source" = ANY(${LARGE_SOURCES}) OR "company" ~* ${`^(${LARGE_COMPANIES})\\M`})`;
        if (input.category === "REMOTE") where.push(Prisma.sql`"isRemote"`);
        if (input.category === "TIER_1_MNC") where.push(large);
        if (input.category === "TIER_2_UNICORN") where.push(Prisma.sql`NOT ${large} AND NOT "isRemote"`);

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
        return { where: Prisma.join(where, " AND "), groups };
    }

    /** How many openings match, no matter how many a page holds. */
    async count(input: OpeningSearch): Promise<number> {
        const [row] = await prisma.$queryRaw<Array<{ total: bigint }>>`SELECT count(*) AS "total" FROM "JobOpening" WHERE ${this.conditions(input).where}`;
        return Number(row!.total);
    }

    async search(input: OpeningSearch): Promise<StoredOpening[]> {
        const { where, groups } = this.conditions(input);
        const loose = groups.filter((group) => !group.titleOnly);
        const order = [
            ...(loose.length > 0
                ? [Prisma.sql`(${Prisma.join(loose.map((group) => Prisma.sql`(${TITLE_VECTOR} @@ ${group.query})::int`), " + ")}) DESC`]
                : []),
            // Newest opening of every company first, then every second one, so one large employer cannot fill the page.
            Prisma.sql`"isIndia" DESC, "companyRank", "publishedAt" DESC NULLS LAST, "id"`,
        ];

        const limit = Math.min(Math.max(input.limit ?? 200, 1), input.accept ? 5_000 : 500);
        const ranked = Prisma.sql`
            FROM "JobOpening"
            JOIN (
                SELECT "id" AS "rankedId", row_number() OVER (PARTITION BY "company", "isIndia" ORDER BY "publishedAt" DESC NULLS LAST, "id") AS "companyRank"
                FROM "JobOpening"
                WHERE ${where}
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
            LIMIT ${limit} OFFSET ${Math.max(input.offset ?? 0, 0)}`;
    }
}

export default new JobOpeningRepository();
