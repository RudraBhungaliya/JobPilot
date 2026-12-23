import type { FormField, FormFieldOption } from "./form-scanner.js";

export function normalizeLabel(value: string | null | undefined): string {
    return (value ?? "").toLowerCase().replace(/[’‘]/g, "'").replace(/[^\p{L}\p{N}+#']+/gu, " ").trim();
}

export function isAffirmative(value: string): boolean {
    return /^(yes|y|true|1|on|agree|i agree|accept|checked)$/i.test(value.trim());
}

export function isNegative(value: string): boolean {
    return /^(no|n|false|0|off|disagree|decline|unchecked)$/i.test(value.trim());
}

const DEGREES: Array<[RegExp, RegExp]> = [
    [/\b(ph\.? ?d|doctor)/i, /\b(ph\.? ?d|doctor)/i],
    [/\b(mba|master of business)/i, /\b(mba|master of business|master)/i],
    [/\b(m\.? ?tech|m\.? ?sc?|m\.? ?e|mca|master)\b/i, /\bmaster/i],
    [/\b(b\.? ?tech|b\.? ?sc?|b\.? ?e|bca|b\.? ?com|b\.? ?a|bachelor|undergraduate)\b/i, /\b(bachelor|undergraduate)/i],
    [/\b(high school|secondary|12th|hsc)\b/i, /\b(high school|secondary)/i],
];

/** Finds the range such as "3-5 years" or "10+" that contains a number. */
function matchRange(amount: number, options: FormFieldOption[]): FormFieldOption | null {
    for (const option of options) {
        const label = option.label.toLowerCase().replace(/,/g, "");
        const numbers = [...label.matchAll(/\d+(?:\.\d+)?/g)].map((match) => Number(match[0]));
        if (numbers.length === 0) continue;
        const [low, high] = numbers as [number, number | undefined];
        if (/less than|under|below|fewer than|^\s*</.test(label)) {
            if (amount < low) return option;
        } else if (/more than|over|above|greater than|^\s*>/.test(label)) {
            if (amount > low) return option;
        } else if (/\+|or more|and above|at least/.test(label)) {
            if (amount >= low) return option;
        } else if (high !== undefined) {
            if (amount >= low && amount <= high) return option;
        } else if (amount === low) {
            return option;
        }
    }
    return null;
}

/**
 * Finds the option that means the same as the answer, or null. It never falls
 * back to some other option: a wrong choice would be a false statement.
 */
export function matchOption(answer: string, options: FormFieldOption[]): FormFieldOption | null {
    const wanted = normalizeLabel(answer);
    if (!wanted || options.length === 0) return null;
    const labelled = options.map((option) => ({ option, text: normalizeLabel(option.label) }));

    const exact = labelled.find(({ text }) => text === wanted) ?? labelled.find(({ option }) => normalizeLabel(option.value) === wanted);
    if (exact) return exact.option;

    if (isAffirmative(answer) || isNegative(answer)) {
        const start = isAffirmative(answer) ? /^(yes|true|i agree|agree|i accept)\b/ : /^(no|false|i do not|i don't|disagree)\b/;
        const matches = labelled.filter(({ text }) => start.test(text));
        // "Yes, now" and "Yes, in the future" mean different things.
        return matches.length === 1 ? matches[0]!.option : null;
    }

    const amount = answer.trim().match(/^(\d+(?:\.\d+)?)(?:\s*(?:years?|yrs?|months?|days?))?$/i);
    if (amount) return matchRange(Number(amount[1]), options);

    const degree = DEGREES.find(([pattern]) => pattern.test(answer));
    if (degree) {
        const matches = options.filter((option) => degree[1].test(option.label));
        if (matches.length === 1) return matches[0]!;
    }

    const contains = (text: string, part: string) => part.length > 2 && ` ${text} `.includes(` ${part} `);
    const related = labelled.filter(({ text }) => contains(text, wanted) || contains(wanted, text));
    if (related.length === 0) return null;
    // The option closest in length to the answer adds or drops the least.
    related.sort((a, b) => Math.abs(a.text.length - wanted.length) - Math.abs(b.text.length - wanted.length));
    const [first, second] = related;
    return second && Math.abs(first!.text.length - wanted.length) === Math.abs(second.text.length - wanted.length) ? null : first!.option;
}

/** Finds every option named in a list such as "TypeScript, PostgreSQL". */
export function matchOptions(answer: string, options: FormFieldOption[]): FormFieldOption[] {
    const whole = options.find((option) => normalizeLabel(option.label) === normalizeLabel(answer));
    // Choices can contain commas themselves, so a semicolon takes precedence.
    const parts = whole ? [answer] : answer.split(/[;\n]/.test(answer) ? /[;\n]+/ : /,+/);
    return [...new Set(parts.map((part) => matchOption(part, options)).filter((option) => option !== null))];
}

/** Whether the answer can be given with the choices on offer. */
export function fitsOptions(answer: string, field: FormField): boolean {
    if (!field.options?.length) return true;
    return /^(checkbox-group|select-multiple)$/.test(field.type) ? matchOptions(answer, field.options).length > 0 : matchOption(answer, field.options) !== null;
}

/** Writes an answer in the format that the field accepts, or returns null if it cannot be. */
export function formatForField(field: FormField, answer: string): string | null {
    const value = answer.trim();
    const date = /^\d{4}-\d{2}-\d{2}/.test(value) ? value.slice(0, 10) : null;
    switch (field.type) {
        case "date":
            return date;
        case "month":
            return date?.slice(0, 7) ?? (/^\d{4}-\d{2}$/.test(value) ? value : null);
        case "number":
        case "range":
            return value.replace(/,/g, "").match(/-?\d+(?:\.\d+)?/)?.[0] ?? null;
        case "url":
            return /^https?:\/\//i.test(value) ? value : /^[\w-]+(\.[\w-]+)+/.test(value) ? `https://${value}` : null;
        case "email":
            return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value) ? value : null;
    }
    const pattern = field.placeholder?.toUpperCase().match(/(DD|MM|YYYY)([/.-])(DD|MM|YYYY)\2(DD|MM|YYYY)/)?.[0];
    if (date && pattern) {
        const [year, month, day] = date.split("-") as [string, string, string];
        return pattern.replace("YYYY", year).replace("MM", month).replace("DD", day);
    }
    // Cutting an answer short could change its meaning.
    return field.maxLength && value.length > field.maxLength ? null : value;
}
