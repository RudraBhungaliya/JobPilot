import type { Locator } from "playwright";
import { formatForField, isAffirmative, matchOption, matchOptions, normalizeLabel } from "./answer-matching.js";
import type { FormField, FormFieldOption, FormPage } from "./form-scanner.js";

/** The answer does not fit the field. `options` lists what the site offers. */
export class UnfillableFieldError extends Error {
    constructor(message: string, readonly options?: FormFieldOption[]) {
        super(message);
        this.name = "UnfillableFieldError";
    }
}

const ACTION_TIMEOUT = 5_000;

/**
 * A form embedded from another site is not drawn while it is outside the window,
 * and Playwright then waits forever for it to stand still.
 */
export async function bringIntoView(control: Locator): Promise<void> {
    try {
        await control.evaluate((element) => element.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" }), undefined, { timeout: ACTION_TIMEOUT });
    } catch {
        // The action itself reports what is wrong with the field.
    }
}

async function choose(control: Locator, native: boolean): Promise<void> {
    if (native) {
        // Styled inputs are covered by their label, so a plain click can miss.
        await control.check({ timeout: 2_000 }).catch(() => control.check({ force: true, timeout: 2_000 }))
            .catch(() => control.evaluate((element) => ((element as HTMLInputElement).labels?.[0] ?? (element as HTMLElement)).click()));
        return;
    }
    await control.click({ timeout: ACTION_TIMEOUT });
}

async function isChosen(control: Locator): Promise<boolean> {
    return control.evaluate((element) =>
        (element as HTMLInputElement).checked === true
        || ["aria-checked", "aria-pressed", "aria-selected"].some((name) => element.getAttribute(name) === "true")
        || /\b(active|selected)\b|_active/i.test(element.className?.toString() ?? ""));
}

async function setCheckbox(control: Locator, checked: boolean): Promise<void> {
    if (await isChosen(control) === checked) return;
    const native = await control.evaluate((element) => element.tagName === "INPUT");
    if (checked) await choose(control, native);
    else await control.click({ timeout: ACTION_TIMEOUT });
    if (await isChosen(control) !== checked) throw new UnfillableFieldError("The site did not keep the choice.");
}

function requireOption(answer: string, options: FormFieldOption[]): FormFieldOption {
    const option = matchOption(answer, options);
    if (!option) throw new UnfillableFieldError(`"${answer}" is not one of the choices.`, options);
    return option;
}

async function visibleOptions(page: FormPage): Promise<Array<{ option: FormFieldOption; control: Locator }>> {
    const controls = page.locator("[role=option]:visible, [role=listbox]:visible li:visible, .pac-item:visible, .dropdown-results > *:visible");
    const labels = await controls.allInnerTexts();
    return labels.slice(0, 300)
        .map((text, index) => ({ option: { label: text.replace(/\s+/g, " ").trim(), value: "" }, control: controls.nth(index) }))
        .filter(({ option }) => option.label && !/^(no (options|results|matches)|loading|searching|select\b)/i.test(option.label));
}

async function waitForOptions(page: FormPage, timeoutMs: number) {
    const deadline = Date.now() + timeoutMs;
    let options = await visibleOptions(page);
    while (options.length === 0 && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 150));
        options = await visibleOptions(page);
    }
    return options;
}

async function chooseFromPopup(page: FormPage, field: FormField, control: Locator, answer: string): Promise<void> {
    await control.click({ timeout: ACTION_TIMEOUT });
    let options = await waitForOptions(page, 1_200);
    const offered = options.map(({ option }) => option);
    let match = matchOption(answer, offered);

    if (!match && field.type === "combobox") {
        const input = await control.evaluate((element) => element.matches("input, textarea")) ? control : control.locator("input").first();
        await input.fill("", { timeout: 2_000 }).catch(() => {});
        // Real key presses: most of these widgets ignore a value set directly.
        await input.pressSequentially(answer.slice(0, 80), { delay: 25, timeout: ACTION_TIMEOUT });
        await new Promise((resolve) => setTimeout(resolve, 400));
        options = await waitForOptions(page, 3_000);
        match = matchOption(answer, options.map(({ option }) => option));
        if (!match && options.length === 0 && offered.length === 0) {
            // A free-text field that only looks like a list.
            const value = await input.inputValue().catch(() => "");
            await input.press("Tab").catch(() => {});
            if (value && await input.inputValue().catch(() => "") === value) return;
        }
        if (!match) await input.fill("").catch(() => {});
    }
    if (!match) {
        await control.press("Escape").catch(() => {});
        throw new UnfillableFieldError(`"${answer}" is not one of the choices.`, offered.length > 0 ? offered : options.map(({ option }) => option));
    }
    await options.find(({ option }) => option === match)!.control.click({ timeout: ACTION_TIMEOUT });
}

/** After typing a place, picks the matching suggestion if the site offers any. */
async function acceptSuggestion(page: FormPage, field: FormField, answer: string): Promise<void> {
    if (!/location|city|address|where.*(live|based)/i.test(field.label)) return;
    const suggestions = await waitForOptions(page, 1_500);
    const match = matchOption(answer, suggestions.map(({ option }) => option));
    if (match) await suggestions.find(({ option }) => option === match)!.control.click({ timeout: ACTION_TIMEOUT });
}

/** Puts an answer into a field and confirms that the site kept it. */
export async function fillField(page: FormPage, field: FormField, answer: string): Promise<string> {
    const control = page.locator(field.selector).first();
    const options = field.options ?? [];
    await bringIntoView(options[0]?.selector ? page.locator(options[0].selector).first() : control);

    switch (field.type) {
        case "radio":
        case "buttons": {
            const option = requireOption(answer, options);
            const target = page.locator(option.selector!).first();
            await choose(target, field.type === "radio" && await target.evaluate((element) => element.tagName === "INPUT"));
            if (field.type === "radio" && !(await isChosen(target))) throw new UnfillableFieldError("The site did not keep the choice.", options);
            return option.label;
        }
        case "checkbox": {
            await setCheckbox(control, isAffirmative(answer) || normalizeLabel(answer) === normalizeLabel(field.label));
            return answer;
        }
        case "checkbox-group": {
            const chosen = matchOptions(answer, options);
            if (chosen.length === 0) throw new UnfillableFieldError(`"${answer}" is not one of the choices.`, options);
            for (const option of chosen) await setCheckbox(page.locator(option.selector!).first(), true);
            return chosen.map((option) => option.label).join(", ");
        }
        case "select":
        case "select-one":
        case "select-multiple": {
            const chosen = field.type === "select-multiple" ? matchOptions(answer, options) : [requireOption(answer, options)];
            if (chosen.length === 0) throw new UnfillableFieldError(`"${answer}" is not one of the choices.`, options);
            // Libraries such as Select2 hide the real control but still listen to it.
            await control.selectOption(chosen.map((option) => (option.value ? { value: option.value } : { label: option.label })), { force: true, timeout: ACTION_TIMEOUT });
            return chosen.map((option) => option.label).join(", ");
        }
        case "listbox":
        case "combobox":
            await chooseFromPopup(page, field, control, answer);
            return answer;
        case "contenteditable":
            await control.fill(answer, { timeout: ACTION_TIMEOUT });
            if (!(await control.textContent())?.trim()) throw new UnfillableFieldError("The site did not keep the text.");
            return answer;
    }

    const value = formatForField(field, answer);
    if (value === null) throw new UnfillableFieldError(`"${answer.slice(0, 80)}" does not fit this ${field.type} field.`);
    await control.fill(value, { timeout: ACTION_TIMEOUT });
    const digits = (text: string) => text.replace(/\D/g, "");
    let kept = await control.inputValue();
    if (kept !== value && !(digits(value) && digits(kept) === digits(value))) {
        // Input masks and controlled inputs need real key presses.
        await control.fill("");
        await control.pressSequentially(value, { delay: 20, timeout: 15_000 });
        kept = await control.inputValue();
        const same = normalizeLabel(kept) === normalizeLabel(value) || (digits(value).length >= 4 && digits(kept).endsWith(digits(value).slice(-8)));
        if (!same) throw new UnfillableFieldError("The site did not keep the value.");
    }
    if (field.type === "text" || field.type === "search") await acceptSuggestion(page, field, value);
    return value;
}
