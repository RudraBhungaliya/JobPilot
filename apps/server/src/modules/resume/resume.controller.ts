import { publicMessage } from "../../core/errors/public-message.js";
import type { Request, Response } from "express";
import fs from "node:fs/promises";
import { AppError } from "../../core/errors/AppError.js";
import profileService from "../profile/profile.service.js";
import resumeService from "./resume.service.js";
import resumeParserService from "./resume-parser.service.js";
import { uploadResumeSchema } from "./resume.validators.js";

function getParamId(req: Request): string | null {
    const id = Array.isArray(req.params.id)
        ? req.params.id[0]
        : req.params.id;

    return id ?? null;
}

class ResumeController {
    async preview(req: Request, res: Response) {
        const file = req.file;
        if (!file) {
            return res.status(400).json({ success: false, message: "Resume file is required" });
        }

        try {
            const result = await resumeService.parseFile(file.path, file.originalname);
            return res.status(200).json({ success: true, data: result });
        } catch (err: any) {
            return res.status(err instanceof AppError ? err.statusCode : 500).json({ success: false, message: publicMessage(err, "Failed to parse resume file.") });
        } finally {
            await fs.unlink(file.path).catch(() => undefined);
        }
    }

    async create(req: Request, res: Response) {
        const body = uploadResumeSchema.parse(req.body);
        const file = req.file;

        if (!file) {
            return res.status(400).json({
                success: false,
                message: "Upload a resume as a PDF, DOCX, TXT or image file.",
            });
        }

        let resume;
        try {
            resume = await resumeService.createResume(req.user.id, body, file.path, file.originalname, file.path);
        } catch (error) {
            // Without a stored resume nothing refers to the file any more.
            await fs.unlink(file.path).catch(() => undefined);
            // Anything else, such as a database error, is not the fault of the file.
            if (!(error instanceof AppError)) throw error;
            return res.status(error.statusCode).json({ success: false, message: error.message });
        }

        const extracted = await resumeParserService.parseText(resume.extractedText ?? "");
        const profile = await profileService.mergeResume(req.user.id, extracted, resume.id);

        return res.status(201).json({
            success: true,
            data: { resume, extracted, profileUpdates: extracted, profile },
        });
    }

    async parseTextDirect(req: Request, res: Response) {
        try {
            const { text } = req.body;
            if (!text || typeof text !== "string") {
                return res.status(400).json({
                    success: false,
                    message: "Valid text is required for parsing",
                });
            }

            const parsedData = await resumeParserService.parseText(text);
            const profile = req.body.saveToProfile === true ? await profileService.mergeResume(req.user.id, parsedData) : undefined;

            return res.status(200).json({
                success: true,
                data: parsedData,
                profile,
            });
        } catch (err: any) {
            return res.status(500).json({
                success: false,
                message: publicMessage(err, "Failed to parse resume text."),
            });
        }
    }

    async getAll(req: Request, res: Response) {
        const resumes = await resumeService.getUserResumes(
            req.user.id
        );

        return res.status(200).json({
            success: true,
            data: resumes,
        });
    }

    async getById(req: Request, res: Response) {
        const id = getParamId(req);

        if (!id) {
            return res.status(400).json({
                success: false,
                message: "Resume id is required",
            });
        }

        const resume = await resumeService.getResume(id);

        if (!resume || resume.userId !== req.user.id) {
            return res.status(404).json({
                success: false,
                message: "Resume not found",
            });
        }

        return res.status(200).json({
            success: true,
            data: resume,
        });
    }

    async delete(req: Request, res: Response) {
        const id = getParamId(req);

        if (!id) {
            return res.status(400).json({
                success: false,
                message: "Resume id is required",
            });
        }

        const resume = await resumeService.getResume(id);

        if (!resume || resume.userId !== req.user.id) {
            return res.status(404).json({
                success: false,
                message: "Resume not found",
            });
        }

        await resumeService.deleteResume(id);

        return res.sendStatus(204);
    }
}

export default new ResumeController();
