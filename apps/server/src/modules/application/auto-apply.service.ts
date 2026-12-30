import { prisma } from "@jobpilot/database";
import { UNCONFIRMED } from "../agent/tools/form.tool.js";
import { describeProof, isProof, type SubmissionProof } from "./submission-proof.js";
import type { ApplicationStatus } from "@jobpilot/database";
import ApplicationStateMachine from "./application-state-machine.js";
import applicationQueueService from "../queue/application-queue.service.js";
import jobGate, { CLOSED_STATUSES, JobNotEligibleError, SENT_STATUSES } from "../matching/job-gate.service.js";
import jobLiveness from "../sources/job-liveness.service.js";
import atsRateLimiter from "../queue/ats-rate-limiter.js";
import auditService from "../audit/audit.service.js";
import notificationService from "../notification/notification.service.js";
import humanActionService from "../human-action/human-action.service.js";
import applyAdapterRegistry from "./adapters/apply-adapter.registry.js";
import { findUploadedResume, isUploadedResume } from "../resume/uploaded-resume.js";
import candidateService from "../agent/candidate/candidate.service.js";
import type { CandidateContext } from "../agent/candidate/candidate.types.js";
import type { StopKind } from "../agent/tools/form.tool.js";
import type { ATSExecutionResult } from "../ats/adapters/base.adapter.js";
import logger from "../../core/logger/logger.js";
import checkpoints from "./application-checkpoint.service.js";
import type { HumanActionQuestion } from "../human-action/human-action.types.js";
import { fingerprintOf, questionsFor } from "./application-questions.js";

export interface AutoApplyRequestInput {
    jobId?: string;
    resumeId?: string;
    priority?: number;
    profileData?: any;
    discoveredJob?: {
        id?: string;
        title: string;
        company: string;
        location: string;
        url: string;
        source?: string;
        sourceJobId?: string;
        officialCompanyUrl?: string;
        applicationUrl?: string;
        department?: string;
        salaryINR?: string;
        tags?: string[];
        atsProvider?: string;
    };
}

/** Employers on these systems accept applications only from a signed-in account. */
const NEEDS_ACCOUNT = new Set(["workday"]);
/** These employers run their own site and ask for an account as well. Others are noticed when they ask. */
const NEEDS_ACCOUNT_URL = /^https?:\/\/((careers\.google\.com|www\.google\.com\/about\/careers|jobs\.apple\.com)(\/|$)|([\w-]+\.)*(amazon\.jobs|careers\.microsoft\.com)(\/|$))/i;

export const needsAccount = (provider: string, url: string): boolean => NEEDS_ACCOUNT.has(provider) || NEEDS_ACCOUNT_URL.test(url);

/**
 * Whether the candidate explicitly approved sending these answers. A request
 * that was dismissed or resolved without an answer is not an approval.
 */
export function isSubmissionApproved(actions: Array<{ resolvedAt: Date | null; questions: unknown; answers: unknown }>, fingerprint: string): boolean {
    return actions.some((action) => {
        if (!action.resolvedAt || !Array.isArray(action.questions)) return false;
        const asked = action.questions.some((question) => question?.type === "approval" && question.fingerprint === fingerprint);
        const answers = (action.answers ?? {}) as Record<string, unknown>;
        const answer = answers.submission_approval ?? answers["submission-approval"] ?? answers.pre_submission_approval;
        return asked && /^(true|yes|approved?)$/i.test(String(answer ?? "").trim());
    });
}

export class AutoApplyService {
    /**
     * Step 1: Validate User, Profile, Resume, and Job, then create & queue Application
     */
    async initiateAutoApply(userId: string, input: AutoApplyRequestInput) {
        // If inline profile updates provided from pre-apply modal, persist them first
        if (input.profileData && typeof input.profileData === "object") {
            try {
                const { default: profileRepository } = await import("../profile/profile.repository.js");
                const { updateProfileSchema } = await import("../profile/profile.validators.js");
                await profileRepository.update(userId, updateProfileSchema.parse(input.profileData));
            } catch (err) {
                logger.warn("Profile details could not be saved", { userId, err });
            }
        }

        // 1. Authenticate & load real user with full profile relations
        const user = await prisma.user.findUnique({
            where: { id: userId },
            include: {
                profile: {
                    include: {
                        skills: true,
                        educations: true,
                        experiences: true,
                    },
                },
            },
        });

        if (!user) {
            throw new Error(`User ${userId} not found.`);
        }

        const profile = user.profile;
        if (!profile) throw new Error("Create a candidate profile before queueing an application.");
        if (!profile.firstName || !profile.lastName || !(profile.email || user.email) || !profile.phone) {
            throw new Error("Candidate name, email, and phone are required before queueing an application.");
        }

        // Forms ask for work history, so list the current job there too.
        if ((!profile.experiences || profile.experiences.length === 0) && profile.currentCompany && profile.currentTitle) {
            try {
                const newExp = await prisma.profileExperience.create({
                    data: {
                        profileId: profile.id,
                        company: profile.currentCompany,
                        title: profile.currentTitle,
                        currentlyWorking: true,
                    },
                });
                profile.experiences = [newExp as any];
            } catch {}
        }

        // 3. Load or initialize real resume
        const resume = await findUploadedResume(userId, input.resumeId);
        if (!resume) {
            throw new Error("Please upload a resume before queueing an application.");
        }
        const resumeId = resume.id;

        // 4. Load or Upsert Real Job in PostgreSQL
        let job = null;

        if (input.jobId) {
            job = await prisma.job.findUnique({
                where: { id: input.jobId },
                include: { company: true },
            });
        }

        // If job not yet persisted in PostgreSQL for this user, auto-persist from live discoveredJob payload
        if ((!job || job.userId !== userId) && input.discoveredJob) {
            const companyName = input.discoveredJob.company?.trim();
            if (!companyName || !input.discoveredJob.title?.trim()) throw new Error("The title and the employer of the job are required.");
            const company = await prisma.company.upsert({
                where: {
                    userId_name: {
                        userId,
                        name: companyName,
                    },
                },
                update: {},
                create: {
                    userId,
                    name: companyName,
                    verifiedAts: input.discoveredJob.atsProvider || undefined,
                },
            });

            const jobUrl = input.discoveredJob.url || input.discoveredJob.applicationUrl;
            if (!jobUrl || !jobUrl.startsWith("http")) {
                throw new Error("Discovered job opening does not have a verified application URL.");
            }

            const existingJob = await prisma.job.findFirst({
                where: {
                    userId,
                    companyId: company.id,
                    url: jobUrl,
                },
                include: { company: true },
            });

            if (existingJob) {
                job = existingJob;
            } else {
                // The stored opening holds the employer's own text, which the
                // browser never sends, and which tailoring depends on.
                const { default: openings } = await import("../sources/job-opening.repository.js");
                const stored = await openings.findByUrl(jobUrl);
                job = await prisma.job.create({
                    data: {
                        description: stored?.description || undefined,
                        workMode: stored?.workMode ?? undefined,
                        userId,
                        companyId: company.id,
                        title: input.discoveredJob.title,
                        location: stored?.location || input.discoveredJob.location || "Location not stated",
                        url: jobUrl,
                        status: "SAVED",
                        atsProvider: stored?.source ?? (input.discoveredJob.atsProvider || undefined),
                        salaryRange: stored?.salaryText ?? undefined,
                        tags: input.discoveredJob.tags || [],
                    },
                    include: { company: true },
                });
            }
        }

        if (!job) {
            throw new Error("A persisted job owned by this candidate is required before queueing an application.");
        }
        if (job.userId !== userId) throw new Error("Job does not belong to this candidate.");

        // 5. Verify the job is active
        if (job.status === "REJECTED") {
            throw new Error("This job opening is marked as no longer accepting applications.");
        }

        // 6. Verify valid source/application URL
        if (!job.url || !job.url.startsWith("http")) {
            throw new Error("Job does not have a valid application or official careers URL.");
        }

        // 7. Checked before an application exists, so a refused job leaves nothing in the pipeline
        const gate = await jobGate.evaluate(userId, { ...job, company: job.company.name });
        if (!gate.eligible) throw new JobNotEligibleError(gate.message, gate.code);

        // 8. Create or find Application record
        const existingApp = await prisma.application.findUnique({
            where: {
                userId_jobId: {
                    userId,
                    jobId: job.id,
                },
            },
            include: {
                job: { include: { company: true } },
                resume: true,
            },
        });

        const currentApp = existingApp ?? (await prisma.application.create({
            data: {
                userId,
                jobId: job.id,
                resumeId,
                profileId: profile.id,
                status: "DISCOVERED",
            },
            include: {
                job: { include: { company: true } },
                resume: true,
            },
        }));

        if (!existingApp) {
            // Transition: DISCOVERED -> SAVED -> QUEUED
            await ApplicationStateMachine.transition({
                applicationId: currentApp.id,
                newStatus: "SAVED",
                reason: "Job bookmarked and prepared for auto-apply execution",
                actor: "USER",
            });
        }

        // 9. Enqueue into persistent ApplicationQueue
        const queueRecord = await applicationQueueService.enqueue({
            applicationId: currentApp.id,
            userId,
            priority: input.priority ?? 0,
        });

        if (!queueRecord) throw new Error("The application could not be added to the queue. Please try again.");

        // 10. Create Audit Log & trigger immediate worker dispatch
        await auditService.create(userId, {
            action: "APPLICATION_CREATED",
            description: `Auto-apply initiated for ${job.title} at ${job.company.name}`,
            applicationId: currentApp.id,
            jobId: job.id,
        });

        if (process.env.NODE_ENV !== "test") {
            try {
                const { default: queueWorker } = await import("../queue/queue.worker.js");
                void queueWorker.processNext().catch(() => {});
            } catch {
                // Queue worker will pick up on next poll cycle
            }
        }

        return {
            applicationId: currentApp.id,
            queueId: queueRecord.id,
            status: queueRecord.status,
            job: {
                id: job.id,
                title: job.title,
                company: job.company.name,
                location: job.location,
                url: job.url,
            },
            createdAt: currentApp.createdAt,
        };
    }


    /**
     * Resolve ATS provider name for rate limiting and adapter dispatch
     */
    detectAtsProvider(url: string, explicitProvider?: string | null): string {
        if (explicitProvider) {
            const p = explicitProvider.toLowerCase();
            if (["greenhouse", "lever", "ashby", "workday"].includes(p)) return p;
        }
        const lower = url.toLowerCase();
        if (lower.includes("greenhouse.io") || lower.includes("boards.greenhouse.io") || lower.includes("job-boards.greenhouse.io") || lower.includes("gh_jid")) {
            return "greenhouse";
        }
        if (lower.includes("jobs.lever.co") || lower.includes("lever.co")) {
            return "lever";
        }
        if (lower.includes("ashbyhq.com") || lower.includes("jobs.ashbyhq.com")) {
            return "ashby";
        }
        if (lower.includes("myworkdayjobs.com") || lower.includes("workday.com")) {
            return "workday";
        }
        return "default";
    }

    /**
     * Step 2: QueueWorker executes real ATS Auto-Apply lifecycle
     */
    async execute(queueJob: any): Promise<boolean> {
        const queueJobId = queueJob.id;
        // Long forms take longer than the queue's lock lasts.
        const heartbeat = setInterval(() => void applicationQueueService.extendLock(queueJob.applicationId), 60_000);
        heartbeat.unref();

        try {
            // 1. Fetch the full Application record with all relations
            const fullApp = await prisma.application.findUnique({
                where: { id: queueJob.applicationId },
                include: {
                    job: { include: { company: true } },
                    resume: true,
                    user: {
                        include: {
                            profile: {
                                include: {
                                    educations: true,
                                    experiences: true,
                                    skills: true,
                                    languages: true,
                                    certifications: true,
                                    profileProjects: true,
                                },
                            },
                        },
                    },
                },
            });

            if (!fullApp || !fullApp.job) {
                logger.warn("Queued application or its job is gone", { applicationId: queueJob.applicationId });
                await applicationQueueService.markFailed(queueJobId, "Application or Job opening not found", false);
                return false;
            }

            const jobOpening = fullApp.job;
            const companyName = jobOpening.company?.name || "Company";
            const jobUrl = jobOpening.url;

            if (!jobUrl || !jobUrl.startsWith("http")) {
                await applicationQueueService.markFailed(queueJobId, "Job has no valid application URL", false);
                return false;
            }

            if (CLOSED_STATUSES.includes(fullApp.status)) return await this.cancel(queueJobId);

            // 2. Duplicate prevention & prior submission check
            if (SENT_STATUSES.includes(fullApp.status)) {
                // Only the queue entry is behind. The application keeps its status, which may be past "applied".
                await prisma.applicationQueue.update({
                    where: { id: queueJobId },
                    data: { status: "COMPLETED", completedAt: new Date(), lockedAt: null, lockedBy: null, lastError: null },
                });
                return true;
            }

            // Saved applications can point to a resume that never had a file, or whose file is gone.
            if (!isUploadedResume(fullApp.resume)) {
                const uploaded = await findUploadedResume(queueJob.userId);
                if (uploaded) {
                    await prisma.application.update({ where: { id: fullApp.id }, data: { resumeId: uploaded.id } });
                    fullApp.resumeId = uploaded.id;
                    fullApp.resume = uploaded;
                }
            }

            const existingSubmittedApp = await prisma.application.findFirst({
                where: {
                    userId: queueJob.userId,
                    jobId: jobOpening.id,
                    id: { not: fullApp.id },
                    status: { in: ["APPLIED", "SUBMITTED", "INTERVIEW", "OFFER"] },
                },
            });

            if (existingSubmittedApp) {
                logger.info("Duplicate application prevented", { applicationId: fullApp.id, jobId: jobOpening.id });
                await ApplicationStateMachine.transition({
                    applicationId: fullApp.id,
                    newStatus: "FAILED",
                    reason: `Duplicate application prevented: already applied to this opening in application #${existingSubmittedApp.id}`,
                    actor: "QUEUE_WORKER",
                });
                await applicationQueueService.markFailed(queueJobId, "Duplicate application detected for this opening", false);
                return false;
            }

            const checkpoint = await checkpoints.load(fullApp.id);
            if (checkpoint) {
                const outcome = await checkpoints.findOutcome(fullApp.id, checkpoint.pausedAt ?? checkpoint.updatedAt);
                if (outcome === "submitted") {
                    await ApplicationStateMachine.transition({
                        applicationId: fullApp.id,
                        newStatus: "SUBMITTING",
                        reason: "The candidate confirmed that the application was submitted.",
                        actor: "USER",
                    });
                    await this.complete(queueJobId, fullApp, { source: "CANDIDATE", text: "You confirmed that the employer received it." });
                    return true;
                }
                if (checkpoint.submitAttempted) {
                    // Sending it again could apply twice, so only the candidate can allow that.
                    if (outcome !== "retry") {
                        return await this.pause(queueJobId, fullApp, "unconfirmed", UNCONFIRMED);
                    }
                    await checkpoints.allowResubmission(fullApp.id);
                }
            }

            // Days can pass between queueing and this moment.
            const { boardKey } = await jobGate.findOpening({ url: jobUrl, company: companyName });
            if (await jobLiveness.check(jobUrl, boardKey) === "closed") {
                return await this.failClosed(queueJobId, fullApp, "This job opening is no longer available.");
            }

            // 3. Candidate profile & resume validation (Missing Fields HITL)
            let profile = fullApp.user?.profile;
            if (!profile && fullApp.profileId) {
                profile = await prisma.profile.findUnique({
                    where: { id: fullApp.profileId },
                    include: {
                        educations: true,
                        experiences: true,
                        skills: true,
                        languages: true,
                        certifications: true,
                        profileProjects: true,
                    },
                });
            }

            const missingCritical: string[] = [];
            if (!profile?.firstName?.trim()) missingCritical.push("First Name");
            if (!profile?.lastName?.trim()) missingCritical.push("Last Name");
            if (!profile?.email?.trim()) missingCritical.push("Email Address");
            if (!profile?.phone?.trim()) missingCritical.push("Phone Number");
            if (!profile?.educations || profile.educations.length === 0) missingCritical.push("Education History");
            if (!profile?.experiences || profile.experiences.length === 0) missingCritical.push("Work Experience");
            if (!fullApp.resume) missingCritical.push("Resume Document");

            if (missingCritical.length > 0) {
                logger.info("Application needs more of the profile", { applicationId: fullApp.id, missing: missingCritical });
                const questions = missingCritical.map((label) => ({
                    selector: `missing-field-${label.toLowerCase().replace(/\s+/g, "-")}`,
                    label,
                    type: label === "Resume Document" ? "file" : "text",
                    required: true,
                    hint: `Please provide your ${label.toLowerCase()} to complete the application.`,
                }));

                await humanActionService.createAction({
                    userId: queueJob.userId,
                    applicationId: fullApp.id,
                    questions,
                });

                await applicationQueueService.markWaitingForUser(
                    queueJobId,
                    `Missing candidate profile data: ${missingCritical.join(", ")}`,
                    { missingFields: missingCritical }
                );
                return false;
            }

            // 4. Determine ATS Provider
            const atsProvider = this.detectAtsProvider(jobUrl, jobOpening.atsProvider);

            // Without an account nothing can be filled in, so that comes before the approval and the form.
            if (needsAccount(atsProvider, jobUrl)) {
                const { applyService } = await import("../browser/apply.service.js");
                if (!(await applyService.isSignedIn({ userId: queueJob.userId, applicationId: fullApp.id, jobUrl }))) {
                    return await this.pause(queueJobId, fullApp, "sign_in", `Sign in to ${companyName} first. JobPilot then fills in everything it knows about you.`);
                }
            }

            // The form is filled in first, and sent only once the candidate has approved these very answers.
            const actions = process.env.REQUIRE_SUBMISSION_APPROVAL !== "false"
                ? await humanActionService.getAllActions(queueJob.userId, fullApp.id)
                : null;
            const isApproved = actions ? (answers: Record<string, string>) => isSubmissionApproved(actions, fingerprintOf(answers)) : undefined;

            // 5. STEP 1: TAILORING (Skip if already resumed/tailored)
            const notes = (fullApp.tailoringNotes ?? {}) as { instruction?: string; confidence?: string; resumeId?: string | null };
            let tailored = Boolean(notes.confidence) && notes.resumeId === fullApp.resumeId;
            if (fullApp.status !== "RESUMED") {
                await ApplicationStateMachine.transition({
                    applicationId: fullApp.id,
                    newStatus: "TAILORING",
                    reason: "Comparing your resume with the job description.",
                    actor: "QUEUE_WORKER",
                });

                // Kept with the application, so that another attempt does not pay for it again.
                if (!tailored) {
                    const { tailoringService } = await import("../ai/tailoring.service.js");
                    try {
                        const result = await tailoringService.tailorForJob({
                            userId: queueJob.userId,
                            jobId: jobOpening.id,
                            resumeId: fullApp.resumeId,
                            jobTitle: jobOpening.title,
                            companyName,
                            jobDescription: jobOpening.description || jobOpening.title,
                            instruction: notes.instruction,
                        });
                        await prisma.application.update({
                            where: { id: fullApp.id },
                            data: { tailoringNotes: { ...(notes.instruction && { instruction: notes.instruction }), ...result, resumeId: fullApp.resumeId } },
                        });
                        tailored = true;
                    } catch (error) {
                        // Helpful, but an application does not depend on it.
                        logger.warn("Application continues without tailoring", { applicationId: fullApp.id, err: error });
                    }
                }
            }

            // 6. Transition to READY_TO_SUBMIT (if not already resumed)
            if (fullApp.status !== "RESUMED") {
                await ApplicationStateMachine.transition({
                    applicationId: fullApp.id,
                    newStatus: "READY_TO_SUBMIT",
                    reason: tailored ? "Tailored to the job description. Ready to fill in the form." : "Ready to fill in the form with your profile and resume.",
                    actor: "QUEUE_WORKER",
                });
            }

            // 7. Rate Limit Pacing
            await atsRateLimiter.waitForSlot(atsProvider);

            // Preparing takes time, and the candidate may have withdrawn meanwhile.
            const latest = await prisma.application.findUnique({ where: { id: fullApp.id }, select: { status: true } });
            if (latest && CLOSED_STATUSES.includes(latest.status)) return await this.cancel(queueJobId);

            // 8. Transition to SUBMITTING (guarantees WAITING_FOR_USER -> RESUMED -> SUBMITTING lifecycle)
            await ApplicationStateMachine.transition({
                applicationId: fullApp.id,
                newStatus: "SUBMITTING",
                reason: `Connecting to ${companyName} ATS endpoint (${jobUrl}) for official submission.`,
                metadata: { tailored, atsProvider },
                actor: "QUEUE_WORKER",
            });

            // Build rich candidate context for apply adapters
            const candidateContext = (await candidateService
                .buildContext(queueJob.userId, fullApp.resumeId)
                .catch(() => null)) as CandidateContext | null;

            // 9. Path A: Try Official API Apply Adapter First
            const adapterInput = {
                jobUrl,
                userId: queueJob.userId,
                applicationId: fullApp.id,
                profile: candidateContext,
                resume: fullApp.resume,
                atsProvider,
                job: {
                    id: jobOpening.id,
                    description: jobOpening.description || jobOpening.title,
                    title: jobOpening.title,
                },
            };

            // It sends at once and leaves nothing to check, so it is not used when the candidate has to approve.
            const apiResult = isApproved ? null : await applyAdapterRegistry.tryApiApply(adapterInput);
            if (apiResult?.success === true) {
                // Sent, so it is never sent again, but without the employer's reference nothing shows that it arrived.
                if (!apiResult.confirmationId) return await this.pause(queueJobId, fullApp, "unconfirmed", UNCONFIRMED);
                await this.complete(queueJobId, fullApp, { source: "EMPLOYER", text: `Reference ${apiResult.confirmationId}`, url: jobUrl }, { atsProvider, confirmationId: apiResult.confirmationId, method: "API" });
                return true;
            }

            // 10. Path B: fill in the employer's own form in a browser
            const { applyService } = await import("../browser/apply.service.js");
            const result = await applyService.applyWithAdapter({
                userId: queueJob.userId,
                applicationId: fullApp.id,
                jobId: jobOpening.id,
                jobTitle: jobOpening.title,
                companyName,
                url: jobUrl,
                resumeId: fullApp.resumeId,
                resumeFilePath: fullApp.resume?.fileUrl,
                resumeOriginalName: fullApp.resume?.originalName || "resume.pdf",
                coverLetter: () => this.writeCoverLetter(fullApp, companyName, notes.instruction),
                candidateProfile: candidateContext || profile,
                isApproved,
            });

            if (result.success || result.stop === "already_applied") {
                if (!isProof(result.proof)) return await this.pause(queueJobId, fullApp, "unconfirmed", UNCONFIRMED, result);
                await this.complete(queueJobId, fullApp, result.proof, { atsProvider, confirmationId: result.confirmationId, metadata: result.metadata, method: "PLAYWRIGHT" });
                return true;
            }

            const reason = result.failureReason || "The application could not be completed on the employer's site.";
            if (result.stop === "closed") {
                return await this.failClosed(queueJobId, fullApp, reason);
            }
            const kind = result.stop ?? (result.requiresHumanVerification ? "challenge" : "error");
            return await this.pause(queueJobId, fullApp, kind, reason, result);
        } catch (error) {
            const message = error instanceof Error ? error.message.split("\n")[0]! : "Unexpected error";
            logger.error("Application stopped on an error", { applicationId: queueJob.applicationId, error: error instanceof Error ? error.stack : String(error) });
            const application = await prisma.application.findUnique({ where: { id: queueJob.applicationId }, include: { job: { include: { company: true } } } });
            if (!application) {
                await applicationQueueService.markFailed(queueJobId, message, false);
                return false;
            }
            // An error after pressing submit does not mean that nothing was sent.
            const attempted = (await checkpoints.load(application.id).catch(() => null))?.submitAttempted === true;
            return await this.pause(queueJobId, application, attempted ? "unconfirmed" : "error", message);
        } finally {
            clearInterval(heartbeat);
        }
    }

    /** Based only on the resume, and written once, so that an approved letter does not change. */
    private async writeCoverLetter(application: any, companyName: string, instruction?: string): Promise<string | null> {
        const saved = await prisma.application.findUnique({ where: { id: application.id }, select: { coverLetterText: true } });
        if (saved?.coverLetterText) return saved.coverLetterText;
        const { job, resume, user } = application;
        if (!resume?.extractedText?.trim() || !job.description?.trim()) return null;
        const { default: providerFactory } = await import("../../core/llm/provider.factory.js");
        if (!providerFactory.getProvider().isConfigured()) return null;
        try {
            const { default: coverLetterService } = await import("../ai/coverLetter.service.js");
            const { coverLetter } = await coverLetterService.generate({
                companyName,
                jobTitle: job.title,
                jobDescription: job.description,
                resumeText: resume.extractedText,
                candidateName: [user?.profile?.firstName, user?.profile?.lastName].filter(Boolean).join(" ") || undefined,
                instruction,
            });
            await prisma.application.update({ where: { id: application.id }, data: { coverLetterText: coverLetter } });
            return coverLetter;
        } catch (error) {
            logger.warn("Cover letter could not be written", { applicationId: application.id, err: error });
            return null;
        }
    }

    private async cancel(queueJobId: string): Promise<false> {
        await prisma.applicationQueue.update({
            where: { id: queueJobId },
            data: { status: "CANCELLED", completedAt: new Date(), lockedAt: null, lockedBy: null },
        });
        return false;
    }

    private async failClosed(queueJobId: string, application: any, reason: string): Promise<false> {
        await checkpoints.clear(application.id);
        await applicationQueueService.markFailed(queueJobId, reason, false);
        await notificationService.create(application.userId, {
            type: "APPLICATION_FAILED",
            title: "Job No Longer Available",
            message: `${application.job.title} at ${application.job.company?.name || "Company"} is no longer accepting applications.`,
            applicationId: application.id,
        });
        return false;
    }

    private async complete(queueJobId: string, application: any, proof: SubmissionProof, details: Record<string, unknown> = {}): Promise<void> {
        const role = `${application.job.title} at ${application.job.company?.name || "Company"}`;
        const saved = await applicationQueueService.markCompleted(queueJobId, { ...details, proof, jobUrl: application.job.url, completedAt: new Date().toISOString() });
        // The candidate is told only what was saved. The caller then asks them, and nothing is sent again.
        if (saved === null) throw new Error("The result of your application could not be saved.");
        await checkpoints.clear(application.id);
        await auditService.create(application.userId, {
            action: "APPLICATION_SUBMITTED",
            description: describeProof(proof.source, role).message,
            applicationId: application.id,
            jobId: application.jobId,
        });
    }

    /** Saves where the application stopped and waits for the candidate. Nothing continues by itself. */
    private async pause(queueJobId: string, application: any, kind: StopKind, reason: string, result?: ATSExecutionResult): Promise<false> {
        await checkpoints.pause(application.id, kind, reason, application.job.url)
            .catch((error) => logger.error("Checkpoint could not be saved", { applicationId: application.id, error: String(error).slice(0, 300) }));
        const questions = questionsFor(kind, reason, result);
        if (kind === "approval") {
            const answers = (await checkpoints.load(application.id))?.answers ?? {};
            const earlier = (await humanActionService.getAllActions(application.userId, application.id))
                .flatMap((action) => (Array.isArray(action.questions) ? (action.questions as unknown as HumanActionQuestion[]) : []))
                .find((question) => question.type === "approval" && question.review)?.review ?? [];
            for (const question of questions) {
                question.fingerprint = fingerprintOf(answers);
                // In the order of the form. A page that stayed open is read alone, so what was shown before comes first.
                const review = new Map(earlier.map(({ label, value }) => [label, value]));
                for (const { label, value } of question.review ?? []) review.set(label, value);
                for (const [label, value] of Object.entries(answers)) review.set(label, value);
                question.review = [...review].map(([label, value]) => ({ label, value }));
            }
        }
        await humanActionService.createAction({ userId: application.userId, applicationId: application.id, questions });
        await applicationQueueService.markWaitingForUser(queueJobId, reason, {
            type: kind,
            verificationType: result?.verificationType,
            checkpointUrl: application.job.url,
            metadata: result?.metadata,
        });
        return false;
    }
}

export const autoApplyService = new AutoApplyService();
export default autoApplyService;
