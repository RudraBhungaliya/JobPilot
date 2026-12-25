import { KNOWN_TECH_SKILLS, canonicalSkill } from "../agent/evaluation/matching.service.js";

export interface ParsedResume {
    skills: string[];
    experience: string[];
    education: string[];
    projects: string[];
    certifications: string[];
    languages: string[];
}

/** Common on resumes. The ones that are also ordinary words need a capital letter and a list around them. */
const RESUME_SKILLS: Array<{ name: string; pattern: RegExp }> = [
    ...KNOWN_TECH_SKILLS,
    { name: "Express.js", pattern: /\b[Ee]xpress\.?js\b|\bExpress\b(?=\s*[,/|;)]|\s*$|\s+and\b)/m },
    { name: "Svelte", pattern: /\bsvelte(?:kit)?\b/i },
    { name: "Redux", pattern: /\bredux\b/i },
    { name: "Kotlin", pattern: /\bkotlin\b/i },
    { name: "PHP", pattern: /\bphp\b/i },
    { name: "Flutter", pattern: /\bFlutter\b/ },
    { name: ".NET", pattern: /(?<!\w)\.net\b|\basp\.net\b/i },
    { name: "PyTorch", pattern: /\bpytorch\b/i },
    { name: "TensorFlow", pattern: /\btensorflow\b/i },
    { name: "LangChain", pattern: /\blangchain\b/i },
    { name: "LangGraph", pattern: /\blanggraph\b/i },
];

const SECTIONS = {
    summary: ["summary", "professional summary", "career summary", "profile", "profile summary", "about", "about me", "objective", "career objective"],
    skills: ["skills", "technical skills", "technical skills tools", "skills tools", "key skills", "skills summary", "technologies", "tech stack", "core competencies", "skills and technologies", "skills technologies"],
    experience: ["experience", "work experience", "professional experience", "employment history", "employment", "work history", "internships", "internship experience", "internship", "experience internships"],
    education: ["education", "academic background", "academics", "academic qualifications", "educational qualifications", "educational background", "education qualifications", "education and training"],
    projects: ["projects", "personal projects", "academic projects", "key projects", "side projects", "selected projects"],
    certifications: ["certifications", "certificates", "licenses certifications", "certifications achievements"],
    languages: ["languages", "languages known", "spoken languages"],
    links: ["links", "profiles", "coding profiles"],
    other: ["achievements", "awards", "achievements leadership", "achievements awards", "awards achievements", "honors", "honors awards", "publications", "interests", "hobbies", "references", "leadership", "positions of responsibility", "extracurricular activities", "extracurriculars", "volunteer experience", "volunteering", "activities", "contact", "personal details", "declaration", "coursework", "relevant coursework"],
} as const;

export type SectionName = keyof typeof SECTIONS;
/** A category in front of a list, for example "Infrastructure, AI & Tools:". */
const LABEL = /^[A-Z][\w &,/+-]{2,45}:\s+/;
const HEADINGS = new Map<string, SectionName>(
    (Object.entries(SECTIONS) as Array<[SectionName, readonly string[]]>).flatMap(([name, titles]) => titles.map((title) => [title, name] as const)),
);

class ResumeParser {
    parse(text: string): ParsedResume {
        const { sections } = this.split(text);
        return {
            skills: this.extractSkills(sections.skills, text),
            experience: sections.experience,
            education: sections.education,
            projects: sections.projects,
            certifications: sections.certifications,
            languages: sections.languages,
        };
    }

    /** The lines above the first heading, and the lines below each heading. */
    split(text: string): { header: string[]; sections: Record<SectionName, string[]> } {
        const header: string[] = [];
        const sections = Object.fromEntries(Object.keys(SECTIONS).map((name) => [name, [] as string[]])) as Record<SectionName, string[]>;
        let current = header;
        for (const raw of (text ?? "").split(/\r?\n/)) {
            const line = raw.trim();
            if (!line) continue;
            const heading = HEADINGS.get(this.normalize(line));
            if (heading) {
                current = sections[heading];
                continue;
            }
            // "Skills: TypeScript, React" holds the heading and its content on one line.
            const inline = line.match(/^([A-Za-z][A-Za-z &/]{2,30}):\s*(\S.*)$/);
            const inlineHeading = inline && HEADINGS.get(this.normalize(inline[1]!));
            // Inside a skills section "Languages: C++, Go" is a category, not spoken languages.
            if (inline && inlineHeading && inlineHeading !== "other" && inlineHeading !== "links" && !(current === sections.skills && ["languages", "skills"].includes(inlineHeading))) {
                current = sections[inlineHeading];
                current.push(inline[2]!);
                continue;
            }
            current.push(line);
        }
        return { header, sections };
    }

    /** Lowercase names of the technologies named in the text. */
    extractKeywords(text: string): string[] {
        return this.detectSkills(text ?? "").map(({ name }) => name.toLowerCase());
    }

    private detectSkills(text: string) {
        return RESUME_SKILLS.filter(({ pattern }) => pattern.test(text));
    }

    private extractSkills(lines: string[], fullText: string): string[] {
        const found = new Map<string, string>();
        const add = (skill: string) => {
            const name = canonicalSkill(skill);
            if (!found.has(name.toLowerCase())) found.set(name.toLowerCase(), name);
        };

        for (const line of this.joinWrapped(lines)) {
            const list = line.replace(/^[-*•▪●]\s*/, "").replace(LABEL, "");
            for (const part of list.replace(/[()[\]]/g, ",").split(/[,|•·;\t]|\s\/\s/)) {
                const skill = part.trim().replace(/^[-*]\s*/, "").replace(/^and\s+/i, "").replace(/\.$/, "").trim();
                const isName = /\p{L}/u.test(skill) && skill.length <= 40 && skill.split(/\s+/).length <= 4 && (skill.length > 1 || /^[CR]$/.test(skill));
                if (!isName || HEADINGS.has(this.normalize(skill))) continue;
                const pair = skill.split("/");
                if (pair.length === 2 && pair.every((half) => RESUME_SKILLS.some(({ name }) => name.toLowerCase() === canonicalSkill(half.trim()).toLowerCase()))) {
                    pair.forEach((half) => add(half.trim()));
                } else {
                    add(skill);
                }
            }
        }

        // Technologies used in projects and jobs, unless the list already has them under a longer name such as "Apache Kafka".
        const listed = [...found.values()];
        for (const { name, pattern } of this.detectSkills(fullText)) {
            if (!listed.some((skill) => pattern.test(skill))) add(name);
        }
        return [...found.values()];
    }

    /** A long list continues on the next line without a bullet or a label. */
    private joinWrapped(lines: string[]): string[] {
        const joined: string[] = [];
        for (const line of lines) {
            const previous = joined.at(-1);
            if (previous && previous.length > 60 && previous.includes(",") && !/^[-*•▪●]/.test(line) && !LABEL.test(line)) {
                joined[joined.length - 1] = `${previous} ${line}`;
            } else {
                joined.push(line);
            }
        }
        return joined;
    }

    private normalize(value: string): string {
        return value
            .toLowerCase()
            .replace(/[^a-z\s]/g, " ")
            .replace(/\s+/g, " ")
            .trim();
    }
}

export default new ResumeParser();
