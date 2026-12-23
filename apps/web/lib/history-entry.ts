const DATABASE_FIELDS = ["id", "profileId", "createdAt", "updatedAt"];

/** A stored education or job without its database fields and empty values, ready to be saved again. */
export function historyEntry(entry: object | undefined): Record<string, unknown> {
  return Object.fromEntries(Object.entries(entry ?? {}).filter(([key, value]) => value != null && value !== "" && !DATABASE_FIELDS.includes(key)));
}
