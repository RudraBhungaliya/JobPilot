import test from "node:test";
import assert from "node:assert/strict";
import { chromium, type Browser, type Page } from "playwright";
import { prisma } from "@jobpilot/database";
import { fingerprintOf } from "../modules/application/application-questions.js";
import formTool, { type ApplicationProgress, type CompleteApplicationOptions } from "../modules/agent/tools/form.tool.js";
import formQuestionAIService from "../modules/ai/form-question-ai.service.js";
import { formatForField, matchOption } from "../modules/browser/form/answer-matching.js";
import { mayAcceptNotice } from "../modules/browser/form/answer-policy.js";
import type { FormField } from "../modules/browser/form/form-scanner.js";
import { startForms } from "./fixtures/application-forms.js";

const options = (...labels: string[]) => labels.map((label) => ({ label, value: label }));
const field = (changes: Partial<FormField>): FormField => ({ selector: "#x", name: "", type: "text", label: "", required: true, ...changes });

test("An option is chosen only when it means the same", () => {
    assert.equal(matchOption("Yes", options("Yes, I am authorized", "No, I am not"))?.label, "Yes, I am authorized");
    assert.equal(matchOption("Yes", options("Yes, now", "Yes, in future", "No")), null);
    assert.equal(matchOption("4", options("0-2 years", "3-5 years", "6+ years"))?.label, "3-5 years");
    assert.equal(matchOption("B.Tech", options("High school", "Bachelor's degree", "Master's degree"))?.label, "Bachelor's degree");
    assert.equal(matchOption("India", options("Indiana", "Indonesia", "India (+91)"))?.label, "India (+91)");
    assert.equal(matchOption("Purple", options("Red", "Green")), null);
});

test("Answers are written in the field's format or not at all", () => {
    assert.equal(formatForField(field({ placeholder: "DD/MM/YYYY" }), "2027-01-15"), "15/01/2027");
    assert.equal(formatForField(field({ type: "date" }), "30 days"), null);
    assert.equal(formatForField(field({ type: "url" }), "linkedin.com/in/a"), "https://linkedin.com/in/a");
    assert.equal(formatForField(field({ maxLength: 5 }), "too long"), null);
});

test("Only routine notices are accepted for the candidate", () => {
    const box = (label: string) => mayAcceptNotice(field({ type: "checkbox", label }));
    assert.equal(box("I have read and agree to the Privacy Policy"), true);
    assert.equal(box("I certify that my answers are true and I agree to the terms"), false);
    assert.equal(box("I consent to a background check"), false);
    assert.equal(box("I agree to receive marketing messages"), false);
});

test("Filling real forms in Chromium", async (t) => {
    const forms = await startForms();
    let browser: Browser;
    let userId = "";
    let resumeId = "";
    let applicationId = "";
    let page: Page;

    t.before(async () => {
        browser = await chromium.launch();
        const user = await prisma.user.create({
            data: {
                email: `forms-${Date.now()}@example.com`, password: "x",
                profile: { create: {
                    firstName: "Asha", lastName: "Rao", email: "asha@example.com", phone: "+91 98765 43210", city: "Pune", state: "Maharashtra", country: "India", zipCode: "411001",
                    yearsOfExperience: 4, linkedin: "linkedin.com/in/asha", currentCompany: "Acme", sponsorshipRequired: false, willingToRelocate: true, is18OrOlder: true,
                } },
            },
        });
        userId = user.id;
        const company = await prisma.company.create({ data: { userId, name: "Example" } });
        const job = await prisma.job.create({ data: { userId, companyId: company.id, title: "Engineer", location: "Pune", url: `${forms.url}/job` } });
        resumeId = (await prisma.resume.create({ data: { userId, title: "Resume", originalName: "asha.pdf", fileUrl: "/tmp/none.pdf" } })).id;
        applicationId = (await prisma.application.create({ data: { userId, jobId: job.id, resumeId, status: "SUBMITTING" } })).id;
        formQuestionAIService.setMockProvider((prompt) => {
            const question = prompt.split("QUESTION: ")[1] ?? "";
            if (question.startsWith("Why do you want")) return "I enjoy building reliable systems.";
            if (question.startsWith("Which skills")) return "TypeScript, PostgreSQL";
            return "N/A";
        });
    });
    t.beforeEach(async () => {
        forms.submissions.length = 0;
        page = await (await browser.newContext()).newPage();
    });
    t.afterEach(() => page.context().close());
    t.after(async () => {
        formQuestionAIService.setMockProvider(null);
        await browser.close();
        await forms.close();
        await prisma.user.delete({ where: { id: userId } });
    });

    const complete = async (path: string, extra: Partial<CompleteApplicationOptions> = {}) => {
        await page.goto(`${forms.url}${path}`);
        return formTool.completeApplication(page, {
            userId, resumeId, applicationId, coverLetter: async () => "Dear team", submitWaitMs: 4_000,
            resume: { originalName: "asha.pdf", buffer: Buffer.from("%PDF-1.4") }, ...extra,
        });
    };
    const answer = async (questions: object[], answers: Record<string, string>) => {
        await prisma.humanAction.create({ data: { userId, applicationId, questions, answers, resolvedAt: new Date() } });
    };

    await t.test("asks for what is unknown instead of guessing", async () => {
        const result = await complete("/everything");
        assert.equal(result.stop, "missing_fields", result.reason);
        assert.deepEqual(result.missingFields.map(({ field: missing }) => missing.label), ["Available start date"]);
        assert.equal(forms.submissions.length, 0);
    });

    await t.test("fills every kind of field", async () => {
        await answer([{ selector: "q1", label: "Available start date" }], { q1: "2027-02-01" });
        const result = await complete("/everything");
        assert.equal(result.success, true, result.reason);
        assert.equal(result.confirmationId, "APP-12345");
        assert.equal(forms.submissions.length, 1);
        assert.deepEqual(forms.submissions[0]!.fields, {
            fn: ["Asha"], ln: ["Rao"], email: ["asha@example.com"], phone: ["+91 98765 43210"], country: ["in"], exp: ["b"], spons: ["0"],
            skills: ["ts", "pg"], start: ["2027-02-01"], linkedin: ["https://linkedin.com/in/asha"], why: ["I enjoy building reliable systems."],
            gender: ["I prefer not to say"], company: ["Acme"], referrer: [""], resume: ["asha.pdf"], cover: ["cover-letter.txt"], privacy: ["on"],
            relocate: ["Yes"], city: ["Pune, Maharashtra, India"], adult: ["Yes"], zip: ["411001"],
        });
    });

    await t.test("fills a Lever location, whose label holds hidden messages", async () => {
        await page.setContent(`<form><label><div>Current location</div><div><input name="location" oninput="r.innerHTML='<div>Pune, Maharashtra, India</div>'"><input type="hidden" name="selectedLocation">
            <div><div id="r" class="dropdown-results" onclick="document.querySelector('[name=selectedLocation]').value='Pune'"></div><div style="display:none">No location found. Try entering a different location</div></div></div></label></form>`);
        const fields = await formTool.detectFields(page);
        assert.deepEqual(fields.map(({ label }) => label), ["Current location"]);
        const [result] = await formTool.fillFields(page, fields, userId, resumeId);
        assert.equal(result?.value, "Pune, Maharashtra, India");
        assert.equal(await page.locator("[name=selectedLocation]").inputValue(), "Pune");
    });

    await t.test("goes through several steps and continues with saved answers", async () => {
        const saved: ApplicationProgress[] = [];
        const onProgress = async (progress: ApplicationProgress) => void saved.push(progress);
        const first = await complete("/job", { onProgress });
        assert.equal(first.stop, "missing_fields");
        assert.deepEqual(first.missingFields.map(({ field: missing }) => missing.label), ["What is your badge colour?"]);
        assert.equal(saved.at(-1)!.answers.Phone, "+91 98765 43210");

        const second = await complete("/job", { onProgress, savedAnswers: { ...saved.at(-1)!.answers, "What is your badge colour?": "Blue" } });
        assert.equal(second.success, true, second.reason);
        assert.equal(saved.at(-1)!.submitAttempted, true);
        assert.deepEqual(forms.submissions[0]!.fields, { first: ["Asha"], email: ["asha@example.com"], badge: ["Blue"], phone: ["+91 98765 43210"], city: ["Pune"] });
    });

    await t.test("finds a form inside a frame", async () => {
        const result = await complete("/frame");
        assert.equal(forms.submissions.length, 1);
        assert.equal(result.success, true, result.reason);
    });

    await t.test("reports a submission that the site does not confirm", async () => {
        const result = await complete("/silent");
        assert.equal(result.stop, "unconfirmed");
        assert.equal(forms.submissions.length, 1, "the button is pressed only once");
    });

    await t.test("reports fields that the site refuses", async () => {
        const result = await complete("/refuses");
        assert.equal(result.stop, "missing_fields");
        assert.deepEqual(result.missingFields.map(({ field: missing }) => missing.label), ["Email"]);
    });

    await t.test("fills the form but leaves a visible challenge to the candidate", async () => {
        const result = await complete("/captcha");
        assert.equal(result.stop, "challenge");
        assert.equal(result.humanVerification.type, "hCaptcha");
        assert.equal(await page.locator("[name=first]").inputValue(), "Asha");
        assert.equal(forms.submissions.length, 0);
    });

    await t.test("filling in a form again gives the answers that were approved", async () => {
        await answer([{ selector: "Available start date", label: "Available start date" }], { "Available start date": "2027-03-01" });
        const seen: string[] = [];
        let answers: Record<string, string> = {};
        const isApproved = (given: Record<string, string>) => { answers = given; seen.push(fingerprintOf(given)); return false; };
        assert.equal((await complete("/everything", { isApproved })).stop, "approval");
        assert.equal((await complete("/everything", { isApproved, savedAnswers: answers })).stop, "approval");
        await formTool.completeApplication(page, { userId, resumeId, applicationId, isApproved, savedAnswers: answers, awaitedApproval: true });
        assert.equal(seen.length, 3);
        assert.equal(new Set(seen).size, 1);
        assert.equal(forms.submissions.length, 0);
    });

    await t.test("never types a password", async () => {
        const result = await complete("/login");
        assert.equal(result.stop, "sign_in");
        assert.equal(await page.locator("[name=pw]").inputValue(), "");
    });

    await t.test("goes past a sign-in link in the header to the sign-in page itself", async () => {
        const result = await complete("/portal");
        assert.equal(result.stop, "sign_in");
        assert.equal(new URL(page.url()).pathname, "/login");
    });

    await t.test("recognises a closed job", async () => assert.equal((await complete("/closed")).stop, "closed"));

    await t.test("enters the one-time code that the candidate gave", async () => {
        assert.equal((await complete("/otp")).stop, "challenge");
        await answer([{ selector: "human_verification_step", label: "Verification code" }], { otp_code: "482913" });
        const result = await complete("/otp");
        assert.equal(result.success, true, result.reason);
    });
});
