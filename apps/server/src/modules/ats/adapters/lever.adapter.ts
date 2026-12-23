import { BaseATSAdapter } from "./base.adapter.js";

export class LeverAdapter extends BaseATSAdapter {
    readonly providerName = "Lever";

    canHandle(url: string): boolean {
        return /lever\.co/i.test(url);
    }
}

export const leverAdapter = new LeverAdapter();
export default leverAdapter;
