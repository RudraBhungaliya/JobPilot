import applicationRepository from "../../application/application.repository.js";
import applicationService from "../../application/application.service.js";
import applicationSubmitService from "../../application/application-submit.service.js";
import type { AgentStateType, AgentStateUpdate } from "../graph/state.js";

/** Applies to every selected job. One that needs the candidate does not hold up the others. */
export async function submitSelectedJobs(state: AgentStateType): Promise<AgentStateUpdate> {
    const skip = (error: string): AgentStateUpdate => ({
        errors: [...state.errors, error],
        history: [...state.history, `Application skipped: ${error}`],
        autofillCompleted: true,
        plannerAction: "VERIFY",
    });
    if (state.selectedJobs.length === 0) return skip("No selected jobs available for application.");
    if (!state.resume) return skip("No resume available for application.");

    const applications: Array<{ id: string; status: string }> = [];
    const errors: string[] = [];
    for (const [index, job] of state.selectedJobs.entries()) {
        try {
            const { application, skipped } = await applicationService.findOrCreate(state.userId, { jobId: job.id, resumeId: state.resume.id });
            if (!skipped) {
                const instruction = state.tailoringInstructions[index];
                if (instruction) await applicationRepository.update(application.id, { tailoringNotes: { instruction } });
                await applicationSubmitService.submitApplication(state.userId, application.id);
            }
            const current = await applicationRepository.findById(application.id);
            applications.push({ id: application.id, status: current?.status ?? application.status });
        } catch (error) {
            errors.push(`${job.title} at ${job.company}: ${error instanceof Error ? error.message : String(error)}`);
        }
    }

    const first = applications[0];
    if (!first) return skip(errors.join("; ") || "No applications were created.");
    const waiting = applications.filter((application) => application.status === "WAITING_FOR_USER").length;
    return {
        application: first,
        applications,
        errors: [...state.errors, ...errors],
        autofillCompleted: true,
        plannerAction: waiting > 0 ? "WAITING_FOR_USER" : "VERIFY",
        history: [...state.history, `Processed ${applications.length} application(s); ${waiting} waiting for the candidate.`],
    } as AgentStateUpdate;
}
