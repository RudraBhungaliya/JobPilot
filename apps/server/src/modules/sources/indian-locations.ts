export const INDIAN_LOCATION_ALIASES: Record<string, string[]> = {
  "bengaluru": ["bangalore", "bengaluru", "blr"],
  "hyderabad": ["hyderabad", "hyd", "secunderabad"],
  "pune": ["pune", "poona"],
  "mumbai": ["mumbai", "bombay"],
  "delhi ncr": ["delhi", "new delhi", "noida", "gurgaon", "gurugram", "greater noida", "faridabad", "ghaziabad", "ncr"],
  "chennai": ["chennai", "madras", "chn"],
  "kolkata": ["kolkata", "calcutta"],
  "ahmedabad": ["ahmedabad", "amdavad"],
  "kochi": ["kochi", "cochin", "cok"],
  "jaipur": ["jaipur"],
  "nagpur": ["nagpur"],
  "chandigarh": ["chandigarh", "mohali", "panchkula", "tricity"],
} as const;

export function canonicalizeLocation(location: string): string | null {
  const normalized = location.trim().toLowerCase();
  for (const [canonical, aliases] of Object.entries(INDIAN_LOCATION_ALIASES)) {
    if (aliases.some((alias) => alias.toLowerCase() === normalized)) {
      return canonical;
    }
  }
  return null;
}

export function normalizeLocation(location: string): string {
  const normalized = location.trim().toLowerCase();

  const remoteKeywords = ["remote", "global", "anywhere", "worldwide", "wfh", "work from home"];
  for (const kw of remoteKeywords) {
    if (normalized.includes(kw)) {
      return "remote";
    }
  }

  for (const [canonical, aliases] of Object.entries(INDIAN_LOCATION_ALIASES)) {
    for (const alias of aliases) {
      if (normalized.includes(alias.toLowerCase())) {
        return canonical;
      }
    }
  }

  return normalized;
}
