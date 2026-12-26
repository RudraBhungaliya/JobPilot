import resumeParser from "./resume.parser.js";
import { findDateRange, findSingleDate } from "./resume.dates.js";

export interface ExtractedProject {
    title: string;
    description?: string;
    technologies?: string;
    githubUrl?: string;
    liveUrl?: string;
}

export interface ExtractedCertification {
    name: string;
    issuer?: string;
    issuedAt?: string;
}

export interface ExtractedLanguage {
    name: string;
    proficiency?: string;
}

const BULLET = /^\s*[-*•▪●◦‣]\s*/;
const URL_PATTERN = /(?:https?:\/\/|www\.|github\.com\/)[^\s|,)\]]+/gi;
/** The visible text of a link says nothing about the project. */
const LINK_TEXT = /[\s|(\[–—-]*\b(?:github(?:\s+(?:repo(?:sitory)?|link))?|source\s+code|live(?:\s+(?:demo|link|site|preview))?|demo|website|repo(?:sitory)?|link)\b[)\]]*\s*$/i;
const SPOKEN = /^(english|hindi|gujarati|marathi|tamil|telugu|kannada|malayalam|bengali|bangla|punjabi|urdu|odia|assamese|konkani|sanskrit|sindhi|nepali|french|german|spanish|portuguese|italian|dutch|russian|japanese|chinese|mandarin|cantonese|korean|arabic|turkish|polish|swedish|norwegian|danish|finnish|greek|hebrew|thai|vietnamese|indonesian|malay|persian|farsi|ukrainian|czech|hungarian|romanian|swahili)\b/i;
/** "Solutions Architect – Associate" names a level, not who issued it. */
const LEVEL = /^(associate|professional|practitioner|foundational|specialty|beginner|basic|intermediate|advanced|expert)\b/i;

const tidy = (value: string) => value.replace(/\s+/g, " ").replace(/^[\s|,;:•·–—-]+|[\s|,;:•·–—(-]+$/g, "").trim();
const compact = (value: string) => value.toLowerCase().replace(/[^a-z0-9]/g, "");
const isSentence = (line: string) => /[.;]$/.test(line);

/** These keep their hyphen at the end of a line: "real-" and "time" are not "realtime". */
const COMPOUND = /(?:^|[\s(/])(?:multi|event|real|high|low|self|end|to|full|cross|client|server|non|pre|post|co|re|well|open|data|test|cloud|micro|front|back|long|short|time|fault|user|role|rule|type|one|two|three|third|first|large|key|object|low|side|single|state|cost|token|rate|zero|in|on|off|up)-$/i;

/** Joins the wrapped end of a line, also when a word was split: "depen-" and "dency". */
export function joinWrapped(start: string, end: string): string {
    if (!/\p{Ll}-$/u.test(start) || !/^\p{Ll}/u.test(end)) return `${start} ${end}`;
    return COMPOUND.test(start) ? start + end : start.slice(0, -1) + end;
}

/** A list of technologies such as "Go, Node.js, Redis". */
function isTechList(value: string): boolean {
    const parts = value.split(/[,|•·;]/).map((part) => part.trim()).filter(Boolean);
    if (parts.length === 0 || parts.some((part) => part.split(/\s+/).length > 4)) return false;
    const known = resumeParser.extractKeywords(value).length;
    return known >= Math.max(1, parts.length * 0.34) && !isSentence(value);
}

export function parseProjects(lines: string[], links: string[]): ExtractedProject[] {
    const isMarked = (line: string) => /[|\t(:]|\s[–—-]\s/.test(line);
    const projects: Array<ExtractedProject & { points: string[] }> = [];
    const first = lines.find((line) => !BULLET.test(line));
    const bulleted = lines.some((line) => BULLET.test(line));
    let previous = "";

    for (const line of lines) {
        const current = projects.at(-1);
        const text = line.replace(BULLET, "");
        const wraps = current && current.points.length > 0 && !isSentence(previous) && (/^\p{Ll}/u.test(text) || previous.length >= 75);
        const content = tidy(text.replace(/^(?:tech(?:nologies|nology|\s*stack)?(?:\s+used)?|tools(?:\s+used)?|stack|built with)\s*:\s*/i, ""));

        if (current && BULLET.test(line)) {
            current.points.push(text);
        } else if (wraps) {
            current.points[current.points.length - 1] = joinWrapped(current.points[current.points.length - 1]!, text);
        } else if (current && !current.technologies && current.points.length === 0 && isTechList(content)) {
            current.technologies = content;
        } else if (/^(?:https?:\/\/|www\.|github\.com\/)\S+$/i.test(text) && current) {
            assignLink(current, text);
        } else if (text.length <= 140 && !isSentence(text) && /^[\p{Lu}\d]|^[a-z]+[A-Z.]/u.test(text) && (!current || bulleted || !first || !isMarked(first) || isMarked(text))) {
            projects.push({ ...readHeader(text), points: [] });
        } else if (current) {
            current.points.push(text);
        }
        previous = line;
    }

    return projects.map(({ points, ...project }) => {
        const key = compact(project.title.split(/[:–—|(]|\s-\s/)[0]!);
        const repositoryLink = links.find((url) => {
            const repository = url.match(/github\.com\/[\w-]+\/([\w.-]+)/i)?.[1];
            return repository && key.length > 2 && (compact(repository).includes(key) || key.includes(compact(repository)));
        });
        if (repositoryLink) project.githubUrl ??= repositoryLink;
        return { ...project, ...(points.length > 0 ? { description: points.join("\n").slice(0, 3000) } : {}) };
    }).filter(({ title }) => title.length > 1);
}

function assignLink(project: ExtractedProject, found: string): void {
    const url = (/^https?:/i.test(found) ? found : `https://${found}`).replace(/[).,;/]+$/, "");
    if (/github\.com/i.test(url)) project.githubUrl ??= url;
    else project.liveUrl ??= url;
}

function readHeader(source: string): ExtractedProject {
    const project: ExtractedProject = { title: "" };
    for (const [url] of source.matchAll(URL_PATTERN)) assignLink(project, url);
    let text = source.replace(URL_PATTERN, " ");
    const dates = findDateRange(text) ?? findSingleDate(text);
    if (dates) text = text.replace(dates.text, " ").replace(/\(\s*\)/g, " ");
    text = tidy(text);
    while (LINK_TEXT.test(text) && tidy(text.replace(LINK_TEXT, ""))) text = tidy(text.replace(LINK_TEXT, ""));

    const listed = text.match(/^(.*?)\s*[([]([^()[\]]+)[)\]]\s*$/) ?? text.match(/^(.*?)\s*(?:\||\t|\s[–—-]\s)\s*([^|\t]+)$/);
    if (listed && listed[1] && isTechList(listed[2]!)) {
        project.technologies = tidy(listed[2]!);
        text = tidy(listed[1]);
    }
    project.title = text.slice(0, 150);
    return project;
}

export function parseCertifications(lines: string[]): ExtractedCertification[] {
    const whole: string[] = [];
    for (const line of lines) {
        const previous = whole.at(-1);
        const continues = previous && !BULLET.test(line) && (/[,–—-]$/.test(previous) || LEVEL.test(line) || /^[\p{Ll}(]/u.test(line) || !tidy(line.replace(findDateRange(line)?.text ?? findSingleDate(line)?.text ?? "", "")));
        if (continues) whole[whole.length - 1] = `${previous} ${line}`;
        else whole.push(line);
    }
    return whole.flatMap((line) => {
        let text = tidy(line.replace(BULLET, "").replace(URL_PATTERN, " "));
        if (text.length < 4 || text.length > 160 || isSentence(text)) return [];
        const dates = findDateRange(text) ?? findSingleDate(text);
        if (dates) text = tidy(text.replace(dates.text, " ").replace(/\b(?:issued|completed|valid until)\b:?/gi, " ").replace(/\(\s*\)/g, " "));
        const [name, ...rest] = text.split(/\s*[|\t]\s*|\s+[–—-]\s+|\s+(?:by|from)\s+|,\s+/).map(tidy).filter(Boolean);
        if (!name) return [];
        const levels: string[] = [];
        while (rest[0] && LEVEL.test(rest[0])) levels.push(rest.shift()!);
        const issuedAt = dates?.startDate ?? dates?.endDate;
        return [{ name: [name, ...levels].join(" – "), ...(rest[0] ? { issuer: rest[0] } : {}), ...(issuedAt ? { issuedAt } : {}) }];
    });
}

export function parseLanguages(lines: string[]): ExtractedLanguage[] {
    const found = new Map<string, ExtractedLanguage>();
    for (const part of lines.flatMap((line) => line.replace(BULLET, "").split(/[,|;•·\t]|\s+and\s+/))) {
        const text = tidy(part);
        const name = text.match(SPOKEN)?.[0];
        if (!name) continue;
        const proficiency = tidy(text.slice(name.length).replace(/[()[\]:]/g, " "));
        const label = name[0]!.toUpperCase() + name.slice(1).toLowerCase();
        if (!found.has(label)) found.set(label, { name: label, ...(proficiency && proficiency.length <= 40 ? { proficiency } : {}) });
    }
    return [...found.values()];
}
