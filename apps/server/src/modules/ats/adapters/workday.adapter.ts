import { BaseATSAdapter } from "./base.adapter.js";

export class WorkdayAdapter extends BaseATSAdapter {
    readonly providerName = "Workday";

    canHandle(url: string): boolean {
        return /myworkday(jobs|site)\.com|workday\.com/i.test(url);
    }
}

export const workdayAdapter = new WorkdayAdapter();
export default workdayAdapter;
