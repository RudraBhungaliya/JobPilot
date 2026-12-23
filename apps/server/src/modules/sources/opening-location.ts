import { INDIAN_LOCATION_ALIASES, canonicalizeLocation } from "./indian-locations.js";

const MORE_INDIAN_PLACES = [
    "coimbatore", "thiruvananthapuram", "trivandrum", "indore", "vadodara", "gandhinagar", "surat",
    "bhubaneswar", "visakhapatnam", "vizag", "mysore", "mysuru", "kozhikode", "lucknow", "sanand",
    "navi mumbai", "thane", "karnataka", "telangana", "maharashtra", "tamil nadu", "haryana",
    "uttar pradesh", "gujarat", "kerala", "west bengal", "rajasthan",
];

export const FOREIGN_REGION = new RegExp(
    "\\b(" + [
        "us", "usa", "u\\.s\\.?", "united states", "north america", "americas", "latam", "latin america", "canada",
        "uk", "united kingdom", "emea", "europe", "eu", "germany", "france", "netherlands", "ireland", "spain",
        "poland", "portugal", "italy", "sweden", "switzerland", "israel", "australia", "new zealand", "japan",
        "singapore", "korea", "china", "brazil", "mexico", "argentina", "colombia", "philippines", "london",
        "berlin", "munich", "paris", "amsterdam", "dublin", "toronto", "vancouver", "sydney", "tokyo",
        "san francisco", "new york", "nyc", "seattle", "austin", "chicago", "boston", "california", "texas",
    ].join("|") + ")\\b",
    "i",
);

const INDIA = new RegExp(
    `\\b(india|ind|${[...Object.values(INDIAN_LOCATION_ALIASES).flat(), ...MORE_INDIAN_PLACES].join("|")})\\b`,
    "i",
);
const REMOTE = /\b(remote|anywhere|worldwide|wfh|work from home|distributed)\b/i;
const WORLDWIDE = /\b(worldwide|anywhere|global|globally|all locations|apac)\b/i;

export interface OpeningLocation {
    isRemote: boolean;
    isIndia: boolean;
    /** In India, or remote without being limited to another region. */
    indiaCompatible: boolean;
}

export function classifyLocation(location: string, remoteFlag = false): OpeningLocation {
    const isIndia = INDIA.test(location) && !/pakistan/i.test(location);
    const isRemote = remoteFlag || REMOTE.test(location);
    const indiaCompatible = isIndia
        || (isRemote && (WORLDWIDE.test(location) || (/^\W*remote\W*$/i.test(location) && !FOREIGN_REGION.test(location))));
    return { isRemote, isIndia, indiaCompatible };
}

/** The names an opening may use for a requested city, for example Bangalore for Bengaluru. */
export function locationAliases(requested: string): string[] {
    const wanted = requested.trim().toLowerCase();
    if (!wanted) return [];
    if (["us", "usa", "u.s.", "united states"].includes(wanted)) return ["us", "usa", "united states"];
    const canonical = INDIAN_LOCATION_ALIASES[wanted] ? wanted : canonicalizeLocation(wanted);
    return canonical ? [...INDIAN_LOCATION_ALIASES[canonical]!] : [wanted];
}
