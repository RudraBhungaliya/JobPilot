import fs from "node:fs/promises";
import resumeRepository from "./resume.repository.js";
import resumeExtractor from "./resume.extractor.js";
import resumeParser from "./resume.parser.js";
import resumeParserService from "./resume-parser.service.js";

import type { UploadResumeDTO } from "./resume.validators.js";
import path from "node:path";
import { AppError } from "../../core/errors/AppError.js";

import { isUploadedResume } from "./uploaded-resume.js";

export const UPLOAD_DIR = path.resolve(process.cwd(), "uploads/resumes");

class ResumeService {
    async parseFile(filePath: string, originalName: string) {
        const extractedText = await resumeExtractor.extract(filePath, originalName);
        let aiParsed = null;
        try {
            aiParsed = await resumeParserService.parseText(extractedText);
        } catch {
            // Keep deterministic fallback if AI encounters issue
        }
        return {
            extractedText,
            parsed: resumeParser.parse(extractedText),
            aiParsed,
        };
    }

    async createResume(
        userId: string,
        dto: UploadResumeDTO,
        fileUrl: string,
        originalName: string,
        filePath?: string,
    ) {
        const targetPath = filePath || fileUrl;
        const extractedText = targetPath ? await resumeExtractor.extract(targetPath, originalName) : "";
        if (!extractedText.trim()) throw new AppError("No text could be read from this file. Upload a PDF, DOCX or TXT file with selectable text.", 422, "RESUME_UNREADABLE");

        return resumeRepository.create({
            title: dto.title || path.parse(originalName).name,
            user: {
                connect: {
                    id: userId,
                },
            },
            fileUrl,
            originalName,
            extractedText:
                extractedText || null,
            status: "READY",
        });
    }

    async getResume(id: string) {
        return resumeRepository.findById(id);
    }

    async getUserResumes(userId: string) {
        const resumes = await resumeRepository.findByUserId(userId);
        return resumes.map((resume) => ({ ...resume, hasFile: isUploadedResume(resume) }));
    }

    async deleteResume(id: string) {
        const resume = await resumeRepository.delete(id);
        // Only files that were uploaded here. A resume can also point to an address or another path.
        const file = path.resolve(resume.fileUrl);
        if (path.dirname(file) === UPLOAD_DIR) await fs.unlink(file).catch(() => undefined);
        return resume;
    }
}

export default new ResumeService();
