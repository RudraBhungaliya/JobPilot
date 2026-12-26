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
    summary: ["summary", "professional summary", "career summary", "profile", "profile summary", "professional profile", "career profile", "executive summary", "about", "about me", "objective", "career objective", "professional summary and objective"],
    skills: ["skills", "technical skills", "technical skills tools", "skills tools", "key skills", "skills summary", "technologies", "tech stack", "core competencies", "skills and technologies", "skills technologies", "skill set", "skillset", "technical expertise", "technical proficiency", "technical proficiencies", "areas of expertise", "expertise", "tools technologies", "technologies tools", "programming skills", "professional skills", "it skills", "skills expertise"],
    experience: ["experience", "work experience", "professional experience", "employment history", "employment", "work history", "internships", "internship experience", "internship", "experience internships", "relevant experience", "industry experience", "career history", "work experience internships", "professional background", "experience details", "work"],
    education: ["education", "academic background", "academics", "academic qualifications", "educational qualifications", "educational background", "education qualifications", "education and training", "education details", "educational details", "academic details", "academic profile", "academic qualification", "educational qualification", "qualifications"],
    projects: ["projects", "personal projects", "academic projects", "key projects", "side projects", "selected projects", "project", "project work", "project experience", "projects experience", "notable projects", "major projects", "technical projects", "open source projects", "projects undertaken"],
    certifications: ["certifications", "certificates", "licenses certifications", "certifications achievements", "certification", "courses certifications", "certifications courses", "professional certifications", "training certifications", "certifications training", "certifications and training", "licenses and certifications", "courses and certifications"],
    languages: ["languages", "languages known", "spoken languages", "language", "languages spoken", "language skills", "language proficiency"],
    links: ["links", "profiles", "coding profiles", "online profiles", "social links"],
    contact: ["contact", "contact me", "contact information", "contact details", "contact info", "personal details", "personal information", "details"],
    other: ["achievements", "awards", "achievements leadership", "achievements awards", "awards achievements", "honors", "honors awards", "publications", "interests", "hobbies", "references", "leadership", "positions of responsibility", "extracurricular activities", "extracurriculars", "volunteer experience", "volunteering", "activities", "declaration", "scholastic achievements", "accomplishments", "extra curricular activities", "volunteer", "research", "courses", "relevant courses", "strengths", "soft skills", "coursework", "relevant coursework"],
} as const;

export type SectionName = keyof typeof SECTIONS;
/** A category in front of a list, for example "Infrastructure, AI & Tools:". */
const LABEL = /^[A-Z][\w &,/+-]{2,45}:\s+/;
const HEADINGS = new Map<string, SectionName>(
    (Object.entries(SECTIONS) as Array<[SectionName, readonly string[]]>).flatMap(([name, titles]) => titles.map((title) => [title, name] as const)),
);
/** For headings with spread out letters, where the space between two words is lost. */
const JOINED_HEADINGS = new Map([...HEADINGS].map(([title, name]) => [title.replace(/ /g, ""), name] as const));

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
            const heading = this.headingOf(line);
            if (heading) {
                current = sections[heading];
                continue;
            }
            // "Skills: TypeScript, React" holds the heading and its content on one line.
            const inline = line.match(/^([A-Za-z][A-Za-z &/]{2,30}):\s*(\S.*)$/);
            const inlineHeading = inline && HEADINGS.get(this.normalize(inline[1]!));
            // Inside a skills section "Languages: C++, Go" is a category, not spoken languages.
            if (inline && inlineHeading && !["other", "links", "contact"].includes(inlineHeading) && !(current === sections.skills && ["languages", "skills"].includes(inlineHeading))) {
                current = sections[inlineHeading];
                current.push(inline[2]!);
                continue;
            }
            current.push(line);
        }
        return { header, sections };
    }

    private headingOf(line: string): SectionName | undefined {
        // "Languages, Go, Python" loses its commas below, but a heading has none.
        if (line.length > 60) return undefined;
        const title = this.normalize(line);
        return HEADINGS.get(title) ?? (line === line.toUpperCase() ? JOINED_HEADINGS.get(title.replace(/ /g, "")) : undefined);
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
