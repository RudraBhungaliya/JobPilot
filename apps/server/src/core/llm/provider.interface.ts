export interface GenerateOptions {
    temperature ?: number;
    maxTokens ?: number;
    /** Gives up after this many milliseconds, over all attempts. */
    timeoutMs ?: number;
    /** Someone is waiting: the quicker model answers first, and the configured one only when that takes long. */
    fast ?: boolean;
}

export interface LLMProvider {
    isConfigured(): boolean;
    generate(
        prompt : string,
        options ?: GenerateOptions,
    ) : Promise<string>;
    generateJSON<T>(prompt: string, options?: GenerateOptions): Promise<T>;
}
