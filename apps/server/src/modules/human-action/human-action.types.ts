export interface HumanActionQuestion {
    /** CSS selector of the form field */
    selector: string;
    /** Human-readable label */
    label: string;
    /** Input type, e.g. "text" | "select" | "file" */
    type: string;
    /** Whether the field is required */
    required: boolean;
    /** The choices that the employer offers */
    options?: string[];
    /** Optional hint about what value is expected */
    hint?: string;
    /** For an approval: what the application says, and which answers the approval is for. */
    review?: Array<{ label: string; value: string }>;
    fingerprint?: string;
}

export type HumanActionAnswers = Record<string, string>;

export interface CreateHumanActionInput {
    userId: string;
    applicationId: string;
    agentRunId?: string;
    questions: HumanActionQuestion[];
}

export interface ResolveHumanActionInput {
    id: string;
    userId: string;
    answers: HumanActionAnswers;
}
