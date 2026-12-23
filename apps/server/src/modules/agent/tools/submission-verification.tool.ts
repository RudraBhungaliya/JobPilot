import type { Page } from "playwright";

export interface SubmissionVerificationResult {
  verified: boolean;
  reason: string;
  confirmationUrl: string;
  confirmationId?: string;
}

const NOTICES = '[role="alert"], [role="status"], .success, .confirmation, .application-success, [data-testid*="success"], [data-testid*="confirmation"]';

/** "Resume uploaded successfully" is not a confirmation, so these all name the application. */
const CONFIRMATIONS = [
  /application (was |has been |is )?(successfully )?(submitted|received|sent|complete)/i,
  /(successfully|have) (submitted|sent|received) (your|the) application/i,
  /we('ve| have)? received your application/i,
  /thanks? (you )?(so much )?for (applying|your application|submitting|your interest in joining)/i,
  /\byou('ve| have) (successfully )?applied\b/i,
  /\byou applied to\b/i,
];
const ALREADY_APPLIED = /already (applied|submitted an application)|application already exists|previously applied|you have submitted an application/i;
const ERRORS = /this field is required|required field|please correct|something went wrong|application failed|(unable to|could not|error) submit/i;

class SubmissionVerificationTool {
  /** The visible text, including forms that are embedded in a frame. */
  async readText(page: Page): Promise<string> {
    const main = await page.locator("body").innerText();
    if (typeof page.frames !== "function") return main;
    const embedded = await Promise.all(page.frames().filter((frame) => frame !== page.mainFrame())
      .map((frame) => frame.locator("body").innerText({ timeout: 1_000 }).catch(() => "")));
    return [main, ...embedded].join("\n");
  }

  /**
   * Looks for the employer's own confirmation. `before` is the page text from
   * just before submitting; text that was already there proves nothing.
   */
  async verify(page: Page, before = ""): Promise<SubmissionVerificationResult> {
    const confirmationUrl = page.url();
    const body = await this.readText(page);
    const notices = await page.locator(NOTICES).allInnerTexts().catch(() => [] as string[]);

    if (ALREADY_APPLIED.test(body) && !ALREADY_APPLIED.test(before)) {
      return { verified: false, reason: "already applied", confirmationUrl };
    }
    for (const text of [...notices, body]) {
      const match = CONFIRMATIONS.map((pattern) => text.match(pattern)?.[0]).find((found) => found && !before.includes(found));
      if (match) {
        return {
          verified: true,
          reason: `Confirmation text detected: "${match}".`,
          confirmationUrl,
          confirmationId: this.extractConfirmationIdFromText(body) ?? this.extractConfirmationIdFromUrl(confirmationUrl),
        };
      }
    }
    if (/\/(thanks|thank-you|thank_you|confirmation|success|submitted)(\/|\?|$)/i.test(confirmationUrl)) {
      return {
        verified: true,
        reason: "Employer confirmation URL detected after submit.",
        confirmationUrl,
        confirmationId: this.extractConfirmationIdFromUrl(confirmationUrl),
      };
    }
    const error = body.match(ERRORS)?.[0];
    return {
      verified: false,
      reason: error ? `Submission error detected: "${error}".` : "Application submission could not be verified.",
      confirmationUrl,
    };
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
