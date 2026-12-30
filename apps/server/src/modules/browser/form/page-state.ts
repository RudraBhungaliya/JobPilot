import type { Locator, Page } from "playwright";
import type { FormPage } from "./form-scanner.js";

export interface HumanVerification {
    detected: boolean;
    type?: string;
    message?: string;
}

const CHALLENGES = [
    { selector: 'iframe[src*="recaptcha"], .g-recaptcha', type: "reCAPTCHA", message: "Google reCAPTCHA verification challenge detected." },
    { selector: 'iframe[src*="hcaptcha"], .h-captcha', type: "hCaptcha", message: "hCaptcha human verification challenge detected." },
    { selector: 'iframe[src*="turnstile"], iframe[src*="challenges.cloudflare.com"], .cf-turnstile, #challenge-stage', type: "Cloudflare Turnstile", message: "Cloudflare bot challenge detected." },
    { selector: 'iframe[src*="arkoselabs"], iframe[src*="funcaptcha"]', type: "Arkose", message: "Arkose Labs verification challenge detected." },
    { selector: 'iframe[src*="awswaf"], #aws-waf-captcha, .aws-waf-captcha', type: "AWS WAF Captcha", message: "AWS WAF Captcha challenge detected." },
];

export const OTP_SELECTOR =
    'input[autocomplete="one-time-code"], input[name*="otp" i], input[name*="2fa" i], input[name*="mfa" i], ' +
    'input[name*="passcode" i], input[name*="verification" i], [data-testid*="otp" i] input, [data-testid*="2fa" i] input';

const EMAIL_CHECK_SELECTORS = [".email-verification", '[data-testid*="email-verification" i]', '[data-testid*="email-confirm" i]'];

/**
 * True when a person has to act. Most application pages load an invisible
 * reCAPTCHA that never asks anything, so its presence alone means nothing.
 */
async function needsAction(locator: Locator): Promise<boolean> {
    if ((await locator.count()) === 0) return false;
    if (typeof locator.evaluateAll !== "function") return true;
    return locator.evaluateAll((elements) => {
        const answered = Array.from(document.querySelectorAll<HTMLTextAreaElement | HTMLInputElement>(
            '[name="g-recaptcha-response"], [name="h-captcha-response"], [name="cf-turnstile-response"]',
        )).some((field) => field.value.length > 20);
        if (answered) return false;
        return elements.some((element) => {
            if (element.closest(".grecaptcha-badge") || element.getAttribute("data-size") === "invisible") return false;
            if (/[?&]size=invisible/.test(element.getAttribute("src") ?? "")) return false;
            const box = element.getBoundingClientRect();
            if (box.width < 40 || box.height < 40 || box.top < -1000) return false;
            for (let node: Element | null = element; node; node = node.parentElement) {
                const style = getComputedStyle(node);
                if (style.visibility === "hidden" || style.display === "none" || style.opacity === "0") return false;
            }
            return true;
        });
    });
}

async function anyVisible(locator: Locator): Promise<boolean> {
    const count = await locator.count();
    if (count === 0) return false;
    if (typeof locator.nth !== "function") return true;
    for (let index = 0; index < Math.min(count, 10); index++) {
        if (await locator.nth(index).isVisible()) return true;
    }
    return false;
}

export async function detectHumanVerification(page: FormPage): Promise<HumanVerification> {
    for (const { selector, type, message } of CHALLENGES) {
        if (await needsAction(page.locator(selector)).catch(() => false)) return { detected: true, type, message };
    }
    if (await anyVisible(page.locator(OTP_SELECTOR)).catch(() => false)) {
        return { detected: true, type: "2FA_OTP", message: "A one-time passcode or verification code is required." };
    }
    for (const selector of EMAIL_CHECK_SELECTORS) {
        if (await anyVisible(page.locator(selector)).catch(() => false)) {
            return { detected: true, type: "EMAIL_VERIFICATION", message: "Email verification required: check your inbox for the link or code." };
        }
    }

    // Forms contain phrases such as "Confirm your email address", so the text
    // is only trusted on a page that has no form.
    const inputs = await page.locator("input:not([type=hidden]):visible, textarea:visible, select:visible").count().catch(() => 0);
    if (inputs > 2) return { detected: false };
    const text = (await page.locator("body").innerText().catch(() => "")).toLowerCase();
    if (/verify you are human|checking your browser|just a moment\.\.\.|complete the security check|solve the puzzle|security verification required|unusual traffic|bot challenge|security check[\s\S]*support id/.test(text)) {
        return { detected: true, type: "SECURITY_CHALLENGE", message: "The site is asking to verify that you are human." };
    }
    if (/verification email sent|check your email to verify|sent (you )?a verification (link|code)|verify your email/.test(text)) {
        return { detected: true, type: "EMAIL_VERIFICATION", message: "Email verification required: check your inbox for the link or code." };
    }
    if (/enter the \d-digit code|enter the code sent to|two-factor authentication|two-step verification/.test(text)) {
        return { detected: true, type: "2FA_OTP", message: "A one-time passcode or verification code is required." };
    }
    return { detected: false };
}

/** The page is a sign-in page, not a page that merely links to one. */
export async function asksForPassword(page: Page): Promise<boolean> {
    if (await anyVisible(page.locator('input[type="password"]')).catch(() => false)) return true;
    return /accounts\.google\.com|login\.microsoftonline|login\.live\.com|idmsa\.apple\.com|\/(login|signin|sign-in|sso)\b/i.test(page.url());
}

export async function detectSignIn(page: Page, fieldCount: number): Promise<boolean> {
    if (await asksForPassword(page)) return true;
    if (fieldCount > 1) return false;
    return anyVisible(page.getByRole("button", { name: /^(sign in|log ?in|continue with (google|email|linkedin)|create (an )?account)/i })).catch(() => false);
}

const WORKDAY = /myworkday(jobs|site)\.com|workday\.com/i;
const WORKDAY_CONTENT = '[data-automation-id="adventureButton"]:visible, [data-automation-id="applyManually"]:visible, [data-automation-id="errorContainer"]:visible, input:visible, [data-automation-id*="signIn" i]:not([data-automation-id="utilityButtonSignIn"]):visible';

/** Some sites are blank at first and draw their page later. False when nothing appeared. */
export async function waitForContent(page: Page, timeout = 15_000): Promise<boolean> {
    if (WORKDAY.test(page.url())) {
        const content = page.locator(WORKDAY_CONTENT);
        await content.or(page.getByText(/^(security check|verify you are human)/i)).first().waitFor({ timeout }).catch(() => {});
        return anyVisible(content);
    }
    return page.waitForFunction(() => (document.body?.innerText ?? "").trim() !== "", undefined, { timeout: Math.min(timeout, 5_000) }).then(() => true, () => false);
}

/** Whether the page still offers to sign in, also when its form is not open. */
async function isSignedOut(page: Page, fieldCount: number): Promise<boolean> {
    if (await anyVisible(page.locator('[data-automation-id="utilityButtonSignIn"]')).catch(() => false)) return true;
    return detectSignIn(page, fieldCount);
}

export type SignInState = "signed_in" | "signed_out" | "unknown";

/** A page that has not appeared yet, or that asks for a check, proves nothing. */
export async function readSignInState(page: Page, fieldCount: () => Promise<number>): Promise<SignInState> {
    if (!(await waitForContent(page))) return "unknown";
    if ((await detectHumanVerification(page)).detected) return "unknown";
    return (await isSignedOut(page, await fieldCount())) ? "signed_out" : "signed_in";
}

export async function isPostingClosed(page: Page): Promise<boolean> {
    const text = (await page.locator("body").innerText().catch(() => "")).slice(0, 5_000);
    return /no longer (available|accepting|open|active)|position has been (filled|closed)|job (has expired|is closed|not found)|posting (is|has been) closed|the job you are looking for/i.test(text)
        || /[?&]error=true\b/.test(page.url());
}

export type ButtonKind = "submit" | "next" | "apply";

const BUTTONS = 'button:visible, input[type="submit"]:visible, input[type="button"]:visible, [role="button"]:visible, [role="tab"]:visible, a:visible';
const NOT_THESE = /linkedin|indeed|google|facebook|apple|seek|dropbox|sign ?in|log ?in|draft|later|cancel|back|previous|share|alert|referral|refer a|upload|attach|autofill|similar|search|filter|how to|view all/i;
const KINDS: Record<ButtonKind, RegExp> = {
    submit: /^(submit( (my |your )?application)?|send( my| your)? application|complete (my |your )?application|finish( application)?|apply( now)?|submit and apply|confirm and submit)$/i,
    next: /^(next( step| page)?|continue( application| to .{1,30})?|save (and|&) (continue|next)|proceed|review( application| (and|&) submit)?)$/i,
    apply: /^(apply( now| here| manually| online| today)?|apply (for|to) (this |the )?(job|role|position|opening)|apply on company (site|website)|start (your )?application|i'?m interested|begin application|continue application|application( form)?)$/i,
};

/** Finds a button by its meaning. Third-party "Apply with…" buttons are never used. */
export async function findButton(root: FormPage, kind: ButtonKind): Promise<Locator | null> {
    const buttons = root.locator(BUTTONS);
    const labels = await buttons.evaluateAll((elements) => elements.map((element) => ({
        text: ((element as HTMLInputElement).value && element.tagName === "INPUT" ? (element as HTMLInputElement).value : element.textContent ?? "").replace(/[›»→>]+/g, "").replace(/\s+/g, " ").trim(),
        aria: element.getAttribute("aria-label") ?? "",
        link: element.tagName === "A",
        disabled: (element as HTMLButtonElement).disabled === true || element.getAttribute("aria-disabled") === "true",
        submits: (element as HTMLButtonElement).type === "submit" && ((element as HTMLButtonElement).form?.querySelectorAll("input:not([type=hidden]), textarea, select").length ?? 0) > 1,
    })));
    const matches = (label: (typeof labels)[number]) => {
        if (label.disabled || (kind !== "apply" && label.link) || NOT_THESE.test(label.text)) return false;
        return KINDS[kind].test(label.text) || (label.text === "" && KINDS[kind].test(label.aria));
    };
    // The last match is the one at the end of the form.
    let index = kind === "apply" ? labels.findIndex(matches) : labels.findLastIndex(matches);
    // "Apply manually" is a choice that covers the "Apply" button which opened it.
    if (kind === "apply") index = Math.max(index, labels.findIndex((label) => matches(label) && /manually/i.test(label.text)));
    if (index < 0 && kind === "submit") {
        index = labels.findLastIndex((label) => label.submits && !label.disabled && !NOT_THESE.test(label.text) && !KINDS.next.test(label.text));
    }
    return index < 0 ? null : buttons.nth(index);
}
