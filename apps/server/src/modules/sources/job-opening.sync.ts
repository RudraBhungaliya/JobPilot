import { prisma } from "@jobpilot/database";
import logger from "../../core/logger/logger.js";
import { collectBoard, type CollectOptions } from "./job-board.clients.js";
import { JOB_BOARDS, type BoardProvider, type JobBoardDefinition } from "./job-boards.constants.js";
import repository from "./job-opening.repository.js";

const REFRESH_MS = 6 * 60 * 60 * 1000;
const CLAIM_MS = 15 * 60 * 1000;
const MAX_BACKOFF_MS = 7 * 24 * 60 * 60 * 1000;
const POLL_MS = 5 * 60 * 1000;
const CONCURRENCY = 6;

/** These need one request per job, so they are left to the background refresh. */
const SLOW_PROVIDERS: ReadonlySet<BoardProvider> = new Set(["workday", "smartrecruiters", "oracle", "eightfold", "microsoft", "apple"]);

export interface SyncSummary {
    boards: number;
    failed: number;
    openings: number;
}

/** Keeps the stored openings up to date. */
export class JobOpeningSync {
    private timer: NodeJS.Timeout | null = null;
    private running: Promise<SyncSummary> | null = null;
    private stopped = false;

    constructor(private readonly boards: readonly JobBoardDefinition[] = JOB_BOARDS) {}

    async syncBoard(board: JobBoardDefinition, options: CollectOptions = {}): Promise<number> {
        const startedAt = new Date();
        try {
            const knownIds = await repository.knownIds(board.key);
            const result = await collectBoard(board, { ...options, knownIds });
            await repository.upsertMany(result.openings, startedAt);
            await repository.markSeen(board.provider, result.unchangedIds, startedAt);
            const count = result.openings.length + result.unchangedIds.length;
            // An empty answer is more often a fault than a company closing every
            // role at once. Those openings expire through OPENING_MAX_AGE_DAYS.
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
        const run = () => void this.syncDue().catch((error) =>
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
