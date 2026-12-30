import path from "path";
import providerFactory from "../../core/llm/provider.factory.js";
import logger from "../../core/logger/logger.js";
import { INDIAN_LOCATION_ALIASES } from "../sources/indian-locations.js";
import { KNOWN_TECH_SKILLS, canonicalSkill } from "../agent/evaluation/matching.service.js";
import resumeExtractor from "./resume.extractor.js";
import resumeParser from "./resume.parser.js";
import { joinWrapped, parseCertifications, parseLanguages, parseProjects, type ExtractedCertification, type ExtractedLanguage, type ExtractedProject } from "./resume.sections.js";
import { findDateRange, findSingleDate, isPresent, parseResumeDate, type DateRange } from "./resume.dates.js";

export interface ExtractedExperience {
    company: string;
    title: string;
    location?: string;
    startDate?: string;
    endDate?: string;
    currentlyWorking?: boolean;
    description?: string;
}

export interface ExtractedEducation {
    degree: string;
    institution: string;
    fieldOfStudy?: string;
    grade?: string;
    startDate?: string;
    endDate?: string;
    currentlyStudying?: boolean;
}

/** Holds only what the resume says. A missing field stays undefined. Dates are ISO strings. */
export interface ExtractedResumeData {
    firstName?: string;
    middleName?: string;
    lastName?: string;
    email?: string;
    phone?: string;
    currentTitle?: string;
    currentCompany?: string;
    /** Only when the resume states it, for example "5+ years of experience". */
    yearsOfExperience?: number;
    city?: string;
    state?: string;
    country?: string;
    zipCode?: string;
    /** Only when the resume labels it as an address. */
    address?: string;
    github?: string;
    linkedin?: string;
    portfolio?: string;
    leetcode?: string;
    codeforces?: string;
    summary?: string;
    skills: Array<{ name: string; category?: string }>;
    experiences: ExtractedExperience[];
    educations: ExtractedEducation[];
    projects?: ExtractedProject[];
    certifications?: ExtractedCertification[];
    languages?: ExtractedLanguage[];
}

const LLM_TIMEOUT_MS = 30_000;
const ROLE = /\b(engineer|developer|intern|manager|analyst|designer|architect|consultant|scientist|lead|director|administrator|specialist|associate|programmer|tester|trainee|fellow|assistant|officer|founder|co-founder|sde|sdet|swe|head|coordinator|executive|technician|researcher|teacher|instructor|mentor|freelancer?|apprentice|advocate|writer|editor|accountant|recruiter|nurse|president|vp|cto|ceo|staff)\b/i;
const DEGREE = /(?<![\w.])(b\.?\s?tech|m\.?\s?tech|b\.\s?e\.?|be|m\.\s?e\.?|b\.?\s?sc|m\.?\s?sc|bs|b\.\s?s\.?|ms|m\.\s?s\.?|b\.?\s?a\.|b\.?\s?com|m\.?\s?com|bachelor(?:'?s)?|master(?:'?s)?|ph\.?\s?d|doctorate|mba|bba|bca|mca|diploma|associate(?:'?s)? degree|(?:higher|senior) secondary|secondary school|high school diploma|hsc|ssc|class\s(?:xi{0,2}|1[02])(?:th)?|1[02]th)(?![\w])/i;
const INSTITUTION = /\b(university|college|institute|school|academy|polytechnic|vidyalaya|vidyapeeth|iit|nit|iiit|bits|mit)\b/i;
const BULLET = /^\s*[-*•▪●◦‣]\s*/;

const STATES: Record<string, string> = Object.fromEntries([
    "Andhra Pradesh", "Assam", "Bihar", "Chhattisgarh", "Goa", "Gujarat", "Haryana", "Himachal Pradesh", "Jharkhand", "Karnataka", "Kerala",
    "Madhya Pradesh", "Maharashtra", "Odisha", "Punjab", "Rajasthan", "Tamil Nadu", "Telangana", "Uttar Pradesh", "Uttarakhand", "West Bengal",
].map((state) => [state.toLowerCase(), state]));
const CITIES = [...new Set([...Object.values(INDIAN_LOCATION_ALIASES).flat().filter((name) => name.length > 3), "coimbatore", "thiruvananthapuram", "trivandrum", "indore", "bhopal", "vadodara", "gandhinagar", "surat", "rajkot", "bhubaneswar", "visakhapatnam", "vizag", "mysore", "mysuru", "kozhikode", "lucknow", "kanpur", "patna", "navi mumbai", "thane", "ranchi", "raipur", "dehradun", "guwahati", "mangalore", "roorkee", "varanasi", "amritsar", "ludhiana"])]
    .sort((a, b) => b.length - a.length);
const COUNTRIES: Record<string, string> = {
    india: "India", "united states": "United States", usa: "United States", "u.s.a.": "United States", us: "United States", "united kingdom": "United Kingdom", uk: "United Kingdom",
    canada: "Canada", germany: "Germany", singapore: "Singapore", australia: "Australia", netherlands: "Netherlands", ireland: "Ireland", france: "France", "united arab emirates": "United Arab Emirates", uae: "United Arab Emirates",
};
const US_STATES = "AL|AK|AZ|AR|CA|CO|CT|DE|FL|GA|HI|ID|IL|IN|IA|KS|KY|LA|ME|MD|MA|MI|MN|MS|MO|MT|NE|NV|NH|NJ|NM|NY|NC|ND|OH|OK|OR|PA|RI|SC|SD|TN|TX|UT|VT|VA|WA|WV|WI|WY|DC";

const alternatives = (names: string[]) => names.map((name) => name.replace(/[.]/g, "\\.")).join("|");
const REGION = `(?:${alternatives([...Object.keys(STATES), ...Object.keys(COUNTRIES)])})`;
/** A known place at the end of a line, for example "Acme Pvt. Ltd. Surat, Gujarat". */
const TRAILING_PLACE = new RegExp(`[\\s,|(–-]+((?:(?:${alternatives(CITIES)})(?:\\s*,\\s*${REGION})*|${REGION}(?:\\s*,\\s*${REGION})*|[A-Z][A-Za-z.]+(?: [A-Z][a-z]+)?,\\s*(?:${US_STATES})|remote|hybrid)(?:\\s*[(,]\\s*(?:remote|hybrid|on-?site)\\)?)?)\\)?\\s*$`, "i");

const titleCase = (value: string) => value.toLowerCase().replace(/(^|[\s'’-])\p{L}/gu, (letter) => letter.toUpperCase());
const tidy = (value: string) => value.replace(/\s+/g, " ").replace(/^[\s|,;:•·–—-]+|[\s|,;:•·–—(-]+$/g, "").trim();
/** Keeps the tabs, which separate the columns of a line. */
const tidyLine = (value: string) => value.split("\t").map(tidy).filter(Boolean).join("\t");
const clean = <T extends object>(value: T): T => Object.fromEntries(Object.entries(value).filter(([, field]) => field !== undefined && field !== null && field !== "")) as T;

class ResumeParserService {
    async extractTextFromFile(filePath: string, originalName?: string): Promise<string> {
        try {
            return await resumeExtractor.extract(filePath, originalName || path.basename(filePath));
        } catch (error) {
            logger.warn("Resume text could not be extracted", { error: error instanceof Error ? error.message : String(error) });
            return "";
        }
    }

    /**
     * Reads the resume with fixed rules, and with the language model when one is
     * configured. The model's answers count only when the resume contains them.
     */
    async parseText(text: string): Promise<ExtractedResumeData> {
        if (!text?.trim()) return { skills: [], experiences: [], educations: [] };
        const rules = this.parseTextDeterministic(text);
        const provider = providerFactory.getProvider();
        // The model is there for layouts that the rules cannot follow, and it can take a long time to answer.
        if (this.isComplete(rules, text) || !provider.isConfigured()) return rules;

        try {
            const answer = await provider.generateJSON<Record<string, unknown>>(this.prompt(text), { temperature: 0, maxTokens: 8192, fast: true, timeoutMs: LLM_TIMEOUT_MS });
            return this.combine(rules, this.verify(answer, text));
        } catch (error) {
            logger.warn("Resume read without the language model", { error: error instanceof Error ? error.message.slice(0, 200) : String(error) });
            return rules;
        }
    }

    private isComplete(data: ExtractedResumeData, text: string): boolean {
        const { firstName, lastName, skills, experiences, educations, projects = [] } = data;
        const { sections } = resumeParser.split(text);
        // A graduate's resume may have no jobs, but a section that was not understood is another matter.
        const read = (lines: string[], entries: unknown[]) => lines.length === 0 || entries.length > 0;
        const datesIn = sections.experience.filter((line) => findDateRange(line)).length;
        return Boolean(firstName && lastName && skills.length > 0 && educations.length > 0)
            && (experiences.length > 0 || (sections.experience.length === 0 && projects.length > 0))
            && experiences.length >= datesIn
            && read(sections.projects, projects)
            && experiences.every((job) => job.title && job.company && job.startDate)
            && educations.every((course) => course.degree && course.institution);
    }

    private prompt(text: string): string {
        return `Extract the candidate's details from the resume below.
Copy values exactly as written. Use null for anything the resume does not state. Never guess gender, nationality, dates, grades or experience.
Dates: "YYYY-MM", or "YYYY" when no month is given. Use "Present" as endDate for a current job or course.
yearsOfExperience: only when the resume states a number of years.

Resume:
"""
${text.slice(0, 15000)}
"""

Return JSON with exactly this shape:
{"firstName":null,"middleName":null,"lastName":null,"currentTitle":null,"yearsOfExperience":null,"city":null,"state":null,"country":null,"zipCode":null,"summary":null,
"skills":["..."],
"experiences":[{"company":"","title":"","location":null,"startDate":null,"endDate":null,"description":null}],
"educations":[{"degree":"","institution":"","fieldOfStudy":null,"grade":null,"startDate":null,"endDate":null}],
"projects":[{"title":"","technologies":null,"description":null,"githubUrl":null,"liveUrl":null}],
"certifications":[{"name":"","issuer":null,"issuedAt":null}],
"languages":[{"name":"","proficiency":null}]}`;
    }

    /** Drops every value the resume does not contain. */
    private verify(answer: Record<string, unknown>, text: string): ExtractedResumeData {
        const letters = (value: string) => value.toLowerCase().replace(/[^\p{L}\p{N}+#]+/gu, " ").trim();
        const source = ` ${letters(text)} `;
        const compact = source.replace(/ /g, "");
        const stated = (value: unknown): string | undefined => {
            if (typeof value !== "string") return undefined;
            const name = tidy(value);
            return name && letters(name) && (source.includes(` ${letters(name)} `) || (name.length > 5 && compact.includes(letters(name).replace(/ /g, "")))) ? name : undefined;
        };
        /** Long text may be joined differently, but its words have to be the resume's. */
        const quoted = (value: unknown): string | undefined => {
            if (typeof value !== "string" || !value.trim()) return undefined;
            const words = letters(value).split(" ").filter((word) => word.length > 3);
            return words.filter((word) => source.includes(word)).length >= words.length * 0.9 ? value.trim() : undefined;
        };
        const date = (value: unknown) => {
            const iso = parseResumeDate(value);
            const year = iso?.slice(0, 4);
            return year && (text.includes(year) || new RegExp(`['’]${year.slice(2)}\\b`).test(text)) ? iso : undefined;
        };
        const list = (value: unknown): Array<Record<string, unknown>> => Array.isArray(value) ? value.filter((row) => row && typeof row === "object") : [];
        const years = typeof answer.yearsOfExperience === "number" && new RegExp(`(?<!\\d)${answer.yearsOfExperience}\\+?\\s*(?:years|yrs)`, "i").test(text) ? answer.yearsOfExperience : undefined;

        return clean({
            firstName: stated(answer.firstName),
            middleName: stated(answer.middleName),
            lastName: stated(answer.lastName),
            currentTitle: stated(answer.currentTitle),
            yearsOfExperience: years,
            city: stated(answer.city),
            state: stated(answer.state),
            country: stated(answer.country),
            zipCode: stated(answer.zipCode),
            summary: quoted(answer.summary),
            skills: (Array.isArray(answer.skills) ? answer.skills : [])
                .map((skill) => stated(typeof skill === "string" ? skill : (skill as { name?: unknown } | null)?.name))
                .filter((name): name is string => !!name && name.length <= 40)
                .map((name) => ({ name: canonicalSkill(name) })),
            experiences: list(answer.experiences).flatMap((row) => {
                const [company, title] = [stated(row.company), stated(row.title)];
                if (!company || !title) return [];
                const startDate = date(row.startDate);
                const currentlyWorking = isPresent(row.endDate) && !!startDate;
                return [clean({ company, title, location: stated(row.location), startDate, endDate: currentlyWorking ? undefined : date(row.endDate), currentlyWorking, description: quoted(row.description) })];
            }),
            educations: list(answer.educations).flatMap((row) => {
                const [degree, institution] = [stated(row.degree), stated(row.institution)];
                if (!degree || !institution) return [];
                const endDate = date(row.endDate);
                const startDate = date(row.startDate);
                return [clean({ degree, institution, fieldOfStudy: stated(row.fieldOfStudy), grade: stated(row.grade), startDate, endDate, currentlyStudying: this.isStudying(startDate, endDate, isPresent(row.endDate)) })];
            }),
            projects: list(answer.projects).flatMap((row) => {
                const title = stated(row.title);
                const link = (value: unknown) => (typeof value === "string" && /^https?:\/\//i.test(value) && text.includes(value) ? value : undefined);
                return title ? [clean({ title, technologies: quoted(row.technologies), description: quoted(row.description), githubUrl: link(row.githubUrl), liveUrl: link(row.liveUrl) })] : [];
            }),
            certifications: list(answer.certifications).flatMap((row) => {
                const name = stated(row.name);
                return name ? [clean({ name, issuer: stated(row.issuer), issuedAt: date(row.issuedAt) })] : [];
            }),
            languages: parseLanguages(list(answer.languages).flatMap((row) => (stated(row.name) ? [`${row.name} ${stated(row.proficiency) ?? ""}`] : []))),
        });
    }

    private isStudying(startDate: string | undefined, endDate: string | undefined, present: boolean): boolean {
        return present || (!!startDate && !!endDate && new Date(startDate) <= new Date() && new Date(endDate) > new Date());
    }

    private combine(rules: ExtractedResumeData, model: ExtractedResumeData): ExtractedResumeData {
        const known = new Set(model.skills.map(({ name }) => name.toLowerCase()));
        const listed = model.skills.map(({ name }) => name);
        const extra = rules.skills.filter(({ name }) => {
            const pattern = KNOWN_TECH_SKILLS.find((skill) => skill.name === name)?.pattern;
            return !known.has(name.toLowerCase()) && !(pattern && listed.some((skill) => pattern.test(skill)));
        });
        const longer = <T>(first: T[] = [], second: T[] = []) => (first.length >= second.length ? first : second);
        const hasName = model.firstName && model.lastName;
        const experiences = model.experiences.length >= rules.experiences.length ? model.experiences : rules.experiences;
        return clean({
            ...rules,
            ...clean({ ...model, firstName: undefined, middleName: undefined, lastName: undefined }),
            ...(hasName && !rules.lastName ? { firstName: titleCase(model.firstName!), middleName: model.middleName && titleCase(model.middleName), lastName: titleCase(model.lastName!) } : {}),
            // The rules know that a city belongs to a state and a country.
            city: rules.city ?? model.city,
            state: rules.state ?? model.state,
            country: rules.country ?? model.country,
            zipCode: rules.zipCode ?? model.zipCode,
            projects: longer(model.projects, rules.projects),
            certifications: longer(model.certifications, rules.certifications),
            languages: longer(model.languages, rules.languages),
            yearsOfExperience: rules.yearsOfExperience ?? model.yearsOfExperience,
            currentTitle: this.current(experiences)?.title ?? model.currentTitle ?? rules.currentTitle,
            currentCompany: this.current(experiences)?.company,
            skills: [...new Map([...model.skills, ...extra].map((skill) => [skill.name.toLowerCase(), skill])).values()],
            experiences,
            educations: model.educations.length >= rules.educations.length ? model.educations : rules.educations,
        });
    }

    /** The job held now, or else the latest one. */
    private current(experiences: ExtractedExperience[]): ExtractedExperience | undefined {
        return experiences.find((job) => job.currentlyWorking)
            ?? [...experiences].sort((a, b) => (b.endDate ?? b.startDate ?? "").localeCompare(a.endDate ?? a.startDate ?? ""))[0];
    }

    private parseTextDeterministic(text: string): ExtractedResumeData {
        const { header, sections } = resumeParser.split(text);
        const top = [...header.slice(0, 12), ...sections.contact.slice(0, 10)];
        const experiences = this.parseExperiences(sections.experience);
        const educations = this.parseEducations(sections.education);
        const latest = this.current(experiences);
        const email = text.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/)?.[0].toLowerCase();
        const years = text.match(/(?<![\d.])(\d{1,2}(?:\.\d+)?)\+?\s*(?:years|yrs)\.?\s+(?:of\s+)?(?:[\w-]+\s+){0,3}?(?:experience|exp)\b/i)?.[1];
        const summary = sections.summary.join(" ").replace(/\s+/g, " ").trim();

        return clean({
            ...this.parseName(header, email),
            email,
            phone: this.parsePhone(top.join("\n")) ?? this.parsePhone(text),
            ...this.parsePlace(top),
            ...this.parseLinks(text, top),
            currentTitle: latest?.title ?? this.parseHeadline(top),
            currentCompany: latest?.company,
            yearsOfExperience: years ? Number(years) : undefined,
            summary: summary ? summary.slice(0, 1500) : undefined,
            skills: resumeParser.parse(text).skills.map((name) => ({ name })),
            experiences,
            educations,
            projects: parseProjects(sections.projects, sections.links),
            certifications: parseCertifications(sections.certifications),
            languages: parseLanguages(sections.languages),
        });
    }

    /** "Priya" above "Raghavan": a first and a last name on their own lines. */
    private joinSplitName(lines: string[], email?: string): string[] {
        const [first, second, ...rest] = lines;
        // The space is lost when the letters are spread out: "SARADSOUZA" with sara.dsouza@example.com.
        const parts = email?.split("@")[0]!.split(/[^a-z]+/).filter(Boolean) ?? [];
        const joined = first?.trim() ?? "";
        if (parts.length === 2 && !joined.includes(" ") && joined.toLowerCase().replace(/[^a-z]/g, "") === parts.join("")) {
            return [`${joined.slice(0, parts[0]!.length)} ${joined.slice(parts[0]!.length)}`, second ?? "", ...rest];
        }
        const isWord = (line?: string) => !!line && /^\p{Lu}[\p{L}'’-]+$/u.test(line.trim());
        const account = email?.split("@")[0]!.replace(/[^a-z]/g, "") ?? "";
        const named = [first, second].some((line) => line && line.length > 2 && account.includes(line.trim().toLowerCase()));
        return isWord(first) && isWord(second) && named ? [`${first!.trim()} ${second!.trim()}`, ...rest] : lines;
    }

    private parseName(header: string[], email?: string): Pick<ExtractedResumeData, "firstName" | "middleName" | "lastName"> {
        for (const line of this.joinSplitName(header, email).slice(0, 5)) {
            const candidate = line.replace(/^(?:full\s+)?name\s*:\s*/i, "").split(/[|\t•·,]| [-–—] /)[0]!.replace(/^(?:mr|mrs|ms|dr|er)\.?\s+/i, "").trim();
            const words = candidate.split(/\s+/);
            if (words.length < 2 || words.length > 4 || candidate.length > 45) continue;
            if (!words.every((word) => /^\p{Lu}[\p{L}'’.-]*$/u.test(word) || /^(?:van|von|de|da|del|bin|al)$/i.test(word))) continue;
            if (/\b(resume|curriculum|vitae|contact|phone|email|address|page|science|technology|stack)\b/i.test(candidate) || ROLE.test(candidate) || INSTITUTION.test(candidate)) continue;
            if (this.parsePlace([candidate]).country) continue;
            const names = candidate === candidate.toUpperCase() ? words.map(titleCase) : words;
            const particle = names.findIndex((word, index) => index > 0 && /^(?:van|von|de|da|del|bin|al)$/i.test(word));
            const lastAt = particle > 0 ? particle : names.length - 1;
            return clean({ firstName: names[0], middleName: names.slice(1, lastAt).join(" ") || undefined, lastName: names.slice(lastAt).join(" ") });
        }
        return {};
    }

    private parsePhone(text: string): string | undefined {
        for (const match of text.matchAll(/(?<![\w/.-])\+?\(?\d[\d ().-]{7,18}\d(?![\w/])/g)) {
            const digits = match[0].replace(/\D/g, "");
            const isDates = /(?:19|20)\d{2}\s*[-–. ]+\s*(?:19|20)\d{2}/.test(match[0]);
            if (digits.length >= 10 && digits.length <= 14 && !isDates) return match[0].trim();
        }
        return undefined;
    }

    /** Reads only the lines about the candidate: an employer's city is not the candidate's home. */
    private parsePlace(lines: string[]): Pick<ExtractedResumeData, "city" | "state" | "country" | "zipCode" | "address"> {
        const text = lines.map((line) => line.replace(/\S+@\S+|https?:\/\/\S+/g, " ")).join("\n");
        const find = (names: string[]) => names.find((name) => new RegExp(`(?<![\\w@/.-])${name.replace(/\./g, "\\.")}(?![\\w@/-])`, name === "us" ? "" : "i").test(text));
        const american = text.match(new RegExp(`\\b([A-Z][A-Za-z.]+(?: [A-Z][a-z]+){0,2}),\\s*(${US_STATES})\\b(?!\\w)`));
        const city = find(CITIES);
        const state = find(Object.keys(STATES));
        const country = find(Object.keys(COUNTRIES).filter((name) => name !== "us"));
        if (american && !city) return clean({ city: american[1], state: american[2], country: "United States", zipCode: this.parseZip(text, "United States") });
        if (!city && country) {
            const named = text.match(new RegExp(`([A-Z][a-z]+(?: [A-Z][a-z]+)?),\\s*(?:[A-Z][A-Za-z ]+,\\s*)?${country}`, "i"));
            if (named && /^[A-Z]/.test(named[1]!)) return { city: named[1], country: COUNTRIES[country] };
        }
        const zipCode = this.parseZip(text, country ? COUNTRIES[country] : city || state ? "India" : undefined);
        return clean({
            zipCode,
            address: text.match(/\baddress\s*:\s*([^\n|]{10,150})/i)?.[1]!.trim(),
            city: city && titleCase({ bangalore: "bengaluru", gurugram: "gurgaon", bombay: "mumbai", madras: "chennai", calcutta: "kolkata" }[city] ?? city),
            state: state && STATES[state],
            country: country ? COUNTRIES[country] : city || state ? "India" : undefined,
        });
    }

    private parseZip(text: string, country?: string): string | undefined {
        if (country === "India") return text.match(/(?<![\d+-]|\d )[1-9]\d{2} ?\d{3}(?![\d-]| \d)/)?.[0].replace(" ", "");
        if (country === "United States") return text.match(new RegExp(`\\b(?:${US_STATES})\\s+(\\d{5}(?:-\\d{4})?)\\b`))?.[1];
        return undefined;
    }

    private parseLinks(text: string, top: string[]) {
        const link = (pattern: RegExp) => {
            const found = text.match(pattern)?.[0].replace(/[).,;/]+$/, "");
            return found && (/^https?:/i.test(found) ? found : `https://${found}`);
        };
        const name = this.parseName(top);
        const labelled = text.match(/(?:portfolio|website|personal site)\s*:?\s*((?:https?:\/\/)?(?:[a-z0-9-]+\.)+[a-z]{2,}(?:\/[^\s|,)]*)?)/i)?.[1];
        const own = [...text.matchAll(/https?:\/\/(?:[a-z0-9-]+\.)+[a-z]{2,}(?:\/[^\s|,)]*)?/gi)].map(([url]) => url)
            .find((url) => [name.firstName, name.lastName].some((part) => part && part.length > 3 && new URL(url).hostname.includes(part.toLowerCase())));
        const inHeader = top.join(" ").replace(/\S+@\S+/g, " ").match(/(?:https?:\/\/)?(?:[a-z0-9-]+\.)+(?:dev|me|io|app|in|com|tech|xyz|net|org|site)\b(?:\/[^\s|,)]*)?/gi) ?? [];
        const PROFILE_SITE = /(?:github|gitlab|linkedin|leetcode|codeforces|codechef|hackerrank|kaggle|twitter|x|medium|stackoverflow|facebook|instagram)\.com|codechef|google\.com/i;
        const portfolio = [labelled, own, ...inHeader].find((url) => url && !PROFILE_SITE.test(url))?.replace(/[).,;/]+$/, "");
        return {
            github: link(/(?:https?:\/\/)?(?:www\.)?github\.com\/[a-zA-Z0-9-]+(?=[\s/),|;]|$)/im),
            linkedin: link(/(?:https?:\/\/)?(?:[a-z]{2,3}\.)?linkedin\.com\/in\/[\w%-]+/i),
            leetcode: link(/(?:https?:\/\/)?(?:www\.)?leetcode\.com\/(?:u\/)?[\w-]+/i),
            codeforces: link(/(?:https?:\/\/)?(?:www\.)?codeforces\.com\/profile\/[\w.-]+/i),
            portfolio: portfolio && (/^https?:/i.test(portfolio) ? portfolio : `https://${portfolio}`),
        };
    }

    private parseHeadline(top: string[]): string | undefined {
        return top.slice(0, 5).map((line) => tidy(line.split("|")[0]!)).find((line) => ROLE.test(line) && line.length < 70 && !line.endsWith(".") && !/@|https?:/.test(line));
    }

    /** Splits "Title | Company (City)" and similar forms. */
    private splitJob(source: string): { title?: string; company?: string; location?: string; rest?: string } {
        let text = tidyLine(source.replace(/\(\s*\)/g, ""));
        const place = ` ${text}`.match(TRAILING_PLACE);
        const location = place ? tidy(place[1]!) : undefined;
        if (location) text = tidyLine(` ${text}`.slice(0, place!.index));
        if (!text) return { location };
        const parts = text.split(/\s*[|\t•·]\s*|\s+(?:[-–—]|at|@)\s+/).map(tidy).filter(Boolean);
        if (parts.length === 1 && ROLE.test(text)) {
            const comma = text.split(/,\s+/);
            // "Software Engineer, Acme" but not "SDE Intern MERN Stack, Redis, Kafka"
            if (comma.length === 2 && comma.filter((part) => ROLE.test(part)).length === 1 && resumeParser.extractKeywords(text).length === 0) parts.splice(0, 1, ...comma.map(tidy));
        }
        if (parts.length >= 2) {
            const titleAt = Math.max(0, parts.findIndex((part) => ROLE.test(part)));
            // "SDE Intern    React, Redis, SQL": a list of technologies is not the employer.
            const isTech = (part: string) => part.includes(",") && resumeParser.extractKeywords(part).length >= 2;
            const others = parts.filter((part, index) => index !== titleAt && !isTech(part));
            const rest = parts.filter((part, index) => index !== titleAt && isTech(part)).join(", ") || undefined;
            return { title: parts[titleAt], company: others[0], location: location ?? others[1], rest };
        }
        if (!ROLE.test(text)) return { company: text || undefined, location };
        // "SDE Intern MERN Stack, Redis": the technologies after the role are not part of the title.
        const role = text.match(new RegExp(`^.*?${ROLE.source}(?:\\s+(?:intern|trainee|lead|manager|engineer|developer|[IV]{1,3}|\\d))*(?=\\s|$|,)`, "i"))?.[0];
        const rest = role ? tidy(text.slice(role.length)) : "";
        return rest && rest.includes(",") ? { title: role, rest, location } : { title: text, location };
    }

    private parseExperiences(lines: string[]): ExtractedExperience[] {
        const ranges = lines.map((line) => (BULLET.test(line) ? null : findDateRange(line)));
        const entries: Array<{ job: ReturnType<ResumeParserService["splitJob"]>; dates: DateRange | null; from: number; to: number }> = [];
        /** A short line that could name a job: not a bullet, a sentence or the wrapped end of one. */
        const isHeader = (index: number) => {
            const line = lines[index];
            if (!line || BULLET.test(line) || ranges[index] || line.length >= 110) return false;
            const sentence = /[.;]$/.test(line.replace(/\b(?:ltd|inc|pvt|co|corp)\.$/i, ""));
            return !sentence && /^(?:[\p{Lu}\d(]|[a-z]+[A-Z])/u.test(line);
        };

        /** False when the line may be the wrapped end of the long bullet point above it. */
        const startsAfter = (index: number, taken: number) => {
            const above = lines[index - 1];
            return !above || index - 1 <= taken || above.endsWith(".") || above.length < 75;
        };

        for (let index = 0; index < lines.length; index++) {
            const dates = ranges[index];
            const line = lines[index]!;
            const taken = entries.at(-1)?.to ?? -1;
            if (dates) {
                let from = index;
                let to = index;
                const job = this.splitJob(line.replace(dates.text, " "));
                const fill = (other: ReturnType<ResumeParserService["splitJob"]>) => {
                    // Two names without a role word: the first one read is the company.
                    if (!job.title && job.company && !other.title) other = { ...other, title: other.company, company: undefined };
                    job.title ??= other.title;
                    job.company ??= other.company;
                    job.location ??= other.location;
                    job.rest ??= other.rest;
                };
                const complete = () => !!job.title && !!job.company;
                const nothingOnLine = !job.title && !job.company;
                // The line above holds the job when the dates stand alone; otherwise the second half usually follows.
                if (nothingOnLine && index - 1 > taken && isHeader(index - 1)) fill(this.splitJob(lines[(from = index - 1)]!));
                // "Backend Engineer" above "Acme · Pune  Jan 2023 – Present"; the line below is then the first bullet point.
                const isRole = (at: number) => isHeader(at) && ROLE.test(lines[at]!) && lines[at]!.split(/\s+/).length <= 8;
                if (!job.title && !nothingOnLine && index - 1 > taken && isRole(index - 1) && startsAfter(index - 1, taken)) fill(this.splitJob(lines[(from = index - 1)]!));
                if (!complete() && !nothingOnLine && isHeader(index + 1)) fill(this.splitJob(lines[(to = index + 1)]!));
                if (!complete() && from - 1 > taken && isHeader(from - 1) && startsAfter(from - 1, taken)) fill(this.splitJob(lines[--from]!));
                if (!complete() && to === index && isHeader(index + 1)) fill(this.splitJob(lines[(to = index + 1)]!));
                entries.push({ job, dates, from, to });
                index = to;
            } else if (!BULLET.test(line) && ranges.every((range) => !range)) {
                // A section without any dates.
                const job = this.splitJob(line);
                if (job.title && job.company && line.length < 120) entries.push({ job, dates: null, from: index, to: index });
            }
        }

        return entries.flatMap((entry, position) => {
            const { job, dates } = entry;
            if (!job.title || !job.company) return [];
            const end = entries[position + 1]?.from ?? lines.length;
            const details = this.joinBullets([...(job.rest ? [job.rest] : []), ...lines.slice(entry.to + 1, end)]);
            return [clean({
                title: job.title, company: job.company, location: job.location,
                startDate: dates?.startDate, endDate: dates?.endDate, currentlyWorking: dates?.current ? true : undefined,
                description: details || undefined,
            })];
        });
    }

    /** One line per bullet point, with wrapped lines joined again. */
    private joinBullets(lines: string[]): string {
        const points: string[] = [];
        let previousWasBullet = false;
        for (const line of lines) {
            const bullet = BULLET.test(line);
            if (!bullet && previousWasBullet && points.length > 0) points[points.length - 1] = joinWrapped(points[points.length - 1]!, line);
            else points.push(line.replace(BULLET, ""));
            previousWasBullet ||= bullet;
        }
        return points.join("\n").slice(0, 5000);
    }

    private parseEducations(lines: string[]): ExtractedEducation[] {
        type Draft = Partial<ExtractedEducation>;
        const drafts: Draft[] = [];
        for (const raw of lines) {
            let line = raw.replace(BULLET, "");
            const grade = line.match(/\b(?:c\.?g\.?p\.?a|s?gpa|grade|percentage|percentile|score|marks)\.?\s*(?:[:\-–]|of)?\s*(\d{1,3}(?:\.\d+)?(?:\s*\/\s*\d+(?:\.\d+)?)?\s*%?)/i)
                ?? line.match(/(?<!\d)(\d{1,2}(?:\.\d+)?\s*\/\s*10(?:\.0)?|\d{2}(?:\.\d+)?\s*%)\s*(?:c?gpa)?/i)
                ?? line.match(/(?<![\d.])(\d{1,2}(?:\.\d+)?)\s*(?:c\.?g\.?p\.?a|s?gpa|cpi)\b/i);
            if (grade) line = line.replace(grade[0], " ");
            const dates = findDateRange(line) ?? findSingleDate(line);
            if (dates) line = line.replace(dates.text, " ").replace(/\b(?:expected|graduat(?:ed|ion|ing)|class of|batch of)\b:?/gi, " ");
            line = tidyLine(line.replace(/\(\s*[,–-]*\s*\)/g, " "));

            const found: Draft = {};
            const hasDegree = DEGREE.test(line);
            const hasInstitution = INSTITUTION.test(line);
            if (hasDegree && hasInstitution) {
                // A table without lines: "B.Tech (Information Technology) Example University".
                const parts = line.replace(/\)\s+(?=\p{Lu})/u, ")\t").split(/\s*[|\t•·]\s*|\s+[-–—]\s+|\s+(?:from|at)\s+|,\s+/).map(tidy).filter(Boolean);
                const degreeAt = parts.findIndex((part) => DEGREE.test(part));
                const institutionAt = parts.findIndex((part, index) => index !== degreeAt && INSTITUTION.test(part));
                if (institutionAt >= 0) {
                    found.institution = parts[institutionAt];
                    const degreeEnd = institutionAt > degreeAt ? institutionAt : parts.length;
                    found.degree = parts.slice(degreeAt, degreeEnd).join(", ");
                }
            } else if (hasDegree) {
                const [degree, place] = line.split(/\s*[|\t]\s*|\s+[–—-]\s+/).map(tidy);
                found.degree = degree;
                if (place && !DEGREE.test(place) && /^\p{Lu}/u.test(place)) found.institution = place;
            } else if (hasInstitution) {
                found.institution = line;
            }

            const current = drafts.at(-1);
            const startsNew = !current || (found.degree && current.degree) || (found.institution && current.institution);
            const target: Draft = startsNew ? {} : current;
            if (startsNew) {
                if (!found.degree && !found.institution) continue;
                drafts.push(target);
            }
            if (found.degree) {
                const field = found.degree.match(/^(.*?)\s+(?:in|of(?=\s+(?:computer|information|electronics|mechanical|civil|electrical)\b))\s+(.+)$/i) ?? found.degree.match(/^([^,(]+)[,(]\s*(.+?)\)?$/)
                    ?? found.degree.match(/^([BM]\.?\s?(?:Sc|A|Com|Tech|E)\.?)\s+(\p{Lu}.+)$/u);
                target.degree = tidy(field ? field[1]! : found.degree);
                if (field) target.fieldOfStudy = tidy(field[2]!);
            }
            if (found.institution) target.institution = found.institution;
            if (grade) target.grade ??= grade[1]!.replace(/\s+/g, " ").trim();
            if (dates && !target.endDate && !target.startDate) {
                Object.assign(target, clean({ startDate: dates.startDate, endDate: dates.endDate }));
                if (this.isStudying(dates.startDate, dates.endDate, dates.current)) target.currentlyStudying = true;
            }
        }
        return drafts.filter((draft): draft is ExtractedEducation => !!draft.degree && !!draft.institution)
            .map((draft) => ({ ...draft, institution: this.withoutPlace(draft.institution) }));
    }

    /** "Example University, Gandhinagar, Gujarat" is asked for as "Example University". The city stays where it tells campuses apart. */
    private withoutPlace(institution: string): string {
        const name = tidy(institution.replace(new RegExp(`,\\s*${REGION}\\s*$`, "i"), "")) || institution;
        if (/\b(?:institute|iit|nit|iiit|iim|bits)\b/i.test(name)) return name;
        return tidy(name.replace(new RegExp(`,\\s*(?:${alternatives(CITIES)})\\s*$`, "i"), "")) || name;
    }
}

export const resumeParserService = new ResumeParserService();
export default resumeParserService;
