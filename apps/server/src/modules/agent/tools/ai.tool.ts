import type { GenerateOptions } from "../../../core/llm/provider.interface.js";
import providerFactory from "../../../core/llm/provider.factory.js";

class AITool {
    async generate(
        prompt: string,
        options?: GenerateOptions,
    ) {
        const provider =
            providerFactory.getProvider();

        return provider.generate(
            prompt,
            options,
        );
    }
}

export default new AITool();