import type { Page } from "playwright";

import { findFormRoot } from "../../browser/form/form-scanner.js";
import { findButton } from "../../browser/form/page-state.js";

export interface SubmissionVerificationResult {
  verified: boolean;
  reason: string;
  /** The employer's own words. */
  text?: string;
  confirmationUrl: string;
  confirmationId?: string;
}

/** What the page showed just before submitting. Whatever was there already proves nothing. */
export interface PageBefore { text: string; url: string }

/** Each states that the application arrived. "Resume uploaded successfully" does not. */
const CONFIRMATIONS = [
  /\bapplication (was|has been|is) (now )?(successfully )?(submitted|received|sent|complete)\b/i,
  /^(your |job )?application (successfully )?(submitted|received|sent|complete)( successfully)?\W*$/i,
  /\b(successfully|have|we) (successfully )?(submitted|sent|received) (your|the) application\b/i,
  /\bthanks? (you )?(so much |very much )?for (applying|your application|submitting your application)\b/i,
  /\byou('ve| have) (just )?(successfully )?applied\b/i,
];
/** Polite words that job ads use too. They count only next to words about an application that was made. */
const THANKS = /\bthanks? (you )?(so much |very much )?for your interest in\b/i;
const APPLICATION_MADE = /\b(by|for) submitting your application\b|\breview your (application|resume|qualifications)\b/i;
/** "Once your application is submitted, ..." and "we have not received your application" are not confirmations. */
const NOT_YET = /\b(once|after|when|whenever|if|before|until|unless|as soon as|not|never|cannot|unable|ensure|make sure|every|any)\b|n't\b/i;
const ALREADY_APPLIED = /\byou('ve| have)? already (applied|submitted an application)\b|\bapplication already exists\b/i;
const ERRORS = /this field is required|required field|please correct|something went wrong|application failed|(unable to|could not|error) submit/i;
const FAILURES = /something went wrong|application failed|(unable to|could not|error) submit/i;
/** Hiring systems that open these addresses only after a form was accepted. */
const CONFIRMATION_PAGES = [/^https:\/\/[\w.-]*greenhouse\.io\/.+\/confirmation\/?$/i, /^https:\/\/[\w.-]*lever\.co\/.+\/thanks\/?$/i];

const sentences = (text: string) => text.replace(/\u2019/g, "'").split(/\n+|(?<=[.!?])\s+/).map((part) => part.trim()).filter(Boolean);

class SubmissionVerificationTool {
  /** The visible text, including forms that are embedded in a frame. */
  async readText(page: Page): Promise<string> {
    const main = await page.locator("body").innerText();
    const embedded = await Promise.all(page.frames().filter((frame) => frame !== page.mainFrame())
      .map((frame) => frame.locator("body").innerText({ timeout: 1_000 }).catch(() => "")));
    return [main, ...embedded].join("\n");
  }

  /** Looks for the employer's own confirmation. In doubt the answer is no, and the candidate is asked. */
  async verify(page: Page, before: PageBefore): Promise<SubmissionVerificationResult> {
    const confirmationUrl = page.url();
    const body = await this.readText(page);
    const known = new Set(sentences(before.text));
    const fresh = sentences(body).filter((sentence) => !known.has(sentence));
    const refuse = (reason: string) => ({ verified: false, reason, confirmationUrl });

    const onFile = fresh.find((sentence) => this.states(sentence, ALREADY_APPLIED));
    if (onFile) return { ...refuse("already applied"), text: onFile };

    const address = confirmationUrl.split(/[?#]/)[0]!;
    const arrived = address !== before.url.split(/[?#]/)[0] && CONFIRMATION_PAGES.some((pattern) => pattern.test(address));
    const thanks = fresh.some((sentence) => APPLICATION_MADE.test(sentence)) ? fresh.find((sentence) => this.states(sentence, THANKS)) : undefined;
    const text = fresh.find((sentence) => CONFIRMATIONS.some((pattern) => this.states(sentence, pattern))) ?? thanks ?? (arrived ? fresh[0] : undefined);
    if (!text) {
      const error = body.match(ERRORS)?.[0];
      return refuse(error ? `Submission error detected: "${error}".` : "Application submission could not be verified.");
    }
    const failure = fresh.find((sentence) => FAILURES.test(sentence));
    if (failure) return refuse(`The employer's site also reported a problem: "${failure.slice(0, 200)}".`);
    if (await this.isFormOpen(page)) return refuse(`The employer's site says "${text.slice(0, 200)}", but the form is still open.`);

    return {
      verified: true,
      reason: `The employer's site confirmed it: "${text.slice(0, 200)}"`,
      text: text.slice(0, 500),
      confirmationUrl,
      confirmationId: this.extractConfirmationIdFromText(fresh.join("\n")) ?? (confirmationUrl === before.url ? undefined : this.extractConfirmationIdFromUrl(confirmationUrl)),
    };
  }

  /** A picture of the confirmation, for the candidate to keep. */
  async capture(page: Page, text: string): Promise<Uint8Array | undefined> {
    try {
      await page.getByText(text.slice(0, 80)).first().scrollIntoViewIfNeeded({ timeout: 1_000 }).catch(() => {});
      return await page.screenshot({ type: "jpeg", quality: 70, timeout: 10_000 });
    } catch {
      return undefined;
    }
  }

  private states(sentence: string, pattern: RegExp): boolean {
    const match = pattern.exec(sentence);
    return match !== null && !sentence.endsWith("?") && !NOT_YET.test(sentence.slice(0, match.index));
  }

  private async isFormOpen(page: Page): Promise<boolean> {
    const { root, fields } = await findFormRoot(page);
    return fields.length >= 2 && (await findButton(root, "submit")) !== null;
  }

  /** A reference must be introduced as one and contain a digit; ordinary words are not references. */
  extractConfirmationIdFromText(text: string): string | undefined {
    return text.match(/(?:confirmation|application|reference)\s*(?:#|id|number|no\.?|code)\s*(?:is)?\s*[:#-]?\s*((?=[a-z0-9_-]*\d)[a-z0-9_-]{5,32})/i)?.[1];
  }

  extractConfirmationIdFromUrl(url: string): string | undefined {
    try {
      const { searchParams } = new URL(url);
      return ["confirmation", "confirmationId", "applicationId", "reference"].map((key) => searchParams.get(key))
        .find((value): value is string => !!value && value.length >= 5);
    } catch {
      return undefined;
    }
  }
}

export default new SubmissionVerificationTool();
