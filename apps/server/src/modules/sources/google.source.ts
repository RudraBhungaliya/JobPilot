import type { JobSource } from "./source.interface.js";
import type { SearchOptions, SourceJob } from "./source.types.js";
import liveAtsService from "./live-ats.service.js";

/** Openings from Google's own careers site. */
class GoogleSource implements JobSource {
    readonly name = "google";

    search(options: SearchOptions): Promise<SourceJob[]> {
        return liveAtsService.searchSources(["google"], options);
    }
}

export default new GoogleSource();
