import { Router } from "express";
import multer from "multer";
import { randomUUID } from "node:crypto";

import authMiddleware from "../auth/auth.middleware.js";
import resumeController from "./resume.controller.js";

import fs from "node:fs";
import path from "node:path";

const uploadDir = path.resolve(process.cwd(), "uploads/resumes");
try {
    fs.mkdirSync(uploadDir, { recursive: true });
} catch {
    // Ignore if already exists
}

const ALLOWED_EXTENSIONS = new Set([".pdf", ".docx", ".doc", ".txt", ".md"]);

const storage = multer.diskStorage({
    destination: (_req, _file, callback) => callback(null, uploadDir),
    filename: (_req, file, callback) => {
        const ext = path.extname(file.originalname).toLowerCase();
        const safeExt = ALLOWED_EXTENSIONS.has(ext) ? ext : ".bin";
        callback(null, `${Date.now()}-${randomUUID()}${safeExt}`);
    },
});

const upload = multer({
    storage,
    limits: { fileSize: 10 * 1024 * 1024 },
    fileFilter: (_req, file, callback) => {
        const ext = path.extname(file.originalname).toLowerCase();
        callback(null, ALLOWED_EXTENSIONS.has(ext));
    },
});

const router = Router();

// Parsing alone needs no account; saving the result to the profile does.
router.post("/parse-text", (req, res, next) => {
    if (req.headers.authorization || req.body?.saveToProfile === true) {
        return authMiddleware(req, res, (error?: unknown) => (error ? next(error) : void resumeController.parseTextDirect(req, res)));
    }
    return resumeController.parseTextDirect(req, res);
});

// Preview parsing is ephemeral: the uploaded file is deleted after extraction
router.post(
    "/preview",
    upload.single("resume"),
    resumeController.preview.bind(resumeController)
);

router.post(
    "/",
    authMiddleware,
    upload.single("resume"),
    resumeController.create.bind(resumeController)
);

router.get(
    "/",
    authMiddleware,
    resumeController.getAll.bind(resumeController)
);

router.get(
    "/:id",
    authMiddleware,
    resumeController.getById.bind(resumeController)
);

router.delete(
    "/:id",
    authMiddleware,
    resumeController.delete.bind(resumeController)
);

export default router;
