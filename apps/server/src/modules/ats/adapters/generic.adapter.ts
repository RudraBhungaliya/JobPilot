import { BaseATSAdapter } from "./base.adapter.js";

export class GenericATSAdapter extends BaseATSAdapter {
    readonly providerName = "GenericATS";

    canHandle(): boolean {
        return true;
    }
}

export const genericATSAdapter = new GenericATSAdapter();
export default genericATSAdapter;
