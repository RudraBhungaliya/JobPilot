/**
 * Turns what a person types into groups of equivalent words.
 *
 * An opening matches when every group matches. Role and seniority groups must
 * match the title: "engineer" appears in almost every technology company's
 * descriptions, so matching it there would return recruiters and designers.
 */
export interface QueryGroup {
    synonyms: string[];
    titleOnly: boolean;
}

const SOFTWARE_ENGINEER = [
    "software engineer", "software developer", "software development engineer", "software engineering",
    "software development", "sde", "swe", "developer", "backend engineer", "frontend engineer",
    "full stack engineer", "fullstack engineer", "member of technical staff", "programmer analyst",
];

const PHRASES: Array<{ pattern: RegExp; group: QueryGroup }> = [
    { pattern: /\b(software (development )?engineer(ing)?|software developer|software development|sde|swe)\b/g, group: { synonyms: SOFTWARE_ENGINEER, titleOnly: true } },
    { pattern: /\bfull[\s-]?stack\b/g, group: { synonyms: ["full stack", "fullstack"], titleOnly: true } },
    { pattern: /\bfront[\s-]?end\b/g, group: { synonyms: ["frontend", "front end", "ui", "web"], titleOnly: true } },
    { pattern: /\bback[\s-]?end\b/g, group: { synonyms: ["backend", "back end", "server side"], titleOnly: true } },
    { pattern: /\b(machine learning|ml)\b/g, group: { synonyms: ["machine learning", "ml", "ai ml", "applied scientist"], titleOnly: true } },
    { pattern: /\b(sre|site reliability)\b/g, group: { synonyms: ["site reliability", "sre"], titleOnly: true } },
    { pattern: /\b(qa|sdet|quality assurance|test engineer)\b/g, group: { synonyms: ["qa", "sdet", "quality", "test"], titleOnly: true } },
    { pattern: /\b(node\.?js|node)\b/g, group: { synonyms: ["node.js", "nodejs", "node"], titleOnly: false } },
    { pattern: /\b(react\.?js|react)\b/g, group: { synonyms: ["react", "react.js", "reactjs"], titleOnly: false } },
    { pattern: /\b(golang)\b/g, group: { synonyms: ["golang", "go"], titleOnly: false } },
    { pattern: /\b(k8s|kubernetes)\b/g, group: { synonyms: ["kubernetes", "k8s"], titleOnly: false } },
];

const ROLE_WORDS: Record<string, string[]> = {
    engineer: ["engineer", "engineering", "developer", "sde", "swe"],
    engineering: ["engineering", "engineer"],
    developer: ["developer", "engineer", "sde", "swe", "programmer"],
    intern: ["intern", "interns", "internship", "trainee", "apprentice"],
    fresher: ["fresher", "graduate", "trainee", "entry level", "new grad", "early career", "campus"],
    senior: ["senior", "sr"],
    junior: ["junior", "jr", "associate", "entry level"],
    lead: ["lead"],
    staff: ["staff"],
    principal: ["principal"],
    manager: ["manager", "management"],
    designer: ["designer", "design"],
    analyst: ["analyst", "analytics"],
    scientist: ["scientist", "science"],
    architect: ["architect"],
    devops: ["devops", "site reliability", "sre", "platform", "infrastructure"],
    product: ["product"],
    data: ["data"],
};
ROLE_WORDS.internship = ROLE_WORDS.intern!;
ROLE_WORDS.interns = ROLE_WORDS.intern!;
ROLE_WORDS.graduate = ROLE_WORDS.fresher!;

const IGNORED = new Set(["a", "an", "the", "and", "or", "in", "at", "for", "of", "with", "job", "jobs", "role", "roles", "opening", "openings", "position"]);

export function parseQuery(keyword: string | undefined): QueryGroup[] {
    let rest = (keyword ?? "").toLowerCase().slice(0, 200);
    const groups: QueryGroup[] = [];
    for (const { pattern, group } of PHRASES) {
        const without = rest.replace(pattern, " ");
        if (without !== rest) {
            groups.push(group);
            rest = without;
        }
    }
    for (const word of rest.split(/[\s,/|()&]+/)) {
        const term = word.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}+#]+$/gu, "");
        if (term.length < 2 || IGNORED.has(term)) continue;
        const role = ROLE_WORDS[term];
        groups.push(role ? { synonyms: role, titleOnly: true } : { synonyms: [term], titleOnly: false });
    }
    return groups.slice(0, 10);
}

function containsPhrase(text: string, phrase: string): boolean {
    const escaped = phrase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/ /g, "[\\s-]+");
    return new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, "iu").test(text);
}

/** The same rules for openings that are not in the database. */
export function matchesQuery(groups: QueryGroup[], title: string, body: string): boolean {
    return groups.every((group) => {
        const text = group.titleOnly ? title : `${title} ${body}`;
        return group.synonyms.some((phrase) => containsPhrase(text, phrase));
    });
}
