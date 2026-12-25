import { prisma } from "@jobpilot/database";
import logger from "../../core/logger/logger.js";
import { collectBoard, type CollectOptions } from "./job-board.clients.js";
import { JOB_BOARDS, type BoardProvider, type JobBoardDefinition } from "./job-boards.constants.js";
import jobLiveness, { parseTrustedPosting, type JobLivenessService } from "./job-liveness.service.js";
import repository, { OPENING_MAX_AGE_DAYS } from "./job-opening.repository.js";

const REFRESH_MS = 6 * 60 * 60 * 1000;
const CLAIM_MS = 15 * 60 * 1000;
const MAX_BACKOFF_MS = 7 * 24 * 60 * 60 * 1000;
const POLL_MS = 5 * 60 * 1000;
const CONCURRENCY = 6;
/** Boards are read every six hours, so an opening missing for this long needs a closer look. */
const DOUBTFUL_AFTER_MS = 24 * 60 * 60 * 1000;
const MAX_CHECKS_PER_PRUNE = 100;
const PRUNE_EVERY_MS = 60 * 60 * 1000;
/** Closed openings are kept for a while, because employers sometimes reopen them. */
const PURGE_AFTER_MS = 30 * 24 * 60 * 60 * 1000;

/** These need one request per job, so they are left to the background refresh. */
const SLOW_PROVIDERS: ReadonlySet<BoardProvider> = new Set(["workday", "smartrecruiters", "oracle", "eightfold", "microsoft", "apple"]);

export interface SyncSummary {
    boards: number;
    failed: number;
    openings: number;
}

export interface PruneSummary {
    closed: number;
    confirmed: number;
    purged: number;
}

/** Keeps the stored openings up to date. */
export class JobOpeningSync {
    private timer: NodeJS.Timeout | null = null;
    private running: Promise<SyncSummary> | null = null;
    private stopped = false;
    private prunedAt = 0;

    constructor(
        private readonly boards: readonly JobBoardDefinition[] = JOB_BOARDS,
        private readonly liveness: Pick<JobLivenessService, "check"> = jobLiveness,
    ) {}

    async syncBoard(board: JobBoardDefinition, options: CollectOptions = {}): Promise<number> {
        const startedAt = new Date();
        try {
            const knownIds = await repository.knownIds(board.key);
            const result = await collectBoard(board, { ...options, knownIds });
            await repository.upsertMany(result.openings, startedAt);
            await repository.markSeen(board.provider, result.unchangedIds, startedAt);
            const count = result.openings.length + result.unchangedIds.length;
            // An empty answer is more often a fault than a company closing every
            // role at once. prune() checks those openings one by one.
            if (result.complete && count > 0) await repository.closeMissing(board.key, startedAt);
            await this.saveState(board, {
                openingCount: count, failures: 0, lastError: null, lastSyncedAt: startedAt,
                nextSyncAt: new Date(Date.now() + REFRESH_MS),
            });
            return count;
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            const previous = await prisma.jobBoard.findUnique({ where: { key: board.key } });
            const failures = (previous?.failures ?? 0) + 1;
            await this.saveState(board, {
                failures, lastError: message.slice(0, 500),
                nextSyncAt: new Date(Date.now() + Math.min(REFRESH_MS * 2 ** (failures - 1), MAX_BACKOFF_MS)),
            });
            logger.warn("Job board refresh failed; stored openings are still available", { board: board.key, failures, error: message });
            throw error;
        }
    }

    private async saveState(board: JobBoardDefinition, data: {
        openingCount?: number; failures: number; lastError: string | null; lastSyncedAt?: Date; nextSyncAt: Date;
    }): Promise<void> {
        await prisma.jobBoard.upsert({
            where: { key: board.key },
            update: data,
            create: { key: board.key, source: board.provider, company: board.company, ...data },
        });
    }

    /** Refreshes every board that is due. Simultaneous calls share one run. */
    syncDue(options: CollectOptions = {}): Promise<SyncSummary> {
        this.running ??= this.runDue(this.boards, options).finally(() => { this.running = null; });
        return this.running;
    }

    /**
     * Collects a few boards straight away when nothing is stored yet, so the
     * first search after installation already returns openings.
     */
    async ensureOpenings(sources?: string[]): Promise<void> {
        if (await repository.countOpen(sources) > 0) return;
        const matching = this.boards.filter((board) => !SLOW_PROVIDERS.has(board.provider) && (!sources || sources.includes(board.provider)));
        const preferred = matching.filter((board) => board.priority);
        await this.runDue((preferred.length > 0 ? preferred : matching).slice(0, 8), { timeoutMs: 10_000 });
    }

    /**
     * Closes openings that no longer exist and deletes the ones closed long ago.
     *
     * Reading a board closes what is missing from it, but only when the whole
     * board could be read. This covers the rest: boards that are too large, that
     * fail, or that were removed from the list. Openings without a working apply
     * address are closed as well.
     */
    async prune(now = new Date()): Promise<PruneSummary> {
        // Boards that were removed from the list are included, since nothing else would close their openings.
        const scope = this.boards === JOB_BOARDS ? {} : { boardKey: { in: this.boards.map((board) => board.key) } };
        const doubtful = await prisma.jobOpening.findMany({
            where: { ...scope, closedAt: null, lastSeenAt: { lt: new Date(now.getTime() - DOUBTFUL_AFTER_MS) } },
            orderBy: { lastSeenAt: "asc" },
            select: { id: true, url: true, boardKey: true },
        });
        const checkable = doubtful.filter((opening) => parseTrustedPosting(opening.url, opening.boardKey)).slice(0, MAX_CHECKS_PER_PRUNE);
        const closed: string[] = [];
        const open: string[] = [];
        await Promise.all(Array.from({ length: CONCURRENCY }, async () => {
            for (let opening = checkable.pop(); opening && !this.stopped; opening = checkable.pop()) {
                const state = await this.liveness.check(opening.url, opening.boardKey);
                if (state === "closed") closed.push(opening.id);
                if (state === "open") open.push(opening.id);
            }
        }));
        await prisma.jobOpening.updateMany({ where: { id: { in: open } }, data: { lastSeenAt: now } });
        const gone = await prisma.jobOpening.updateMany({ where: { id: { in: closed } }, data: { closedAt: now } });
        const unreachable = await repository.closeWithoutUrl(now, this.boards === JOB_BOARDS ? undefined : this.boards.map((board) => board.key));
        // Nobody has confirmed these for days, and their board gives no answer.
        const expired = await prisma.jobOpening.updateMany({
            where: { ...scope, closedAt: null, lastSeenAt: { lt: new Date(now.getTime() - OPENING_MAX_AGE_DAYS * 86_400_000) } },
            data: { closedAt: now },
        });
        const purged = await prisma.jobOpening.deleteMany({ where: { ...scope, closedAt: { lt: new Date(now.getTime() - PURGE_AFTER_MS) } } });

        const summary: PruneSummary = { closed: gone.count + unreachable + expired.count, confirmed: open.length, purged: purged.count };
        if (summary.closed + summary.purged > 0) logger.info("Closed job openings removed", { ...summary });
        return summary;
    }

    private async claim(board: JobBoardDefinition): Promise<boolean> {
        const now = new Date();
        await prisma.jobBoard.createMany({
            data: [{ key: board.key, source: board.provider, company: board.company, nextSyncAt: now }],
            skipDuplicates: true,
        });
        const { count } = await prisma.jobBoard.updateMany({
            where: { key: board.key, nextSyncAt: { lte: now } },
            data: { nextSyncAt: new Date(now.getTime() + CLAIM_MS) },
        });
        return count === 1;
    }

    private async runDue(boards: readonly JobBoardDefinition[], options: CollectOptions): Promise<SyncSummary> {
        const summary: SyncSummary = { boards: 0, failed: 0, openings: 0 };
        const pending = [...boards].sort((a, b) => Number(b.priority ?? false) - Number(a.priority ?? false));
        await Promise.all(Array.from({ length: CONCURRENCY }, async () => {
            while (!this.stopped) {
                const board = pending.shift();
                if (!board) return;
                try {
                    if (!(await this.claim(board))) continue;
                    summary.boards++;
                    summary.openings += await this.syncBoard(board, options);
                } catch {
                    summary.failed++;
                }
            }
        }));
        if (summary.boards > 0) logger.info("Job openings refreshed", { ...summary });
        return summary;
    }

    start(): void {
        if (this.timer) return;
        this.stopped = false;
        const run = () => void this.syncDue().then(async () => {
            if (this.stopped || Date.now() - this.prunedAt < PRUNE_EVERY_MS) return;
            this.prunedAt = Date.now();
            await this.prune();
        }).catch((error) =>
            logger.error("Job opening refresh failed", { error: error instanceof Error ? error.message : String(error) }));
        run();
        this.timer = setInterval(run, POLL_MS);
        this.timer.unref();
    }

    async stop(): Promise<void> {
        this.stopped = true;
        if (this.timer) clearInterval(this.timer);
        this.timer = null;
    }
}

export default new JobOpeningSync();
