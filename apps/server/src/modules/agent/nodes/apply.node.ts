import type { AgentStateType, AgentStateUpdate } from "../graph/state.js";
import { submitSelectedJobs } from "./submit-selected-jobs.js";

class ApplyNode {
    execute(state: AgentStateType): Promise<AgentStateUpdate> {
        return submitSelectedJobs(state);
    }
}

export default new ApplyNode();
