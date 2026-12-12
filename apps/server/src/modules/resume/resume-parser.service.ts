import path from "path";
import providerFactory from "../../core/llm/provider.factory.js";
import resumeExtractor from "./resume.extractor.js";
import resumeParser from "./resume.parser.js";

export interface ExtractedResumeData {
    firstName?: string;
    lastName?: string;
    email?: string;
    phone?: string;
    currentTitle?: string;
    currentCompany?: string;
    yearsOfExperience?: number;
    expectedSalaryLPA?: number;
    currentSalaryLPA?: number;
    expectedSalaryINR?: string;
    currentSalaryINR?: string;
    city?: string;
    country?: string;
    github?: string;
    linkedin?: string;
    portfolio?: string;
    website?: string;
    leetcode?: string;
    summary?: string;
    skills: Array<{ name: string; category?: string; level?: string }>;
    experiences: Array<{
        company: string;
        title: string;
        location?: string;
        startDate?: string;
        endDate?: string;
        description?: string;
    }>;
    educations: Array<{
        degree: string;
        institution: string;
        fieldOfStudy?: string;
        grade?: string;
    }>;
}

const COMMON_SKILLS_MAP: Record<string, { category: string; level: string }> = {
    typescript: { category: "Language", level: "Expert" },
    javascript: { category: "Language", level: "Expert" },
    python: { category: "Language", level: "Advanced" },
    golang: { category: "Language", level: "Intermediate" },
    go: { category: "Language", level: "Intermediate" },
    java: { category: "Language", level: "Advanced" },
    "c++": { category: "Language", level: "Intermediate" },
    rust: { category: "Language", level: "Intermediate" },
    sql: { category: "Database", level: "Expert" },
    react: { category: "Frontend", level: "Expert" },
    "next.js": { category: "Frontend", level: "Expert" },
    nextjs: { category: "Frontend", level: "Expert" },
    vue: { category: "Frontend", level: "Intermediate" },
    angular: { category: "Frontend", level: "Intermediate" },
    tailwind: { category: "Frontend", level: "Expert" },
    "tailwind css": { category: "Frontend", level: "Expert" },
    redux: { category: "Frontend", level: "Advanced" },
    "node.js": { category: "Backend", level: "Expert" },
    nodejs: { category: "Backend", level: "Expert" },
    express: { category: "Backend", level: "Expert" },
    nest: { category: "Backend", level: "Advanced" },
    nestjs: { category: "Backend", level: "Advanced" },
    django: { category: "Backend", level: "Intermediate" },
    fastapi: { category: "Backend", level: "Advanced" },
    postgresql: { category: "Database", level: "Expert" },
    postgres: { category: "Database", level: "Expert" },
    mongodb: { category: "Database", level: "Advanced" },
    mysql: { category: "Database", level: "Advanced" },
    redis: { category: "Database", level: "Expert" },
    prisma: { category: "Database", level: "Expert" },
    docker: { category: "Cloud & DevOps", level: "Advanced" },
    kubernetes: { category: "Cloud & DevOps", level: "Intermediate" },
    aws: { category: "Cloud & DevOps", level: "Advanced" },
    gcp: { category: "Cloud & DevOps", level: "Intermediate" },
    openai: { category: "AI / ML", level: "Advanced" },
    langchain: { category: "AI / ML", level: "Advanced" },
};

class ResumeParserService {
    async extractTextFromFile(filePath: string, originalName?: string): Promise<string> {
        try {
            return await resumeExtractor.extract(filePath, originalName || path.basename(filePath));
        } catch (err) {
            console.error("[ResumeParser] Failed to extract text from file:", err);
            return "";
        }
    }

    /**
     * Parse resume text using Gemini AI when configured, with exact text pattern extraction as fallback
     */
    async parseText(text: string): Promise<ExtractedResumeData> {
        if (!text || text.trim().length === 0) {
            return {
                skills: [],
                experiences: [],
                educations: [],
            };
        }

        // 1. Try AI Extraction via Resilient LLM Provider (Gemini / OpenAI)
        const provider = providerFactory.getProvider();
        if (provider.isConfigured()) {
            try {
                const prompt = `You are an expert technical resume parser for software engineering roles.
Extract structured candidate profile information from the following resume text.
Only extract real information present in the resume. If a field is not found, leave it null or omit it. Do not fabricate or hallucinate details.

Resume text:
"""
${text.slice(0, 12000)}
"""

Return a JSON object with this exact schema:
{
  "firstName": string or null,
  "lastName": string or null,
  "email": string or null,
  "phone": string or null,
  "currentTitle": string or null,
  "currentCompany": string or null,
  "yearsOfExperience": number or null,
  "city": string or null,
  "country": string or null,
  "github": string or null,
  "linkedin": string or null,
  "portfolio": string or null,
  "summary": string or null,
  "skills": [{"name": string, "category": string, "level": string}],
  "experiences": [{"company": string, "title": string, "location": string or null, "startDate": string or null, "endDate": string or null, "description": string or null}],
  "educations": [{"degree": string, "institution": string, "fieldOfStudy": string or null, "grade": string or null}]
}`;

                const aiParsed = await provider.generateJSON<ExtractedResumeData>(prompt);
                if (aiParsed && (aiParsed.firstName || (aiParsed.skills && aiParsed.skills.length > 0))) {
                    return aiParsed;
                }
            } catch (aiErr) {
                console.warn("[ResumeParser] AI parser fallback notice:", aiErr);
            }
        }

        // 2. Strict Deterministic Extraction Fallback (No Fake / Fabricated Defaults)
        return this.parseTextDeterministic(text);
    }

    private parseTextDeterministic(text: string): ExtractedResumeData {
        const cleanText = text.replace(/\r\n/g, "\n");
        const lines = cleanText
            .split("\n")
            .map((l) => l.trim())
            .filter((l) => l.length > 0);

        // Email
        const emailMatch = cleanText.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/);
        const email = emailMatch ? emailMatch[0].toLowerCase() : undefined;

        // Phone
        const phoneMatch = cleanText.match(/(?:\+91[\s-]?)?[6789]\d{9}|(?:\+?1[\s-]?)?\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}/);
        const phone = phoneMatch ? phoneMatch[0].trim() : undefined;

        // Name from header lines
        let firstName: string | undefined = undefined;
        let lastName: string | undefined = undefined;

        for (const line of lines.slice(0, 4)) {
            if (
                line.length > 2 &&
                line.length < 35 &&
                !line.includes("@") &&
                !line.includes("http") &&
                !line.includes("www") &&
                !/resume|curriculum|vitae|page|contact|phone|email/i.test(line)
            ) {
                const parts = line.split(/\s+/);
                if (parts.length >= 2 && parts.length <= 3) {
                    firstName = parts[0].replace(/[^a-zA-Z]/g, "");
                    lastName = parts.slice(1).join(" ").replace(/[^a-zA-Z\s]/g, "");
                    break;
                }
            }
        }

        // Links
        const githubMatch = cleanText.match(/https?:\/\/(?:www\.)?github\.com\/([a-zA-Z0-9_-]+)/i) || cleanText.match(/github\.com\/([a-zA-Z0-9_-]+)/i);
        const github = githubMatch ? (githubMatch[0].startsWith("http") ? githubMatch[0] : `https://${githubMatch[0]}`) : undefined;

        const linkedinMatch = cleanText.match(/https?:\/\/(?:www\.)?linkedin\.com\/in\/([a-zA-Z0-9_-]+)/i) || cleanText.match(/linkedin\.com\/in\/([a-zA-Z0-9_-]+)/i);
        const linkedin = linkedinMatch ? (linkedinMatch[0].startsWith("http") ? linkedinMatch[0] : `https://${linkedinMatch[0]}`) : undefined;

        const portfolioMatch = cleanText.match(/https?:\/\/[a-zA-Z0-9.-]+\.(?:dev|me|io|app|in)\b/i);
        const portfolio = portfolioMatch && !portfolioMatch[0].includes("github.com") && !portfolioMatch[0].includes("linkedin.com")
            ? portfolioMatch[0]
            : undefined;

        // Years of experience estimation
        let yearsOfExperience: number | undefined = undefined;
        const expMatch = cleanText.match(/(\d+(?:\.\d+)?)\+?\s*(?:years|yrs)\s+(?:of\s+)?(?:experience|exp)/i);
        if (expMatch && expMatch[1]) {
            yearsOfExperience = parseFloat(expMatch[1]);
        }

        // City & Indian Location detection
        let city: string | undefined = undefined;
        let country: string | undefined;
        const indianCities = ["Bengaluru", "Bangalore", "Hyderabad", "Pune", "Gurgaon", "Gurugram", "Noida", "Delhi", "Mumbai", "Chennai", "Kolkata", "Ahmedabad"];
        for (const c of indianCities) {
            if (new RegExp(`\\b${c}\\b`, "i").test(cleanText)) {
                city = c === "Bangalore" ? "Bengaluru" : c === "Gurugram" ? "Gurgaon" : c;
                break;
            }
        }

        // Skills extraction (combine section parser + keyword map)
        const detectedSkills: Array<{ name: string; category: string; level: string }> = [];
        const lower = cleanText.toLowerCase();
        const sectionParsed = resumeParser.parse(cleanText);

        for (const [skillName, meta] of Object.entries(COMMON_SKILLS_MAP)) {
            const regex = new RegExp(`(?:^|[^a-z0-9])${skillName.replace("+", "\\+")}(?:$|[^a-z0-9])`, "i");
            if (regex.test(lower)) {
                const formattedName = skillName.charAt(0).toUpperCase() + skillName.slice(1);
                if (!detectedSkills.some((s) => s.name.toLowerCase() === formattedName.toLowerCase())) {
                    detectedSkills.push({
                        name: formattedName,
                        category: meta.category,
                        level: meta.level,
                    });
                }
            }
        }
        for (const rawSkill of sectionParsed.skills) {
            const trimmed = rawSkill.trim();
            if (trimmed && !detectedSkills.some((s) => s.name.toLowerCase() === trimmed.toLowerCase())) {
                detectedSkills.push({ name: trimmed, category: "Technical", level: "" });
            }
        }

        // Country & City
        if (city && !country) {
            country = "India";
        } else if (/\bindia\b/i.test(cleanText)) {
            country = "India";
        } else if (/\b(?:united states|usa|u\.s\.a\.?)\b/i.test(cleanText)) {
            country = "United States";
        }

        const leetcodeMatch = cleanText.match(/https?:\/\/(?:www\.)?leetcode\.com\/(?:u\/)?([a-zA-Z0-9_-]+)/i);
        const leetcode = leetcodeMatch ? leetcodeMatch[0] : undefined;

        // Structured experiences & educations from section lines
        const experiences: ExtractedResumeData["experiences"] = [];
        for (const line of sectionParsed.experience) {
            if (/^[-*•]/.test(line) || /^(?:19|20)\d{2}\s*[-–]/.test(line)) {
                if (experiences.length > 0) {
                    const last = experiences[experiences.length - 1]!;
                    last.description = [last.description, line.replace(/^[-*•]\s*/, "")].filter(Boolean).join(" ");
                }
                continue;
            }
            const pipeMatch = line.match(/^([^|]+)\|([^|(]+)(?:\(([^)]+)\))?/);
            const atMatch = line.match(/^(.+?)\s+(?:at|@)\s+([^(\n,]+)(?:\(([^)]+)\))?/i);
            const dashMatch = line.match(/^(.+?)\s+[-–]\s+([^(\n,]+)/);
            if (pipeMatch) {
                experiences.push({
                    title: pipeMatch[1]!.trim(),
                    company: pipeMatch[2]!.trim(),
                    location: pipeMatch[3]?.trim(),
                });
            } else if (atMatch) {
                experiences.push({
                    title: atMatch[1]!.trim(),
                    company: atMatch[2]!.trim(),
                    location: atMatch[3]?.trim(),
                });
            } else if (dashMatch && dashMatch[1]!.length < 60 && dashMatch[2]!.length < 60) {
                experiences.push({
                    title: dashMatch[1]!.trim(),
                    company: dashMatch[2]!.trim(),
                });
            }
        }

        const educations: ExtractedResumeData["educations"] = [];
        for (const line of sectionParsed.education) {
            const pipeMatch = line.match(/^([^|]+)\|([^|(]+)/);
            const dashMatch = line.match(/^(.+?)\s+[-–,]\s+([^(\n]+)/);
            if (pipeMatch) {
                educations.push({
                    degree: pipeMatch[1]!.trim(),
                    institution: pipeMatch[2]!.trim(),
                });
            } else if (dashMatch) {
                educations.push({
                    degree: dashMatch[1]!.trim(),
                    institution: dashMatch[2]!.trim(),
                });
            } else if (line.length > 3 && !/^(?:19|20)\d{2}/.test(line)) {
                educations.push({
                    degree: line,
                    institution: line,
                });
            }
        }

        // Current title & company from first experience or header subtitle
        let currentTitle = experiences[0]?.title;
        const currentCompany = experiences[0]?.company;
        if (!currentTitle && lines.length >= 2) {
            const candidateHeaderTitle = lines[1]!;
            if (
                candidateHeaderTitle.length > 3 &&
                candidateHeaderTitle.length < 70 &&
                !candidateHeaderTitle.includes("@") &&
                !candidateHeaderTitle.includes("http") &&
                !/summary|skills|experience|education/i.test(candidateHeaderTitle)
            ) {
                currentTitle = candidateHeaderTitle;
            }
        }

        // Summary block
        let summary: string | undefined;
        const summaryMatch = cleanText.match(/(?:summary|profile|objective)\s*:?\s*\n+([^\n]+(?:\n(?![A-Z][a-zA-Z\s]+:)[^\n]+)*)/i);
        if (summaryMatch?.[1]) {
            summary = summaryMatch[1].trim().slice(0, 600);
        }

        return {
            firstName,
            lastName,
            email,
            phone,
            currentTitle,
            currentCompany,
            yearsOfExperience,
            city,
            country,
            github,
            linkedin,
            portfolio,
            leetcode,
            summary,
            skills: detectedSkills,
            experiences,
            educations,
        };
    }
}

export const resumeParserService = new ResumeParserService();
export default resumeParserService;
