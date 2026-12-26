import type { FormField } from "./form-scanner.js";

/** Questions with legal or personal consequences. Only the candidate may answer them. */
const PERSONAL_DECLARATION = /authori[sz]|legally|right to work|eligible to work|sponsor|visa|immigration|citizen|18 years|\bage\b|convict|criminal|felony|background check|drug|disab|veteran|military|race|ethnic|gender|\bsex\b|pronoun|orientation|religion|caste|clearance|non.?compete|restrictive covenant|previously (worked|employed)|former employee|related to|relative|conflict of interest|salary|compensation|\bctc\b|notice period|relocat/i;

/** Contact fields that belong to somebody other than the candidate. */
const ABOUT_ANOTHER_PERSON = /\breferr|\breference|emergency|manager'?s?\b|supervisor|recruiter|spouse|parent|guardian|next of kin/i;

/** "Years of experience with Kubernetes" is not the candidate's total experience. */
const SPECIFIC_EXPERIENCE = /years?.*experience.*\b(with|in|using|as)\b|experience.*\b(with|in|using)\b.*years?/i;
const TOTAL_EXPERIENCE = /\b(total|overall|full.?time|professional|work|industry)\b[^?]*experience/i;

const ATTESTATION = /certif|attest|swear|declare|true and (complete|correct|accurate)|accurate and complete|under penalty|electronic signature|e-?sign/i;
const OPTIONAL_CONTACT = /marketing|newsletter|talent (community|network|pool)|future (opportunit|opening|role|job|position)|\bsms\b|text messages?|whatsapp|promotional|job alerts?|other (jobs|roles|opportunities)/i;
const REQUIRED_NOTICE = /privacy|terms|data (processing|protection|policy)|gdpr|process(ing)? (of )?my (personal )?(data|information)|candidate (notice|policy)|i (agree|consent|acknowledge)|acknowledge/i;
const DEMOGRAPHIC = /gender|race|ethnic|veteran|disab|orientation|pronoun|transgender|hispanic|latin/i;

export function isPersonalDeclaration(field: FormField): boolean {
    return PERSONAL_DECLARATION.test(`${field.label} ${field.name}`) || ATTESTATION.test(field.label);
}

/** Neither the profile nor the resume can answer questions about somebody else. */
export function isAboutAnotherPerson(field: FormField): boolean {
    return ABOUT_ANOTHER_PERSON.test(`${field.label} ${field.name}`);
}

/** The profile must not be used for this question, even if some words match. */
export function isOutsideProfile(field: FormField): boolean {
    if (/^why\b|\b(this|our) (role|position|company|job|team)\b/i.test(field.label) && !PERSONAL_DECLARATION.test(field.label)) return true;
    return isAboutAnotherPerson(field) || (SPECIFIC_EXPERIENCE.test(field.label) && !TOTAL_EXPERIENCE.test(field.label));
}

/**
 * Accepting a privacy notice is part of applying, which the candidate asked
 * for. Signing a statement of fact or opting in to marketing is not.
 */
export function mayAcceptNotice(field: FormField): boolean {
    return field.type === "checkbox" && field.required && REQUIRED_NOTICE.test(field.label)
        && !ATTESTATION.test(field.label) && !OPTIONAL_CONTACT.test(field.label)
        && !/background|drug|author|sponsor|legally|18/i.test(field.label);
}

/** Demographic questions always allow a neutral answer, which reveals nothing. */
export function neutralDemographicOption(field: FormField): string | null {
    if (!field.required || !DEMOGRAPHIC.test(`${field.label} ${field.name}`)) return null;
    return field.options?.find((option) => /decline|prefer not|do not wish|don't wish|not to (say|answer|disclose)|choose not/i.test(option.label))?.label ?? null;
}
