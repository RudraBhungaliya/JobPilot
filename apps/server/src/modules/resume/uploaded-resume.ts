import { existsSync } from "node:fs";
import { prisma } from "@jobpilot/database";
import type { Resume } from "@jobpilot/database";

/** Whether the file behind a resume exists. Early versions created rows that point to no file. */
export function isUploadedResume(resume: Pick<Resume, "fileUrl"> | null | undefined): boolean {
    if (!resume?.fileUrl) return false;
    if (!/^https?:\/\//i.test(resume.fileUrl)) return existsSync(resume.fileUrl);
    return URL.canParse(resume.fileUrl) && !/(^|\.)example\.(com|org|net)$/i.test(new URL(resume.fileUrl).hostname);
}

/** The preferred resume when it is a real file, otherwise the newest one that is. */
export async function findUploadedResume(userId: string, preferredId?: string | null): Promise<Resume | null> {
    const resumes = await prisma.resume.findMany({ where: { userId }, orderBy: { updatedAt: "desc" } });
    // A photo fills in the profile, but employers accept only documents.
    const uploaded = resumes.filter((resume) => isUploadedResume(resume) && !/\.(png|jpe?g|webp)$/i.test(resume.fileUrl ?? ""));
    return uploaded.find((resume) => resume.id === preferredId) ?? uploaded[0] ?? null;
}
