import { classifySeniority, isTechnicalRole, requiredYears } from "../../matching/job-suitability.js";

/**
 * "Go", "Node" and "Express" are also ordinary words, so on their own they count
 * only as capitalised names beside another technology. These patterns are case
 * sensitive, so text must not be lowercased before it is checked.
 */
const LANGUAGE = "(?:Python|Java(?:Script)?|TypeScript|Rust|C\\+\\+|C#|C|Kotlin|Scala|Ruby|PHP|Swift|Bash|SQL|Node(?:\\.?js)?|React|Docker)";
const LIST = "(?:\\s*[,/|;•]\\s*(?:and\\s+|or\\s+)?|\\s+(?:and|or)\\s+)";
const GO = new RegExp([
    "\\b[Gg]olang\\b", "\\bGOLANG\\b",
    `(?<![\\w+#.])${LANGUAGE}${LIST}Go\\b(?![-\\w])(?!\\s+to\\b)`,
    `\\bGo${LIST}${LANGUAGE}(?![\\w])`,
    "\\b[Gg]o\\s+(?:developer|engineer|backend|programming|microservices?|Developer|Engineer|Backend)\\b",
    "\\b(?:written|built|coding|programming|services|experience|proficien\\w+|fluen\\w+|expertise)\\s+(?:in|with)\\s+Go\\b(?![-\\w])(?!\\s+to\\b)",
].join("|"));

export const KNOWN_TECH_SKILLS: Array<{ name: string; pattern: RegExp }> = [
    { name: "TypeScript", pattern: /\btypescript\b|\bJS\s*[/,]\s*TS\b|\bTS\s*[/,]\s*(?:JS|React|Node)\b/i },
    { name: "JavaScript", pattern: /\bjavascript\b|(?<!\.|next |node |react |vue )\bjs\b/i },
    { name: "React", pattern: /\b(?:[Rr]eact|REACT)(?:\.?(?:js|JS))\b|\bReact\b(?!\s+(?:to|quickly|well)\b)|\bREACT\b|\breact\s+(?:native|developer|engineer|components?|hooks|frontend)\b|\breact(?:\s+(?:and|or)\s+|\s*[,/]\s*)(?:typescript|javascript|node|next|redux|vue|angular)|(?:typescript|javascript|html|css)\s*[,/]\s*react\b/ },
    { name: "Next.js", pattern: /\bnext[\s.]?js\b/i },
    { name: "Node.js", pattern: /\b(?:[Nn]ode|NODE)[\s.]?(?:js|JS|Js)\b|\bNode\b(?=\s*(?:[,/|;•)]|$|and\b|[Dd]eveloper|[Ee]ngineer|[Bb]ackend))/m },
    { name: "Python", pattern: /\bpython\b/i },
    { name: "Java", pattern: /\bjava\b(?!script)/i },
    { name: "C++", pattern: /\bc\+\+/i },
    { name: "C#", pattern: /\bc#|\bcsharp\b/i },
    { name: "Go", pattern: GO },
    { name: "Rust", pattern: /\brust\b/i },
    { name: "PostgreSQL", pattern: /\bpostgres(?:ql)?\b/i },
    { name: "MySQL", pattern: /\bmysql\b/i },
    { name: "MongoDB", pattern: /\bmongodb\b|\bmongo\b/i },
    { name: "Redis", pattern: /\bredis\b/i },
    { name: "GraphQL", pattern: /\bgraphql\b/i },
    { name: "REST", pattern: /\b(?:REST|[Rr]est)(?:ful|FUL)\b|\bREST\b(?=\s*(?:[,/|;).]|$|and\b|or\b|API|api|[Ww]eb|[Ss]ervices?|[Ee]ndpoints?|based|architecture))|\b[Rr]est[\s-]?(?:api|API)s?\b|\b[Rr]est[\s-]endpoints?\b/m },
    { name: "Docker", pattern: /\bdocker\b/i },
    { name: "Kubernetes", pattern: /\bkubernetes\b|\bk8s\b/i },
    { name: "AWS", pattern: /\baws\b|amazon\s+web\s+services/i },
    { name: "GCP", pattern: /\bgcp\b|google\s+cloud/i },
    { name: "Azure", pattern: /\bazure\b/i },
    { name: "Tailwind CSS", pattern: /\btailwind(?:\s*css)?\b/i },
    { name: "HTML", pattern: /\bhtml5?\b/i },
    { name: "CSS", pattern: /\bcss3?\b/i },
    { name: "Git", pattern: /\bgit\b(?!lab|hub)/i },
    { name: "Kafka", pattern: /\bkafka\b/i },
    { name: "RabbitMQ", pattern: /\brabbitmq\b/i },
    { name: "Elasticsearch", pattern: /\belasticsearch\b/i },
    { name: "Microservices", pattern: /\bmicroservices?\b/i },
    { name: "System Design", pattern: /\bsystem\s+design\b/i },
    { name: "Distributed Systems", pattern: /\bdistributed\s+systems?\b/i },
    { name: "FastAPI", pattern: /\bfastapi\b/i },
    { name: "Django", pattern: /\bdjango\b/i },
    { name: "Flask", pattern: /\bflask\b/i },
    { name: "Spring Boot", pattern: /\bspring\s*(?:boot|framework|mvc|cloud|security|data)\b/i },
    { name: "Prisma", pattern: /\bprisma\b/i },
    { name: "Playwright", pattern: /\bplaywright\b/i },
    { name: "Cypress", pattern: /\bcypress\b/i },
    { name: "Jest", pattern: /\bjest\b/i },
    { name: "Linux", pattern: /\blinux\b/i },
    { name: "Vue.js", pattern: /\bvue(?:\.js|js)?\b/i },
    { name: "Angular", pattern: /\bangular\b/i },
    { name: "SQL", pattern: /\bsql\b/i },
    { name: "CI/CD", pattern: /\bci\/?cd\b/i },
    { name: "Terraform", pattern: /\bterraform\b/i },
];

/** Named only in titles: in a description they are often one of several choices. */
const TITLE_PLATFORMS: Array<{ name: string; pattern: RegExp; knownBy: string[] }> = [
    { name: ".NET", pattern: /\.net\b|\bdot\s?net\b/i, knownBy: [".net", "asp.net", ".net core", "dotnet", "c#"] },
    { name: "iOS", pattern: /\bios\b/i, knownBy: ["ios", "swift", "swiftui", "objective-c"] },
    { name: "Android", pattern: /\bandroid\b/i, knownBy: ["android", "kotlin", "jetpack compose"] },
    { name: "PHP", pattern: /\bphp\b|\blaravel\b/i, knownBy: ["php", "laravel"] },
    { name: "Ruby", pattern: /\bruby\b|\brails\b/i, knownBy: ["ruby", "ruby on rails", "rails"] },
    { name: "Scala", pattern: /\bscala\b/i, knownBy: ["scala"] },
    { name: "Salesforce", pattern: /\bsalesforce\b/i, knownBy: ["salesforce", "apex"] },
    { name: "SAP", pattern: /\bsap\b|\babap\b/i, knownBy: ["sap", "abap"] },
    { name: "ServiceNow", pattern: /\bservice\s?now\b/i, knownBy: ["servicenow"] },
];

/** The technologies that a title is about, when the candidate knows none of them. "Fullstack Engineer (.Net)" is a .NET job. */
export function unknownTitleStack(title: string, candidateSkills: string[]): string[] {
    if (!isTechnicalRole(title)) return [];
    const own = new Set(candidateSkills.flatMap((skill) => [skill.trim().toLowerCase(), canonicalSkill(skill).toLowerCase()]));
    const named = [
        ...TITLE_PLATFORMS.filter(({ pattern }) => pattern.test(title)).map(({ name, knownBy }) => ({ name, known: knownBy.some((skill) => own.has(skill)) })),
        ...KNOWN_TECH_SKILLS.filter(({ pattern }) => pattern.test(title)).map(({ name }) => ({ name, known: own.has(name.toLowerCase()) })),
    ];
    return named.some(({ known }) => known) ? [] : named.map(({ name }) => name);
}

/** Technologies a posting names, or none when the job itself is not technical. */
export function detectJobSkills(title: string, description: string): string[] {
    if (!isTechnicalRole(title)) return [];
    const text = `${title}\n${description}`;
    return KNOWN_TECH_SKILLS.filter(({ pattern }) => pattern.test(text)).map(({ name }) => name).slice(0, 20);
}

function escapeRegex(str: string): string {
    return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Short names that are clear in a list of skills but not in a sentence. */
const SKILL_ALIASES: Record<string, string> = { go: "Go", node: "Node.js", ts: "TypeScript", js: "JavaScript", rest: "REST", "rest api": "REST", "rest apis": "REST", postgres: "PostgreSQL", k8s: "Kubernetes" };

/** "NextJS" and "next.js" are the same skill. Other skills keep the candidate's spelling. */
export function canonicalSkill(skill: string): string {
    const alias = SKILL_ALIASES[skill.trim().toLowerCase()];
    if (alias) return alias;
    const known = KNOWN_TECH_SKILLS.find(({ name, pattern }) =>
        name.toLowerCase() === skill.toLowerCase() || skill.match(pattern)?.[0].length === skill.length);
    return known?.name ?? skill;
}

/** Whether a skill without its own pattern is named in the text. "C" is not in "C++" or "C#". */
function namesSkill(text: string, skill: string): boolean {
    return new RegExp(`(?<![a-z0-9])${escapeRegex(skill)}(?![a-z0-9+#])`, "i").test(text);
}

class MatchingService {
    /**
     * Legacy term-based query matching for backward compatibility.
     */
    match(
        query: string,
        jobTitle: string,
        company: string,
    ): string[] {
        const queryTerms = query
            .toLowerCase()
            .split(/\s+/)
            .filter(Boolean);

        const title = jobTitle.toLowerCase();
        const companyName = company.toLowerCase();

        return queryTerms.filter(
            (term) =>
                title.includes(term) ||
                companyName.includes(term),
        );
    }

    /**
     * Real skill matching against job description and title.
     * Identifies matched skills and missing skills deterministically without fabrication.
     */
    matchSkills(
        candidateSkills: string[] = [],
        jobText: string = "",
    ): {
        matchedSkills: string[];
        missingSkills: string[];
        score: number;
        reason: string;
    } {
        const text = jobText;
        const normalizedCandidate = Array.from(
            new Set(candidateSkills.map((s) => s.trim()).filter(Boolean))
        );

        // 1. Identify skills mentioned in the job text from known patterns
        const jobRequiredSkills: string[] = [];
        for (const skill of KNOWN_TECH_SKILLS) {
            if (skill.pattern.test(text)) {
                jobRequiredSkills.push(skill.name);
            }
        }

        // 2. Skills outside that list count when the job text names them. Known
        //    skills do not: "the rest of the team" is not a REST requirement.
        const knownNames = new Set(KNOWN_TECH_SKILLS.map((skill) => skill.name));
        const candidateNames = new Set<string>();
        for (const candSkill of normalizedCandidate) {
            const name = canonicalSkill(candSkill);
            candidateNames.add(name.toLowerCase());
            if (!knownNames.has(name) && namesSkill(text, name) && !jobRequiredSkills.some((s) => s.toLowerCase() === name.toLowerCase())) {
                jobRequiredSkills.push(name);
            }
        }

        // 3. Matched skills, in the candidate's own spelling
        const required = new Set(jobRequiredSkills.map((skill) => skill.toLowerCase()));
        const matchedSkills: string[] = [];
        const counted = new Set<string>();
        for (const candSkill of normalizedCandidate) {
            const name = canonicalSkill(candSkill).toLowerCase();
            if (!required.has(name) || counted.has(name)) continue;
            counted.add(name);
            matchedSkills.push(candSkill);
        }

        // 4. Missing skills (required by the job, not listed by the candidate)
        const missingSkills = jobRequiredSkills.filter((skill) => !candidateNames.has(skill.toLowerCase()));

        // 5. Calculate reliable skill score
        let score = 0;
        let reason = "";

        const totalSkills = matchedSkills.length + missingSkills.length;
        if (totalSkills > 0) {
            score = Math.round((matchedSkills.length / totalSkills) * 100);
            if (matchedSkills.length > 0 && missingSkills.length === 0) {
                reason = `All ${matchedSkills.length} required skills matched (${matchedSkills.slice(0, 5).join(", ")})`;
            } else if (matchedSkills.length > 0) {
                reason = `Matched ${matchedSkills.length} skills (${matchedSkills.slice(0, 4).join(", ")}); missing ${missingSkills.slice(0, 3).join(", ")}`;
            } else {
                reason = `No overlapping skills found; job demands ${missingSkills.slice(0, 4).join(", ")}`;
            }
        } else {
            // Job description has no specific tech keywords: match based on candidate skill presence in text
            if (matchedSkills.length > 0) {
                score = Math.min(90, 50 + matchedSkills.length * 15);
                reason = `Matched general skills: ${matchedSkills.join(", ")}`;
            } else {
                score = 30;
                reason = "No explicitly specified technical skills found in posting";
            }
        }

        return {
            matchedSkills,
            missingSkills,
            score: Math.max(0, Math.min(100, score)),
            reason,
        };
    }

    /**
     * Real experience match comparing candidate's actual years/level against job requirements.
     */
    matchExperience(
        candidateYears: number | null | undefined,
        jobText: string = "",
        candidateRoleTitle?: string | null,
        jobTitle?: string,
    ): {
        score: number;
        reason: string;
        expectedYears: number | null;
    } {
        const text = jobText.toLowerCase();

        // 1. Years the posting asks for, for example "3-5 years" or "4+ years"
        let expectedMin: number | null = requiredYears(jobText);
        const range = expectedMin === null ? null : text.match(new RegExp(`\\b${expectedMin}\\s*(?:-|–|to)\\s*(\\d{1,2})\\+?\\s*(?:years?|yrs?)`));
        let expectedMax: number | null = range ? parseInt(range[1]!, 10) : null;

        // 2. Otherwise the level in the title. Descriptions mention "senior" and
        //    "lead" about other people, so they are used only without a title.
        if (expectedMin === null) {
            const seniority = classifySeniority(jobTitle ?? jobText);
            expectedMin = seniority.minYears;
            if (seniority.level === "intern") expectedMax = 1;
            else if (seniority.level === "entry") expectedMax = 2;
            else if (seniority.level === "mid") expectedMax = 5;
        }

        // 3. Evaluate match
        const actualYears = typeof candidateYears === "number" && !isNaN(candidateYears)
            ? candidateYears
            : null;

        if (expectedMin !== null && actualYears !== null) {
            const max = expectedMax ?? expectedMin + 3;
            if (actualYears >= expectedMin && actualYears <= max + 1) {
                return {
                    score: 100,
                    reason: `Candidate experience (${actualYears} yrs) matches expected ${expectedMin}${expectedMax ? `-${expectedMax}` : "+"} yrs`,
                    expectedYears: expectedMin,
                };
            }
            if (actualYears === expectedMin - 1) {
                return {
                    score: 85,
                    reason: `Candidate experience (${actualYears} yrs) is very close to expected ${expectedMin}+ yrs`,
                    expectedYears: expectedMin,
                };
            }
            if (actualYears < expectedMin) {
                const diff = expectedMin - actualYears;
                const score = Math.max(30, 80 - diff * 20);
                return {
                    score,
                    reason: `Candidate has ${actualYears} yrs; job prefers ${expectedMin}+ yrs`,
                    expectedYears: expectedMin,
                };
            }
            // Overqualified
            return {
                score: 80,
                reason: `Candidate has ${actualYears} yrs; exceeds expected ${expectedMin} yrs`,
                expectedYears: expectedMin,
            };
        }

        // Seniority keyword match against candidate's current title if years not known
        if (candidateRoleTitle && expectedMin !== null) {
            const role = candidateRoleTitle.toLowerCase();
            const isSeniorRole = /senior|lead|principal|staff/i.test(role);
            if (expectedMin >= 5 && isSeniorRole) {
                return { score: 90, reason: "Candidate holds senior role matching job seniority", expectedYears: expectedMin };
            }
        }

        return {
            score: 80,
            reason: expectedMin ? `Job targets ~${expectedMin} yrs experience` : "Flexible experience criteria",
            expectedYears: expectedMin,
        };
    }

    /**
     * Real education match comparing degrees (B.Tech, MS, BS, Bachelor, Master).
     */
    matchEducation(
        candidateEducations: Array<{ degree: string; fieldOfStudy?: string | null }> = [],
        jobText: string = "",
    ): {
        score: number;
        reason: string;
    } {
        const text = jobText.toLowerCase();

        const requiresPhd = /\bph\.?d\b|\bdoctorate\b/i.test(text);
        const requiresMaster = /\bmaster'?s?\b|\bm\.s\b|\bm\.tech\b/i.test(text);
        const requiresBachelor = /\bbachelor'?s?\b|\bb\.tech\b|\bb\.e\b|\bb\.s\b|\bdegree\b/i.test(text);

        const candDegrees = candidateEducations.map((e) => (e.degree || "").toLowerCase());
        const hasPhd = candDegrees.some((d) => d.includes("phd") || d.includes("doctor"));
        const hasMaster = candDegrees.some((d) => d.includes("master") || d.includes("m.tech") || d.includes("ms"));
        const hasBachelor = candDegrees.some((d) => d.includes("bachelor") || d.includes("b.tech") || d.includes("b.e") || d.includes("bs") || d.includes("b.s"));

        if (requiresPhd) {
            if (hasPhd) return { score: 100, reason: "Meets PhD educational requirement" };
            if (hasMaster) return { score: 65, reason: "Job requires PhD; candidate holds Master's degree" };
            return { score: 40, reason: "Job requires PhD" };
        }

        if (requiresMaster) {
            if (hasPhd || hasMaster) return { score: 100, reason: "Meets Master's educational requirement" };
            if (hasBachelor) return { score: 75, reason: "Job prefers Master's; candidate holds Bachelor's" };
            return { score: 50, reason: "Job specifies Master's degree" };
        }

        if (requiresBachelor) {
            if (hasPhd || hasMaster || hasBachelor) {
                return { score: 100, reason: "Meets Bachelor's / Engineering degree requirement" };
            }
            if (candidateEducations.length > 0) {
                return { score: 85, reason: "Candidate holds relevant degree qualification" };
            }
            return { score: 60, reason: "Job specifies Bachelor's degree" };
        }

        // Job has no strict education filter
        if (candidateEducations.length > 0) {
            return { score: 95, reason: `Candidate has verified degree: ${candidateEducations[0].degree}` };
        }

        return { score: 85, reason: "Standard educational eligibility" };
    }

    /**
     * Real location and remote preference matching.
     */
    matchLocation(
        candidateLocation: string | null | undefined,
        preferredLocations: string[] = [],
        remotePreference: string | null | undefined,
        jobLocation: string = "",
        jobWorkMode?: string | null,
    ): {
        score: number;
        reason: string;
    } {
        const jobLoc = (jobLocation || "").toLowerCase();
        const mode = (jobWorkMode || "").toUpperCase();
        const isJobRemote = jobLoc.includes("remote") || jobLoc.includes("wfh") || mode === "REMOTE";

        const pref = (remotePreference || "HYBRID_OR_REMOTE").toUpperCase();

        if (pref === "REMOTE_ONLY") {
            if (isJobRemote) {
                return { score: 100, reason: "Position is fully Remote, matching Remote-only preference" };
            }
            return { score: 20, reason: `Position is on-site/hybrid in ${jobLocation}, mismatch with Remote-only preference` };
        }

        if (isJobRemote) {
            return { score: 95, reason: "Position offers full Remote flexibility" };
        }

        // Check if job matches candidate's specific city or preferred locations
        const allTargetLocs = [
            candidateLocation || "",
            ...preferredLocations,
        ].map((l) => l.toLowerCase().trim()).filter(Boolean);

        for (const target of allTargetLocs) {
            if (target && jobLoc.includes(target)) {
                return { score: 100, reason: `Position location (${jobLocation}) matches target location (${target})` };
            }
        }

        // Check major Indian tech hubs
        const indianHubs = ["bengaluru", "bangalore", "hyderabad", "pune", "mumbai", "delhi", "gurgaon", "noida", "chennai"];
        const jobIsIndiaHub = indianHubs.some((h) => jobLoc.includes(h));
        const candidateIsIndia = allTargetLocs.some((t) => t.includes("india") || indianHubs.some((h) => t.includes(h)));

        if (jobIsIndiaHub && candidateIsIndia) {
            return { score: 85, reason: `Position is located in target Indian tech hub (${jobLocation})` };
        }

        if (jobLoc.includes("india")) {
            return { score: 80, reason: "Position is located in India" };
        }

        return { score: 40, reason: `Location (${jobLocation}) is outside candidate's primary preferences` };
    }

    /**
     * Real role and title matching.
     */
    matchRole(
        targetRoles: string[] = [],
        jobTitle: string = "",
    ): {
        score: number;
        reason: string;
    } {
        if (!jobTitle) return { score: 0, reason: "Missing job title" };
        if (targetRoles.length === 0) return { score: 75, reason: "Flexible target roles" };

        const title = jobTitle.toLowerCase();
        const titleTokens = title.split(/[\s\-_/,\(\)]+/).filter((t) => t.length > 2);

        let bestScore = 0;
        let bestTarget = "";

        for (const role of targetRoles) {
            const roleLower = role.toLowerCase().trim();
            if (title === roleLower || title.includes(roleLower)) {
                return { score: 100, reason: `Exact target title match for "${role}"` };
            }

            const roleTokens = roleLower.split(/[\s\-_/,\(\)]+/).filter((t) => t.length > 2);
            const matches = roleTokens.filter((token) => titleTokens.includes(token));

            const tokenScore = Math.round((matches.length / Math.max(1, roleTokens.length)) * 100);
            if (tokenScore > bestScore) {
                bestScore = tokenScore;
                bestTarget = role;
            }
        }

        if (bestScore >= 75) {
            return { score: 90, reason: `Strong role alignment with target "${bestTarget}"` };
        }
        if (bestScore >= 50) {
            return { score: 75, reason: `Partial role alignment with target "${bestTarget}"` };
        }

        return { score: 35, reason: `Low title alignment with target roles (${targetRoles.join(", ")})` };
    }
}

export default new MatchingService();
