import { BaseATSAdapter } from "./base.adapter.js";

export class AshbyAdapter extends BaseATSAdapter {
    readonly providerName = "Ashby";

    canHandle(url: string): boolean {
        return /ashbyhq\.com/i.test(url);
    }
}

export const ashbyAdapter = new AshbyAdapter();
export default ashbyAdapter;
