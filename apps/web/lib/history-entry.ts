const DATABASE_FIELDS = ["id", "profileId", "createdAt", "updatedAt"];

/** A stored education or job without its database fields and empty values, ready to be saved again. */
export function historyEntry(entry: object | undefined): Record<string, unknown> {
  return Object.fromEntries(Object.entries(entry ?? {}).filter(([key, value]) => value != null && value !== "" && !DATABASE_FIELDS.includes(key)));
}

/** The end date for the graduation year in a form. Keeps the exact stored date while the year is unchanged. */
export function graduationDate(year: string | undefined, stored?: string | null): string | undefined {
  if (stored && String(new Date(stored).getUTCFullYear()) === year) return stored;
  return /^\d{4}$/.test(year ?? "") ? `${year}-01-01` : undefined;
}

/** "Apr 2026 – Present". Dates are stored in UTC, so they are shown in UTC. */
export function formatPeriod(start?: string | null, end?: string | null, current?: boolean): string {
  const month = (value: string) => new Date(value).toLocaleDateString("en-US", { month: "short", year: "numeric", timeZone: "UTC" });
  return [start && month(start), current && !end ? "Present" : end && month(end)].filter(Boolean).join(" – ");
}
