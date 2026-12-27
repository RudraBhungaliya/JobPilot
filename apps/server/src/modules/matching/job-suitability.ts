import { FOREIGN_REGION, classifyLocation, locationAliases } from "../sources/opening-location.js";
import { NOT_A_VACANCY } from "../sources/vacancy.js";
import type { CandidateContext } from "../agent/candidate/candidate.types.js";

/**
 * Decides whether a job is one the candidate could realistically get. Search,
 * search loops, the queue and the clean-up all use these rules, so a job that
 * is hidden in one place cannot appear in another.
 */

/** Postings older than this are usually evergreen adverts or roles that were never taken down. */
export const MAX_POSTING_AGE_DAYS = 90;
/** Lowest match score, out of 100, of the jobs shown to a candidate. */
export const MIN_LISTED_SCORE = 60;

export type RoleFamily =
    | "software" | "ml" | "data" | "devops" | "qa" | "security" | "hardware" | "engineering"
    | "product" | "design" | "sales" | "support" | "marketing" | "finance" | "people" | "legal" | "operations" | "other";

/** The first match wins, so specific titles come before general ones. */
const FAMILY_PATTERNS: Array<[RoleFamily, RegExp]> = [
    ["qa", /\b(qa|sdet|quality (assurance|engineer)|test(ing)? engineer|(engineer|developer)[\s,-]+(in )?test|automation tester)\b/i],
    ["hardware", /\b(firmware|embedded|asic|fpga|plc|adas|ecu|bsw|asw|automotive|autosar|brakes?|braking|powertrain|drive software|control engineering)\b/i],
    // Before the business fields: "SDE Intern, Talent Acquisition" is an engineering role.
    ["software", /\b(software (development )?(engineer(ing)?|developer|development)|sde|swe|full[\s-]?stack (engineer|developer)|(front|back)[\s-]?end (engineer|developer))\b/i],
    ["sales", /\b(account (executive|manager|management|director)|sales|business development|partnerships?|partner (manager|integrations?|operations)|go[\s-]to[\s-]market|gtm|customer success|pre-?sales|solutions? (engineer(ing)?|architect|consultant)|field engineer(ing)?|(deployment|engagement) manager|forward[\s-]deployed|professional services|fde)\b/i],
    ["operations", /\b(data operations|data (labell?ing|annotation)|annotat(or|ion)|device associate|product specialist)\b/i],
    ["marketing", /\b(marketing|developer (relations|advocate|evangelist)|devrel|content|communications?|technical writer|social media|seo|brand(ing)?|copywriter)\b/i],
    ["people", /\b(recruit(er|ing|ment)|talent|human resources|hr|people (partner|operations)|trainer|training)\b/i],
    ["ml", /\b(machine learning|deep learning|ml|mlops|ai|gen\s?ai|llm|nlp|computer vision|applied scientist|research (scientist|engineer))\b/i],
    ["data", /\b(data (engineer(ing)?|scien(ce|tist)|analy(st|tics)|platform|warehouse)|dataops|business intelligence|bi (engineer|developer)|analytics engineer)\b/i],
    ["security", /\b(security|cyber\s?security|infosec|penetration)\b/i],
    ["software", /\b(software|sde|swe|full[\s-]?stack|front[\s-]?end|back[\s-]?end|web (developer|engineer)|(mobile|android|ios|application|applications|api|node(\.?js)?|react(\.?js)?|java|javascript|typescript|python|golang|ui) (developer|engineer)|programmer|developer|technical staff)\b/i],
    ["devops", /\b(devops|site reliability|sre|platform engineer(ing)?|infrastructure|cloud (engineer|operations)|systems? development engineer|production engineer(ing)?|kubernetes)\b/i],
    ["support", /\b(support|service desk|help\s?desk|technical account|technician|customer (service|experience))\b/i],
    ["hardware", /\b(hardware|silicon|rtl|analog|mechanical|electrical|cad|drawer|physical design|design verification|manufacturing|civil|chemical|network engineer|lab engineer)\b/i],
    ["product", /\b(product (manager|management|owner|lead)|program manager|project manager|scrum master|pmt)\b/i],
    ["design", /\b(designer|ux|user research(er)?|product design)\b/i],
    ["finance", /\b(financ(e|ial)|accountant|accounting|audit(or)?|tax|treasury|payroll|controller|risk|credit|trader|trading)\b/i],
    ["legal", /\b(legal|counsel|compliance|paralegal|regulatory|privacy)\b/i],
    ["operations", /\b(operations?|logistics|supply chain|procurement|warehouse|administrat(or|ive)|coordinator)\b/i],
    ["engineering", /\b(engineer(ing)?|technology|technical|computer science)\b/i],
];

/** How well a job family suits a candidate from another family. Pairs not listed do not fit. */
const RELATED: Partial<Record<RoleFamily, Partial<Record<RoleFamily, number>>>> = {
    software: { ml: 75, devops: 75, data: 70, engineering: 60 },
    ml: { data: 80, software: 75, engineering: 60 },
    data: { ml: 80, software: 70, engineering: 60 },
    devops: { software: 75, engineering: 60 },
    qa: { software: 75, engineering: 60 },
    security: { software: 70, devops: 70, engineering: 60 },
    hardware: { engineering: 70 },
    product: { operations: 60 },
};
const ENGINEERING_FAMILIES = new Set<RoleFamily>(["software", "ml", "data", "devops", "qa", "security", "hardware", "engineering"]);
/** A title with only these words says nothing about the field, for example "Intern". */
const FIELDLESS_TITLE = /^[\s\-–,:()\d]*((summer|winter|graduate|student|technical|engineering|college|campus|early|career|careers|program|programme|trainee|apprentice|interns?|internship|india|20\d\d)[\s\-–,:()\d]*)+$/i;

export function classifyRole(title: string): RoleFamily {
    const family = FAMILY_PATTERNS.find(([, pattern]) => pattern.test(title))?.[0] ?? "other";
    return family === "other" && FIELDLESS_TITLE.test(title) ? "engineering" : family;
}

/** Sales, support and similar families also hold a few jobs that are engineering work. */
const ENGINEERING_IN_BUSINESS = /\b(solutions? (engineer|architect)|forward[\s-]deployed (software )?engineer|field engineer|support engineer|technical architect|technical consult(ant|ing)|(salesforce|sap|crm) (developer|engineer|architect))\b/i;

/** Only these jobs are tagged with technologies: a sales posting names the products it sells. */
export function isTechnicalRole(title: string): boolean {
    if (/\b(project|program|programme) manager\b/i.test(title)) return false;
    if (ENGINEERING_FAMILIES.has(classifyRole(title))) return true;
    return ENGINEERING_IN_BUSINESS.test(title) && !/\b(sales|account (executive|manager)|recruit(er|ing|ment)|marketing)\b/i.test(title);
}

export interface Seniority {
    level: "intern" | "entry" | "mid" | "senior" | "lead" | null;
    /** Years a candidate normally needs for the level. */
    minYears: number | null;
}

export function classifySeniority(title: string, family: RoleFamily = classifyRole(title)): Seniority {
    const text = title.replace(/member of technical staff/gi, "");
    if (/\b(intern|interns|internship|co-?op|summer 20\d\d)\b/i.test(text)) return { level: "intern", minYears: 0 };
    if (/\b(staff|principal|lead|leader|architect|head|director|vp|vice president|chief|distinguished|fellow)\b/i.test(text)) return { level: "lead", minYears: 7 };
    if (ENGINEERING_FAMILIES.has(family) && /\b(manager|management)\b/i.test(text)) return { level: "lead", minYears: 7 };
    if (/\b(senior|sr|snr)\b/i.test(text)) return { level: "senior", minYears: 5 };
    if (/\b(iv|iii|l[56]|[34])\b/i.test(text)) return { level: "senior", minYears: 4 };
    if (/\b(ii|l4|2|mid[\s-]level|intermediate|experienced)\b/i.test(text)) return { level: "mid", minYears: 2 };
    if (/\b(junior|jr|entry[\s-]level|new grad(uate)?|graduate|trainee|apprentice(ship)?|fresher|early careers?|campus|university|associate|i|1)\b/i.test(text)) return { level: "entry", minYears: 0 };
    return { level: null, minYears: null };
}

const NUMBER_WORDS = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"];
/** "5 years", "5+ years", "3-5 yrs", "> 6 years", "5 to 8 years", "minimum 3 year(s)". */
const YEARS = new RegExp(
    `(?<!\\d\\.?)(>\\s*)?\\b(\\d{1,2}(?:\\.\\d)?|${NUMBER_WORDS.join("|")})\\)?\\s*(\\+|plus\\b)?\\s*(?:(?:years?|yrs?)?\\s*(-|–|—|to\\b)\\s*(?:\\d{1,2}(?:\\.\\d)?|${NUMBER_WORDS.join("|")})\\s*\\+?\\s*)?(?:years?|yrs?)\\b(?:\\(s\\))?`, "gi");
const OPTIONAL = /\b(preferred|nice[\s-]to[\s-]haves?|good[\s-]to[\s-]haves?|bonus|(is|are) a plus|stand out)\b/i;
/** "Preferred qualifications" is a heading. "• Management degree preferred" is one requirement among others. */
const OPTIONAL_HEADING = /^[^\p{L}•●*·\-–]*((what|how|additional|other|education|skills?|qualifications?|experience|requirements?)\b[^:]{0,60})?\b(preferred|nice[\s-]to[\s-]haves?|good[\s-]to[\s-]haves?|bonus|stand out)\b/iu;
/** A heading that ends a list of optional skills. */
const NEW_SECTION = /^\W*(required|requirements?|minimum|basic|must|mandatory|essential|additional information|qualifications?|education|experience|responsibilit|about|summary|skills|key|job|our|what|who|why|how)\b/i;
const INSISTS = /\b(minimum|min\.?|at ?least|require[sd]?|requirement|mandatory|must have|experience)\b[^.\n]{0,25}$/i;
/** "For over 40 years", "in the past 20 years", "our 25 years". */
const HISTORY = /\b(over|past|last|next|for|nearly|almost|under|since|every|first|our|than|just)\s+(the\s+)?(past\s+|last\s+|just\s+|over\s+)?$/i;
const ABOUT_WORK = /\b(experience|exp|working|developing|building|hands[\s-]on|professional|industry|background|programming|software|engineering)\b/i;

/**
 * The most experience the posting insists on. Phrases like "in business for 20
 * years" are left out, and preferences count only when nothing is required:
 * "4-6 years preferred" still says who the job is for. Null when it does not say.
 */
export function requiredYears(description: string): number | null {
    let most: number | null = null;
    let preferred: number | null = null;
    let optionalSection = false;
    for (const line of description.split("\n")) {
        const heading = line.trim().length <= 90 && !/\d/.test(line);
        if (heading && OPTIONAL_HEADING.test(line)) {
            // "Good to have skills: NA" is complete, and the next line is about something else.
            optionalSection = !/:\s*\S/.test(line);
            continue;
        }
        if (heading && (NEW_SECTION.test(line) || /:\s*$/.test(line))) optionalSection = false;
        for (const match of line.matchAll(YEARS)) {
            const before = line.slice(0, match.index);
            const after = line.slice(match.index + match[0].length).split(/[.;•]/)[0]!.slice(0, 80);
            const insists = INSISTS.test(before);
            if (/\bup to\s*$/i.test(before) || /^\W*(old|of age|(of )?(full[\s-]?time )?education|of difference|contract|fixed)\b/i.test(after)) continue;
            if (HISTORY.test(before) && !(/^\W*(of|in|as|working)\b/i.test(after) && ABOUT_WORK.test(after)) && !/^\W*(\S+\s+){0,6}?(experience|exp)\b/i.test(after)) continue;
            if (/\b(we|our|we['’]ve|company|founded)\b[^.]{0,60}$/i.test(before) && !insists && !/\b(candidates?|someone|you|looking|seeking)\b/i.test(before)) continue;
            const exact = Boolean(match[1] || match[3] || match[4]);
            const alone = before.length + after.length <= 30;
            if (!insists && !exact && !alone && !ABOUT_WORK.test(after)) continue;
            const word = NUMBER_WORDS.indexOf(match[2]!.toLowerCase());
            const years = word >= 0 ? word : Number(match[2]);
            if (years > 20) continue;
            const optional = OPTIONAL.test(after) || (optionalSection ? !/\bminimum\b/i.test(before) : !insists && OPTIONAL.test(before));
            if (optional) preferred = Math.min(preferred ?? years, years);
            else most = Math.max(most ?? years, years);
        }
    }
    return most ?? preferred;
}

export interface CandidateFit {
    families: ReadonlySet<RoleFamily>;
    targetTitles: string[];
    /** Every title that was asked for names an internship, so other jobs do not fit. */
    internshipsOnly: boolean;
    years: number | null;
    hasPhd: boolean;
    hasMba: boolean;
    country: string | null;
    places: string[];
    willingToRelocate: boolean;
    remoteOnly: boolean;
}

/** Uses only what the candidate saved. Loop titles narrow the role, never the experience. */
/** "Intern" or "Fresher" names a level and not a kind of work, so it says nothing about which jobs fit. */
const LEVEL_WORDS = /\b(interns?|internships?|trainees?|freshers?|graduates?|new grads?|apprentices?|entry[\s-]level|junior|jr|associate|summer|winter|roles?|jobs?|\d+)\b/gi;
const INTERNSHIP = /\b(interns?|internships?)\b/i;
const namesWork = (title: string): boolean => /\p{L}/u.test(title.replace(LEVEL_WORDS, ""));

export function buildCandidateFit(candidate: CandidateContext, targetTitles: string[] = []): CandidateFit {
    const own = [...(candidate.targetRoles ?? []), candidate.currentTitle ?? ""].map((title) => title.trim()).filter(Boolean);
    const wanted = targetTitles.filter(namesWork);
    const titles = wanted.length > 0 ? wanted : own.filter(namesWork);
    const degrees = (candidate.educations ?? []).map((education) => education.degree ?? "").join(" ");
    return {
        families: new Set(titles.map(classifyRole).filter((family) => family !== "other")),
        targetTitles: titles,
        internshipsOnly: targetTitles.length > 0 && targetTitles.every((title) => INTERNSHIP.test(title)),
        years: typeof candidate.yearsOfExperience === "number" ? candidate.yearsOfExperience : null,
        hasPhd: /ph\.?\s?d|doctor/i.test(degrees),
        hasMba: /\bmba\b|business administration/i.test(degrees),
        country: candidate.country?.trim() || null,
        places: [candidate.city, ...(candidate.preferredLocations ?? [])].map((place) => place?.trim().toLowerCase() ?? "").filter(Boolean),
        willingToRelocate: candidate.willingToRelocate !== false,
        remoteOnly: candidate.remoteOnly === true,
    };
}

export interface JobFacts {
    title: string;
    location: string;
    /** Every place the job is offered in, when the source lists more than one. */
    allLocations?: string | null;
    workMode?: string | null;
    description?: string | null;
    publishedAt?: Date | string | null;
}

export type UnsuitableReason = "role" | "seniority" | "experience" | "location" | "qualification" | "age" | "vacancy" | "skills";
export interface Unsuitable { reason: UnsuitableReason; message: string }

/** 0 to 100. */
export function roleFitScore(fit: CandidateFit, title: string): number {
    if (fit.targetTitles.length === 0) return 75;
    const lower = title.toLowerCase();
    if (fit.targetTitles.some((target) => lower.includes(target.toLowerCase()))) return 100;
    const family = classifyRole(title);
    if (fit.families.has(family)) return 90;
    const related = Math.max(0, ...[...fit.families].map((own) => RELATED[own]?.[family] ?? 0));
    if (related > 0) return related;
    // Only for fields without a family of their own, for example "Chef".
    if (fit.families.size === 0) {
        const words = new Set(lower.split(/[^\p{L}\p{N}]+/u).filter((word) => word.length > 2));
        if (fit.targetTitles.some((target) => target.toLowerCase().split(/[^\p{L}\p{N}]+/u).some((word) => word.length > 2 && words.has(word)))) return 75;
    }
    return 20;
}

const REGION_LOCKED = /\b(must|need to|required to|have to)\b[^.\n]{0,40}\b(reside|live|located|based|work)\b[^.\n]{0,20}\b(us|u\.s\.?|usa|united states|uk|united kingdom|canada|europe|eu|australia)\b/i;

export function canReach(fit: CandidateFit, job: JobFacts): boolean {
    if (!fit.country) return true;
    const places = job.allLocations || job.location;
    const remote = /remote/i.test(job.workMode ?? "");
    const place = classifyLocation(places, remote);
    if (fit.remoteOnly && !place.isRemote) return false;

    if (!/^(india|ind|in)$/i.test(fit.country)) {
        const alias = locationAliases(fit.country).map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
        return new RegExp(`\\b(${alias})\\b`, "i").test(places) || (place.isRemote && !place.isIndia && !FOREIGN_REGION.test(places));
    }
    if (!place.indiaCompatible) return false;
    if (!place.isIndia) {
        // "Remote" alone often hides a region that only the title or the text mentions.
        return !FOREIGN_REGION.test(job.title) && !REGION_LOCKED.test(job.description ?? "");
    }
    if (place.isRemote || fit.willingToRelocate || fit.places.length === 0) return true;
    return fit.places.some((own) => locationAliases(own).some((alias) => places.toLowerCase().includes(alias)));
}

/** Leave out a rule the candidate has overridden, for example by searching another country. */
export function findUnsuitable(fit: CandidateFit, job: JobFacts, ignore: readonly UnsuitableReason[] = [], now = Date.now()): Unsuitable | null {
    const applies = (reason: UnsuitableReason) => !ignore.includes(reason);

    if (applies("age") && job.publishedAt) {
        const days = Math.floor((now - new Date(job.publishedAt).getTime()) / 86_400_000);
        if (days > MAX_POSTING_AGE_DAYS) return { reason: "age", message: `It was posted ${days} days ago and is probably no longer being filled.` };
    }
    if (applies("vacancy") && NOT_A_VACANCY.test(job.title)) {
        return { reason: "vacancy", message: "It collects resumes for later and is not an open position." };
    }
    if (applies("role") && roleFitScore(fit, job.title) < 50) {
        return { reason: "role", message: `It is not the kind of role you are looking for (${fit.targetTitles.join(", ")}).` };
    }
    if (applies("location") && !canReach(fit, job)) {
        return { reason: "location", message: `Its location (${job.location || "not stated"}) is not open to candidates in ${fit.country}.` };
    }
    if (applies("qualification")) {
        if (/\bph\.?\s?d\b/i.test(job.title) && !fit.hasPhd) return { reason: "qualification", message: "It is for PhD candidates." };
        if (/\bmba\b/i.test(job.title) && !fit.hasMba) return { reason: "qualification", message: "It is for MBA candidates." };
    }
    const seniority = classifySeniority(job.title);
    if (applies("seniority") && fit.internshipsOnly && seniority.level !== "intern") {
        return { reason: "seniority", message: "It is not an internship." };
    }
    if (fit.years !== null) {
        if (applies("seniority")) {
            if (seniority.minYears !== null && seniority.minYears > fit.years + 1) {
                return { reason: "seniority", message: `It is a ${seniority.level}-level role, and you have ${fit.years} years of experience.` };
            }
            if (seniority.level === "intern" && fit.years > 2) {
                return { reason: "seniority", message: `It is an internship, and you have ${fit.years} years of experience.` };
            }
        }
        // A title such as "Developer, 7 to 8 yrs" needs no further context.
        const inTitle = job.title.match(/(\d{1,2})\s*\+?\s*(?:(?:-|–|to)\s*\d{1,2}\s*)?(?:years?|yrs?)\b/i);
        const required = inTitle ? Number(inTitle[1]) : seniority.level === "intern" ? null : requiredYears(job.description ?? "");
        if (applies("experience") && required !== null && required > fit.years + 1) {
            return { reason: "experience", message: `It asks for ${required}+ years of experience, and you have ${fit.years}.` };
        }
    }
    return null;
}

/** Fewer shared skills than this and a job outside the candidate's own field is only a keyword coincidence. */
const MIN_SKILLS_IN_RELATED_FIELD = 3;

/** Checks the skills found by the matcher. */
export function findSkillGap(fit: CandidateFit, title: string, matched: number, missing: number): Unsuitable | null {
    if (fit.targetTitles.length === 0) return null;
    const ownField = roleFitScore(fit, title) >= 90;
    if (ownField ? matched === 0 && missing > 0 : matched < MIN_SKILLS_IN_RELATED_FIELD) {
        return { reason: "skills", message: matched === 0 ? "It uses none of your skills." : `It uses only ${matched} of your skills.` };
    }
    return null;
}

/** The same vacancy is often published several times, once per requisition. */
export function vacancyKey(job: { title: string; company: string; location?: string | null }): string {
    const clean = (value: string) => value.toLowerCase().replace(/\bcopy( \d+)?\b/g, "").replace(/[^\p{L}\p{N}+#]+/gu, " ").trim();
    return `${clean(job.company)}|${clean(job.title)}|${clean((job.location ?? "").split(/[,|-]/)[0]!)}`;
}

/** Points a job loses for each better job of the same employer above it. */
const SAME_EMPLOYER_PENALTY = 3;

/** Best matches first, without letting one large employer fill the page. */
export function diversify<T>(items: T[], score: (item: T) => number, employer: (item: T) => string): T[] {
    const seen = new Map<string, number>();
    return [...items]
        .sort((a, b) => score(b) - score(a))
        .map((item) => {
            const key = employer(item).trim().toLowerCase();
            const above = seen.get(key) ?? 0;
            seen.set(key, above + 1);
            return { item, rank: score(item) - above * SAME_EMPLOYER_PENALTY };
        })
        .sort((a, b) => b.rank - a.rank)
        .map(({ item }) => item);
}
