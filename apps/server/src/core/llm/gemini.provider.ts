import type { GenerateOptions, LLMProvider } from "./provider.interface.js";
import logger from "../logger/logger.js";

const PLACEHOLDER_KEY = "your_gemini_api_key_here";
/** Answers in a second or two and stands in when the configured model is slow or unavailable. */
const QUICK_MODEL = "gemini-3.1-flash-lite";
/** The answer time varies from one second to over a minute, so no request may wait without a limit. */
const DEFAULT_TIMEOUT_MS = 60_000;
/** How long the first model may take before the second one is asked as well. */
const HEDGE_FAST_MS = 4_000;
const HEDGE_MS = 20_000;

type Part = { text: string } | { inlineData: { mimeType: string; data: string } };

interface GeminiResponse {
    candidates?: Array<{ finishReason?: string; content?: { parts?: Array<{ text?: string; thought?: boolean }> } }>;
}

class GeminiProvider implements LLMProvider {
    constructor() {
        logger[this.isConfigured() ? "info" : "debug"](`[LLM Diagnostic] Provider: Gemini | Model: ${this.getModelName()} | Status: ${this.isConfigured() ? "Configured" : "Missing or placeholder GEMINI_API_KEY"}`);
    }

    private get apiKey(): string {
        const key = process.env.GEMINI_API_KEY?.trim() ?? "";
        return key === PLACEHOLDER_KEY ? "" : key;
    }

    isConfigured(): boolean {
        return this.apiKey.length > 0;
    }

    getDiagnostics() {
        return {
            provider: "Gemini",
            model: this.getModelName(),
            configured: this.isConfigured(),
        };
    }

    getModelName(): string {
        return process.env.GEMINI_MODEL || "gemini-3.5-flash";
    }

    async generate(prompt: string, options?: GenerateOptions): Promise<string> {
        return this.ask([{ text: prompt }], options);
    }

    async generateJSON<T>(prompt: string, options?: GenerateOptions): Promise<T> {
        const answer = await this.ask(
            [{ text: `${prompt}\n\nIMPORTANT: Respond ONLY with a valid, raw JSON object. Do not include markdown formatting or backticks.` }],
            options,
            { responseMimeType: "application/json" },
        );
        const cleaned = answer.replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "").trim();
        try {
            return JSON.parse(cleaned) as T;
        } catch (error) {
            // The answer can hold personal details, so it is not repeated here.
            throw new Error(`Gemini did not return valid JSON (${cleaned.length} characters).`, { cause: error });
        }
    }

    /** Reads the text in a scanned document or a photo. */
    async transcribe(file: Buffer, mimeType: string): Promise<string> {
        return this.ask([
            { inlineData: { mimeType, data: file.toString("base64") } },
            { text: "Write down all text in this document exactly as it appears, one line per line, in reading order. Read a multi-column page one column at a time. Keep every heading on its own line and start bullet points with \"• \". Add nothing, explain nothing and correct nothing." },
        ], { temperature: 0, maxTokens: 8192, fast: true });
    }

    /** Asks one model, and a second one when the first fails or takes long. The first good answer wins. */
    private async ask(parts: Part[], options: GenerateOptions = {}, config: Record<string, unknown> = {}): Promise<string> {
        if (!this.isConfigured()) throw new Error("Gemini provider is not configured.");
        const configured = this.getModelName();
        const models = [...new Set(options.fast ? [QUICK_MODEL, configured] : [configured, QUICK_MODEL])];
        const abort = new AbortController();
        const timeout = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
        const signal = AbortSignal.any([abort.signal, AbortSignal.timeout(timeout)]);

        let startSecond: (() => void) | undefined;
        let hedge: NodeJS.Timeout | undefined;
        const first = this.request(models[0]!, parts, options, config, signal).catch((error) => {
            startSecond?.();
            throw error;
        });
        const attempts = [first];
        if (models[1]) {
            const turn = new Promise<void>((resolve) => {
                startSecond = resolve;
                hedge = setTimeout(resolve, Math.min(options.fast ? HEDGE_FAST_MS : HEDGE_MS, timeout / 2));
            });
            attempts.push(turn.then(() => this.request(models[1]!, parts, options, config, signal)));
        }
        try {
            return await Promise.any(attempts);
        } catch (error) {
            const reasons = (error instanceof AggregateError ? error.errors : [error]).map((reason) => (reason instanceof Error ? reason.message : String(reason)));
            logger.warn("Gemini did not answer", { models, reasons });
            throw new Error(reasons[0] ?? "Gemini did not answer.", { cause: error });
        } finally {
            clearTimeout(hedge);
            abort.abort();
        }
    }

    private async request(model: string, parts: Part[], options: GenerateOptions, config: Record<string, unknown>, signal: AbortSignal): Promise<string> {
        signal.throwIfAborted();
        let response: Response;
        try {
            response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
                method: "POST",
                signal,
                // Not in the address, which ends up in logs and error messages.
                headers: { "Content-Type": "application/json", "x-goog-api-key": this.apiKey },
                body: JSON.stringify({
                    contents: [{ parts }],
                    generationConfig: { temperature: options.temperature ?? 0.2, maxOutputTokens: options.maxTokens ?? 4096, ...config },
                }),
            });
        } catch (error) {
            throw new Error(signal.aborted ? "Gemini took too long to answer." : "Gemini could not be reached.", { cause: error });
        }
        if (!response.ok) throw new Error(`Gemini provider returned HTTP ${response.status}.`);
        const candidate = ((await response.json()) as GeminiResponse).candidates?.[0];
        const text = (candidate?.content?.parts ?? []).filter((part) => !part.thought).map((part) => part.text ?? "").join("").trim();
        if (!text) throw new Error("Gemini provider returned an empty response.");
        return text;
    }
}

export const geminiProvider = new GeminiProvider();
export default geminiProvider;
