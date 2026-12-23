import { BaseATSAdapter } from "./base.adapter.js";

export class GreenhouseAdapter extends BaseATSAdapter {
    readonly providerName = "Greenhouse";

    canHandle(url: string): boolean {
        return /greenhouse\.io|[?\&]gh_jid=/i.test(url);
    }
}

export const greenhouseAdapter = new GreenhouseAdapter();
export default greenhouseAdapter;
