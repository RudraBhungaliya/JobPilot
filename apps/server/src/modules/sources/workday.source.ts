import type { JobSource } from "./source.interface.js";
import type { SearchOptions, SourceJob } from "./source.types.js";
import liveAtsService from "./live-ats.service.js";

/** Openings in India from employers that use Workday, such as NVIDIA, Cisco and Citi. */
class WorkdaySource implements JobSource {
    readonly name = "workday";

    search(options: SearchOptions): Promise<SourceJob[]> {
        return liveAtsService.searchSources(["workday"], options);
    }
}

export default new WorkdaySource();
