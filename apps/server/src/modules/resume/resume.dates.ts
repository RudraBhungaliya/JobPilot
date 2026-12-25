const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const MONTH = "(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\.?";
const POINT = `(?:${MONTH}[\\s,'’-]*(?:19|20)\\d{2}|${MONTH}\\s*['’]\\d{2}|(?:0?[1-9]|1[0-2])\\s*[/.]\\s*(?:19|20)\\d{2}|(?:19|20)\\d{2}-(?:0[1-9]|1[0-2])|(?:19|20)\\d{2})`;
const NOW = "(?:present|current(?:ly)?|now|ongoing|today|till date|to date|pursuing)";
const RANGE = new RegExp(`(?<![\\w.])(${POINT})\\s*(?:-|–|—|\\bto\\b|\\buntil\\b|\\btill\\b)\\s*(${POINT}|${NOW})(?![\\w%])`, "i");
const SINGLE = new RegExp(`(?<![\\w.])(${POINT})(?![\\w%+])`, "i");

export interface DateRange {
    startDate?: string;
    endDate?: string;
    current: boolean;
    /** The text the dates were read from. */
    text: string;
}

/** The first day of the month or year, in UTC, so it reads the same in every time zone. */
export function parseResumeDate(value: unknown): string | undefined {
    if (typeof value !== "string") return undefined;
    const text = value.trim().toLowerCase();
    const year = text.match(/(?:19|20)\d{2}/)?.[0] ?? text.match(/['’](\d{2})$/)?.[1]?.replace(/^/, "20");
    if (!year) return undefined;
    const named = MONTHS.findIndex((month) => new RegExp(`\\b${month}`).test(text));
    const numeric = text.match(/^(\d{1,2})\s*[/.]\s*\d{4}$/)?.[1] ?? text.match(/^\d{4}-(\d{2})/)?.[1];
    const month = named >= 0 ? named : numeric ? Number(numeric) - 1 : 0;
    if (month < 0 || month > 11) return undefined;
    return new Date(Date.UTC(Number(year), month, 1)).toISOString();
}

export function isPresent(value: unknown): boolean {
    return typeof value === "string" && new RegExp(`^${NOW}$`, "i").test(value.trim());
}

export function findDateRange(line: string): DateRange | null {
    const range = line.match(RANGE);
    if (!range) return null;
    const current = isPresent(range[2]);
    return { startDate: parseResumeDate(range[1]), endDate: current ? undefined : parseResumeDate(range[2]), current, text: range[0] };
}

/** One date without a range, for example a graduation year. */
export function findSingleDate(line: string): DateRange | null {
    const single = line.match(SINGLE);
    return single ? { endDate: parseResumeDate(single[1]), current: false, text: single[0] } : null;
}

/** Years covered by the jobs, counting months worked in two jobs once. Null when no job has dates. */
export function yearsFromHistory(jobs: Array<{ startDate?: string | Date | null; endDate?: string | Date | null; currentlyWorking?: boolean | null }>, now = new Date()): number | null {
    const months = new Set<number>();
    const index = (date: Date) => date.getUTCFullYear() * 12 + date.getUTCMonth();
    for (const job of jobs) {
        if (!job.startDate || (!job.endDate && !job.currentlyWorking)) continue;
        const end = Math.min(index(job.currentlyWorking ? now : new Date(job.endDate!)), index(now));
        for (let month = index(new Date(job.startDate)); month <= end; month++) months.add(month);
    }
    return months.size === 0 ? null : Math.round((months.size / 12) * 10) / 10;
}
