/**
 * Keeps results that are expensive to compute for a short time. Requests for
 * the same result at the same time share one computation.
 */
export class Recent<T> {
    private readonly entries = new Map<string, { value: Promise<T>; until: number }>();

    constructor(private readonly ttlMs: number, private readonly most: number) {}

    get(key: string, compute: () => Promise<T>, now = Date.now()): Promise<T> {
        const known = this.entries.get(key);
        if (known && known.until > now) return known.value;
        const value = compute();
        this.entries.delete(key);
        this.entries.set(key, { value, until: now + this.ttlMs });
        // A failure is not kept.
        value.catch(() => { if (this.entries.get(key)?.value === value) this.entries.delete(key); });
        // Entries are in the order in which they run out.
        for (const [old, { until }] of this.entries) {
            if (this.entries.size <= this.most && until > now) break;
            this.entries.delete(old);
        }
        return value;
    }
}
