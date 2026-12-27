import { prisma } from "@jobpilot/database";
import type { SubmissionProofSource } from "@jobpilot/database";

/** Who says that the application arrived, and in which words. */
export interface SubmissionProof {
    source: SubmissionProofSource;
    text: string;
    url?: string;
    screenshot?: Uint8Array;
}

export const isProof = (proof: SubmissionProof | undefined): proof is SubmissionProof => Boolean(proof?.source && proof.text?.trim());

/** What the candidate is told, never more than what is known. */
export function describeProof(source: SubmissionProofSource | undefined, role: string): { title: string; message: string } {
    switch (source) {
        case "EMPLOYER":
            return { title: "Your application was submitted", message: `JobPilot submitted your application for ${role} and the employer's site confirmed it.` };
        case "EMPLOYER_ON_FILE":
            return { title: "The employer already has your application", message: `The employer's site says that you have already applied for ${role}.` };
        default:
            return { title: "You marked this application as sent", message: `You told JobPilot that the employer received your application for ${role}. JobPilot has not seen a confirmation from the employer.` };
    }
}

/** The picture is left out, because it is loaded only when it is looked at. */
export const PROOF_SUMMARY = { select: { source: true, text: true, url: true, createdAt: true } } as const;

export async function readScreenshot(applicationId: string): Promise<Uint8Array | null> {
    return (await prisma.submissionProof.findUnique({ where: { applicationId }, select: { screenshot: true } }))?.screenshot ?? null;
}
