import { randomUUID } from "node:crypto";
import { prisma } from "@jobpilot/database";

import { agentGraph } from "./graph/graph.js";
import agentRepository from "./agent.repository.js";
import agentRunStatusService from "./agent-run-status.service.js";
import resumeService from "../resume/resume.service.js";
import auditService from "../audit/audit.service.js";
import notificationService from "../notification/notification.service.js";
import { checkpointService } from "../../core/checkpoint/index.js";

import type {
    AgentResume,
    AgentRunInput,
    AgentRunResult,
} from "./agent.types.js";

class AgentService {
    async run(
        input: AgentRunInput,
        existingThreadId?: string,
    ): Promise<AgentRunResult> {
        const threadId = existingThreadId || randomUUID();

        let run = await agentRepository.getRun(input.userId, threadId);
        if (!run) {
            run = await agentRepository.createRun(
                input.userId,
                threadId,
                input.query,
            );
        } else {
            await agentRepository.updateRun(threadId, {
                status: "RUNNING",
            });
        }

        await auditService.create(input.userId, {
            action: "AGENT_STARTED",
            description: `Agent run started for query: "${input.query}"`,
            agentRunId: run.id,
        });

        // Resolve Resume End-to-End
        let resume: AgentResume | undefined;
        let resumeId = input.resumeId;

        try {
            if (resumeId) {
                const r = await resumeService.getResume(resumeId);
                if (r) {
                    resume = {
                        id: r.id,
                        path: r.fileUrl,
                        fileUrl: r.fileUrl,
                        originalName: r.originalName,
                        tailored: false,
                    };
                }
            } else {
                const resumes = await resumeService.getUserResumes(input.userId);
                const readyResume = resumes?.find((r) => r.status === "READY") || resumes?.[0];
                if (readyResume) {
                    resumeId = readyResume.id;
                    resume = {
                        id: readyResume.id,
                        path: readyResume.fileUrl,
                        fileUrl: readyResume.fileUrl,
                        originalName: readyResume.originalName,
                        tailored: false,
                    };
                }
            }
        } catch {
            // Ignore resume lookup errors during mocked/unit test runs
        }

        try {
            let initialState: Record<string, any> = {
                threadId,
                userId: input.userId,
                query: input.query,
                resumeId,
                resume,
            };

            if (existingThreadId) {
                try {
                    const savedCheckpoint = await checkpointService.get(threadId);
                    const saved = savedCheckpoint?.state as Record<string, any> | undefined;
                    if (saved && typeof saved === "object") {
                        let restoredApplication = saved.application;
                        let restoredPlannerAction = saved.plannerAction;
                        let restoredAutofillCompleted = Boolean(saved.autofillCompleted);

                        if (restoredApplication?.id) {
                            const dbApp = await prisma.application.findUnique({
                                where: { id: restoredApplication.id },
                                select: { id: true, status: true },
                            }).catch(() => null);
                            if (dbApp) {
                                restoredApplication = { id: dbApp.id, status: dbApp.status };
                            }
                        }

                        if (restoredApplication?.status === "RESUMED" || restoredPlannerAction === "WAITING_FOR_USER") {
                            const selected = Array.isArray(saved.selectedJobs) ? saved.selectedJobs : [];
                            const isWebScrape = selected.some((j: any) => j?.source === "web_scraper" || j?.platform === "web");
                            restoredPlannerAction = isWebScrape ? "AUTO_FILL" : "APPLY";
                            restoredAutofillCompleted = false;
                        }

                        initialState = {
                            ...initialState,
                            jobs: Array.isArray(saved.jobs) ? saved.jobs : [],
                            selectedJobs: Array.isArray(saved.selectedJobs) ? saved.selectedJobs : [],
                            resumeId: saved.resumeId || resumeId,
                            resume: saved.resume || resume,
                            application: restoredApplication,
                            applications: Array.isArray(saved.applications) ? saved.applications : [],
                            evaluated: Boolean(saved.evaluated),
                            ranked: Boolean(saved.ranked),
                            scrapingCompleted: Boolean(saved.scrapingCompleted),
                            autofillCompleted: restoredAutofillCompleted,
                            tailoringInstructions: Array.isArray(saved.tailoringInstructions) ? saved.tailoringInstructions : [],
                            history: Array.isArray(saved.history)
                                ? [...saved.history, `Checkpoint restored for thread ${threadId}.`]
                                : [],
                            errors: [],
                            ...(restoredPlannerAction ? { plannerAction: restoredPlannerAction } : {}),
                        };
                    }
                } catch {
                    // Proceed with fresh state if checkpoint snapshot cannot be loaded
                }
            }

            const result = await agentGraph.invoke(
                initialState,
                {
                    configurable: {
                        thread_id: threadId,
                    },
                },
            );

            const history = result.history ?? [];
            const errors = result.errors ?? [];

            let status: "RUNNING" | "COMPLETED" | "FAILED" | "WAITING_FOR_USER";

            if (
                result.plannerAction === "WAITING_FOR_USER" ||
                result.application?.status === "WAITING_FOR_USER" ||
                result.applications?.some(
                    (app: { status: string }) => app.status === "WAITING_FOR_USER",
                )
            ) {
                status = "WAITING_FOR_USER";
            } else if (errors.length > 0) {
                status = "FAILED";
            } else {
                status = "COMPLETED";
            }

            await agentRepository.updateRun(threadId, {
                status,
                history,
                errors,
            });

            if (status === "COMPLETED") {
                await checkpointService.delete(threadId).catch(() => {});
            } else {
                await checkpointService.save({
                    threadId,
                    namespace: "agent",
                    node: result.plannerAction || "planner",
                    state: result,
                    createdAt: new Date(),
                    updatedAt: new Date(),
                }).catch(() => {});
            }

            if (status === "WAITING_FOR_USER") {
                // The candidate may have acted while the other jobs were still being processed.
                const current = await agentRunStatusService.syncRun(threadId).catch(() => null);
                if (current === "COMPLETED" || current === "FAILED") status = current;
            }

            if (status === "COMPLETED") {
                await auditService.create(input.userId, {
                    action: "AGENT_COMPLETED",
                    description: `Agent run successfully completed for query: "${input.query}"`,
                    agentRunId: run.id,
                });

                await notificationService.create(input.userId, {
                    type: "AGENT_COMPLETED",
                    title: "Job Applications Finished",
                    message: `Agent finished processing jobs for "${input.query}".`,
                    agentRunId: run.id,
                });
            } else if (status === "WAITING_FOR_USER") {
                await auditService.create(input.userId, {
                    action: "USER_ACTION_REQUIRED",
                    description: `Agent run paused: user action required to continue for "${input.query}"`,
                    agentRunId: run.id,
                });

                await notificationService.create(input.userId, {
                    type: "APPLICATION_STATUS",
                    title: "Action Required to Clear Application Step",
                    message: `Agent encountered a step requiring your input (e.g. CAPTCHA verification or missing details). Please clear this step to resume auto-applying for "${input.query}".`,
                    agentRunId: run.id,
                });
            } else if (status === "FAILED") {
                await auditService.create(input.userId, {
                    action: "AGENT_FAILED",
                    description: `Agent run failed: ${errors.join("; ")}`,
                    agentRunId: run.id,
                });

                await notificationService.create(input.userId, {
                    type: "AGENT_FAILED",
                    title: "Agent Run Encountered Errors",
                    message: errors[0] || "Agent execution failed.",
                    agentRunId: run.id,
                });
            }

            return {
                threadId,
                status,
                history,
                errors,
            };
        } catch (error) {
            const message =
                error instanceof Error ? error.message : "Agent execution failed.";

            await agentRepository.updateRun(threadId, {
                status: "FAILED",
                errors: [message],
            });

            await auditService.create(input.userId, {
                action: "AGENT_FAILED",
                description: `Agent execution encountered an exception: ${message}`,
                agentRunId: run.id,
            });

            await notificationService.create(input.userId, {
                type: "AGENT_FAILED",
                title: "Agent Run Failed",
                message,
                agentRunId: run.id,
            });

            return { threadId, status: "FAILED", history: [], errors: [message] };
        }
    }

    async getRun(userId: string, threadId: string) {
        return agentRepository.getRun(userId, threadId);
    }

    async getRuns(userId: string) {
        return agentRepository.getRuns(userId);
    }

    async findActiveRun(userId: string) {
        return agentRepository.findActiveRun(userId);
    }
}

export default new AgentService();