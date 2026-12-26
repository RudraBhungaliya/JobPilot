import { prisma } from "@jobpilot/database";
import logger from "../../../core/logger/logger.js";
import candidateMapper from "../../agent/candidate/candidate.mapper.js";
import candidateService from "../../agent/candidate/candidate.service.js";
import type { CandidateContext } from "../../agent/candidate/candidate.types.js";
import formQuestionAIService from "../../ai/form-question-ai.service.js";
import { fitsOptions, normalizeLabel } from "./answer-matching.js";
import { isAboutAnotherPerson, isOutsideProfile, isPersonalDeclaration, mayAcceptNotice, neutralDemographicOption } from "./answer-policy.js";
import type { FormField } from "./form-scanner.js";

export type AnswerSource = "candidate" | "checkpoint" | "profile" | "notice" | "ai";

export interface ResolvedAnswer {
    value: string;
    source: AnswerSource;
}

/** Answers that only make sense once or for one employer. */
const NOT_REUSABLE = /captcha|verification|passcode|\botp\b|one.?time|\bcode\b|approv|why|cover letter|about us|this (role|position|company|job)|hear about|interest(ed)? in|start date|appl(ying|ied)|previously (worked|employed)|ever worked|(stated|this) location|country (where|in which|of) |submission|review/i;

/** Decides what to put in each field, from the most to the least certain source. */
export class AnswerResolver {
    private readonly given = new Map<string, string>();
    private readonly reusable = new Map<string, string>();
    private readonly saved = new Map<string, string>();

    private constructor(private readonly userId: string, readonly profile: CandidateContext, private readonly jobDescription?: string) {}

    static async create(options: {
        userId: string;
        resumeId?: string;
        applicationId?: string;
        savedAnswers?: Record<string, string>;
    }): Promise<AnswerResolver> {
        const profile = await candidateService.buildContext(options.userId, options.resumeId);
        const application = options.applicationId
            ? await prisma.application.findUnique({ where: { id: options.applicationId }, select: { job: { select: { description: true } } } }).catch(() => null)
            : null;
        const resolver = new AnswerResolver(options.userId, profile, application?.job?.description?.slice(0, 6_000) ?? undefined);
        for (const [label, value] of Object.entries(options.savedAnswers ?? {})) resolver.saved.set(normalizeLabel(label), value);
        await resolver.loadCandidateAnswers(options.applicationId);
        return resolver;
    }

    private async loadCandidateAnswers(applicationId?: string): Promise<void> {
        const actions = await prisma.humanAction.findMany({
            where: { userId: this.userId, resolvedAt: { not: null } },
            orderBy: { resolvedAt: "desc" },
            take: 200,
            select: { applicationId: true, answers: true, questions: true },
        }).catch(() => []);
        // Oldest first, so that the newest answer to a question wins.
        for (const action of actions.reverse()) {
            if (!action.answers || typeof action.answers !== "object") continue;
            const questions = Array.isArray(action.questions) ? (action.questions as Array<Record<string, unknown>>) : [];
            for (const [key, raw] of Object.entries(action.answers as Record<string, unknown>)) {
                const value = String(raw ?? "").trim();
                if (!value) continue;
                const question = questions.find((item) => item.selector === key || item.label === key);
                const names = [key, question?.selector, question?.label].filter((name): name is string => typeof name === "string");
                for (const name of names) {
                    if (applicationId && action.applicationId === applicationId) this.given.set(name.toLowerCase().trim(), value).set(normalizeLabel(name), value);
                    else if (question?.type !== "textarea" && !NOT_REUSABLE.test(name)) this.reusable.set(normalizeLabel(name), value);
                }
            }
        }
    }

    /** What the candidate typed for a one-time code, if anything. */
    get oneTimeCode(): string | null {
        for (const [key, value] of this.given) {
            if (/otp|passcode|verification|one.?time|code/.test(key) && /^[a-z0-9-]{4,10}$/i.test(value)) return value;
        }
        return null;
    }

    async resolve(field: FormField): Promise<ResolvedAnswer | null> {
        for (const key of [field.selector.toLowerCase(), normalizeLabel(field.label), normalizeLabel(field.name)]) {
            const value = key ? this.given.get(key) : undefined;
            if (value) return { value, source: "candidate" };
        }
        const label = normalizeLabel(field.label);
        const saved = this.saved.get(label);
        if (saved) return { value: saved, source: "checkpoint" };
        const reused = this.reusable.get(label);
        if (reused) return { value: reused, source: "candidate" };

        if (!isOutsideProfile(field)) {
            const mapped = this.fromProfile(field);
            if (mapped) return { value: mapped, source: "profile" };
        }
        const neutral = neutralDemographicOption(field);
        if (neutral) return { value: neutral, source: "notice" };
        if (mayAcceptNotice(field)) return { value: "yes", source: "notice" };

        const wantsText = field.type === "textarea" || field.type === "contenteditable";
        if (isAboutAnotherPerson(field) || isPersonalDeclaration(field) || field.type === "checkbox" || !(field.required || wantsText) || !field.label) return null;
        return this.fromAI(field);
    }

    private fromProfile(field: FormField): string | null {
        // The same checkbox text can mention a profile word without asking for it.
        if (field.type === "checkbox") return null;
        if (/^((your|legal) )?name$/.test(normalizeLabel(field.label))) {
            return [this.profile.firstName, this.profile.lastName].filter(Boolean).join(" ") || null;
        }
        // Only a form that insists gets the first name here.
        if (field.required && /^preferred (first )?name$/.test(normalizeLabel(field.label))) return this.profile.preferredName || this.profile.firstName || null;
        const direct = this.directAnswer(normalizeLabel(field.label));
        if (direct) return direct;
        // Long questions often contain a profile word by accident, as in "Why
        // are you interested in this position?".
        if (field.label.length > 60 && !isPersonalDeclaration(field)) return null;
        const answer = candidateMapper.resolve(field.name, field.label, this.profile).value;
        if (!answer) return null;
        if (!isPersonalDeclaration(field) && !fitsOptions(answer, field)) return null;
        return answer;
    }

    private directAnswer(label: string): string | null {
        const { profile } = this;
        const yesNo = (value: boolean | null | undefined) => (value == null ? null : value ? "Yes" : "No");
        if (/^linkedin( profile)?( url| link)?$/.test(label)) return profile.linkedin ?? null;
        if (/^(portfolio|website)( url| link)?$/.test(label)) return profile.portfolio ?? profile.website ?? null;
        if (/^(current |your )?location( city)?$|^where are you (currently )?(based|located)$/.test(label)) {
            return [profile.city, profile.state, profile.country].filter(Boolean).join(", ") || null;
        }
        if (/\b18 (years|or)|legal working age/.test(label)) return yesNo(profile.is18OrOlder);
        return null;
    }

    private async fromAI(field: FormField): Promise<ResolvedAnswer | null> {
        const options = field.options?.map((option) => option.label) ?? [];
        try {
            const answer = await formQuestionAIService.answer({
                userId: this.userId,
                jobDescription: this.jobDescription,
                profileContext: this.profile,
                resumeText: this.profile.resumeText || undefined,
                question: options.length > 0 ? `${field.label}\nAnswer with ${/^(checkbox-group|select-multiple)$/.test(field.type) ? "only the choices that apply, separated by commas" : "exactly one of these choices"}, or N/A: ${options.slice(0, 60).join(" | ")}` : field.label,
                fieldLabel: field.label,
                fieldType: field.type,
            });
            if (!answer.grounded || !answer.value) return null;
            if (!fitsOptions(answer.value, field)) return null;
            return { value: answer.value, source: "ai" };
        } catch (error) {
            logger.warn("Form question could not be answered by AI", { error: error instanceof Error ? error.message : String(error) });
            return null;
        }
    }
}
