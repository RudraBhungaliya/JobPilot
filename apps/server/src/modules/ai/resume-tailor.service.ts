import providerFactory from "../../core/llm/provider.factory.js";
import { AppError } from "../../core/errors/AppError.js";
import logger from "../../core/logger/logger.js";
import { findUploadedResume } from "../resume/uploaded-resume.js";
import type { ResumeTailorInput } from "./ai.types.js";

class ResumeTailorService {
    /** Rewrites the given text, or else the candidate's uploaded resume. Fails when no language model answers. */
    async tailor(input: Partial<ResumeTailorInput> & { userId?: string; persist?: boolean }) {
        if (!input.jobDescription?.trim()) throw new AppError("A job description is required.", 400);
        if (input.persist) {
            throw new Error("Tailored resume file persistence is not configured; no file was created.");
        }
        const resumeText = input.resumeText?.trim()
            || (input.userId ? (await findUploadedResume(input.userId))?.extractedText?.trim() : undefined);
        if (!resumeText) throw new AppError("Upload your resume first. The tailored version uses only what it says.", 400, "RESUME_REQUIRED");

        const provider = providerFactory.getProvider();
        if (!provider.isConfigured()) throw new AppError("Resume tailoring is not set up on this server.", 503, "AI_NOT_CONFIGURED");
        const prompt = `Rewrite the resume text for relevance to the job description. Use only facts and achievements stated in the resume. Do not add employers, dates, skills, metrics, credentials, or responsibilities. Preserve uncertainty and omit unsupported claims. Return only the revised resume text.\n\nSOURCE RESUME:\n${resumeText}\n\nJOB DESCRIPTION:\n${input.jobDescription}`;
        const tailoredResume = await provider.generate(prompt, { temperature: 0.1 }).then((text) => text.trim()).catch((err) => {
            logger.warn("Resume could not be tailored", { userId: input.userId, err });
            return "";
        });
        // The unchanged resume must not be passed off as a tailored one.
        if (!tailoredResume) throw new AppError("The resume could not be tailored right now. Please try again in a minute.", 502, "AI_UNAVAILABLE");
        return { tailoredResume, tailored: true };
    }
}

const resumeTailorService = new ResumeTailorService();
export default resumeTailorService;
export { resumeTailorService };
