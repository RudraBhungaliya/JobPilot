import { createHash } from "node:crypto";
import { getEnv } from "../../config/env.js";
import type { StopKind } from "../agent/tools/form.tool.js";
import type { ATSExecutionResult } from "../ats/adapters/base.adapter.js";
import type { HumanActionQuestion } from "../human-action/human-action.types.js";

const INPUT_TYPES: Record<string, string> = {
    radio: "select", buttons: "select", select: "select", combobox: "select", listbox: "select",
    "select-multiple": "multiselect", "checkbox-group": "multiselect", checkbox: "boolean",
    textarea: "textarea", contenteditable: "textarea", date: "date", month: "month", number: "number", url: "url", email: "email", tel: "tel", file: "file",
};

/** Identifies a set of answers, so that an approval covers only what the candidate saw. */
export function fingerprintOf(answers: Record<string, string>): string {
    const entries = Object.entries(answers).map(([label, value]) => [label, value.trim().toLowerCase()]).sort(([a], [b]) => (a! < b! ? -1 : 1));
    return createHash("sha256").update(JSON.stringify(entries)).digest("hex");
}

/** What the candidate has to do before the application can continue. */
export function questionsFor(kind: StopKind, reason: string, result?: ATSExecutionResult): HumanActionQuestion[] {
    if (kind === "missing_fields" && result?.missingFields?.length) {
        return result.missingFields.map(({ field, reason: hint }) => {
            const options = field.options?.map((option) => option.label);
            const type = INPUT_TYPES[field.type] ?? "text";
            const label = field.label || field.name || "Unlabelled field";
            return { selector: label, label, type: /select$/.test(type) && !options?.length ? "text" : type, required: true, options: options?.length ? options.slice(0, 300) : undefined, hint };
        });
    }
    if (kind === "approval") {
        return [{
            selector: "submission_approval",
            label: reason,
            type: "approval",
            required: true,
            hint: "Nothing is sent to the employer until you approve. If an answer changes afterwards, JobPilot asks again.",
            review: result?.review ?? [],
        }];
    }
    if (kind === "unconfirmed") {
        return [{
            selector: "submission_outcome",
            label: "Did the employer receive your application?",
            type: "outcome",
            required: true,
            hint: `${reason} Check your email or the employer's site first: trying again could apply twice.`,
        }];
    }
    const verification = result?.verificationType ?? "";
    if (/2FA|OTP/i.test(verification)) {
        return [{ selector: "one_time_code", label: "Verification code", type: "2fa", required: true, hint: "Enter the code that the employer sent you. The employer's page stays open for 10 minutes." }];
    }
    if (/EMAIL/i.test(verification)) {
        return [{ selector: "one_time_code", label: "Email verification code", type: "email_verification", required: false, hint: "Open the link that the employer sent you, or enter the code from that email." }];
    }
    if (kind === "sign_in") {
        // A server cannot reach the tabs of the candidate's own browser.
        const where = getEnv().NODE_ENV === "production" || getEnv().REMOTE_BROWSER
            ? "Open the employer's page from here and sign in or create your account there. A page that you open yourself does not reach JobPilot."
            : "Sign in or create your account on the employer's page, leave that tab open and continue here. JobPilot goes on in the same tab.";
        return [{ selector: "sign_in", label: reason, type: "sign_in", required: true, hint: `${where} JobPilot never sees or fills in your password.` }];
    }
    if (kind === "challenge") {
        return [{ selector: "security-challenge", label: reason, type: "captcha", required: true, hint: "Open the employer's page from here, complete the check, then continue." }];
    }
    return [{ selector: "retry", label: `The application stopped: ${reason}`, type: "retry", required: true, hint: "Your answers are saved. Continue to try again from the same place." }];
}
