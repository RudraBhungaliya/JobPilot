import type { Frame, Page } from "playwright";

export type FormPage = Page | Frame;

export interface FormFieldOption {
    label: string;
    value: string;
    /** Selector of the control that chooses this option, for radio and button groups. */
    selector?: string;
}

export interface FormField {
    selector: string;
    name: string;
    /**
     * An input type, or: select, select-multiple, textarea, contenteditable,
     * combobox, listbox, radio, checkbox, checkbox-group, buttons.
     */
    type: string;
    label: string;
    required: boolean;
    options?: FormFieldOption[];
    /** What the field already contains. */
    value?: string;
    placeholder?: string;
    accept?: string;
    maxLength?: number;
    /** The site marked the current value as wrong. */
    invalid?: boolean;
    error?: string;
}

/**
 * Runs inside the page. It must stay self-contained: it cannot use anything
 * declared outside its own body.
 */
function scanDocument(): FormField[] {
    const MARK = "data-jobpilot-field";
    const counter = window as unknown as { __jobpilotField?: number };
    const clean = (value: string | null | undefined) => (value ?? "").replace(/\s+/g, " ").trim();

    // Many component libraries keep their fields inside open shadow roots.
    const collect = (root: Document | ShadowRoot | Element, selector: string): Element[] => {
        const found = Array.from(root.querySelectorAll(selector));
        for (const element of Array.from(root.querySelectorAll("*"))) {
            if (element.shadowRoot) found.push(...collect(element.shadowRoot, selector));
        }
        return found;
    };
    const isVisible = (element: Element | null): boolean => {
        if (!element) return false;
        const box = element.getBoundingClientRect();
        const style = getComputedStyle(element);
        return box.width > 1 && box.height > 1 && style.visibility !== "hidden" && style.display !== "none"
            && Number(style.opacity) > 0.01 && box.right > 0 && box.bottom + window.scrollY > 0;
    };
    const mark = (element: Element): string => {
        let id = element.getAttribute(MARK);
        if (!id) {
            counter.__jobpilotField = (counter.__jobpilotField ?? 0) + 1;
            id = String(counter.__jobpilotField);
            element.setAttribute(MARK, id);
        }
        return `[${MARK}="${id}"]`;
    };
    const rootOf = (element: Element) => element.getRootNode() as Document | ShadowRoot;
    const byIds = (element: Element, attribute: string): string =>
        clean((element.getAttribute(attribute) ?? "").split(/\s+/).filter(Boolean)
            .map((id) => rootOf(element).querySelector(`#${CSS.escape(id)}`)?.textContent ?? "").join(" "));
    const textWithoutControls = (element: Element): string => {
        const copy = element.cloneNode(true) as Element;
        // Messages that are not shown, such as "No results", are not part of the label.
        if (isVisible(element)) {
            const copies = Array.from(copy.querySelectorAll("*"));
            Array.from(element.querySelectorAll("*")).forEach((node, index) => {
                if (getComputedStyle(node).display === "none") copies[index]!.remove();
            });
        }
        copy.querySelectorAll("input, select, textarea, button, script, style, [role=listbox], [role=option], svg").forEach((node) => node.remove());
        return clean(copy.textContent);
    };
    const ownLabels = (element: Element): Element[] => {
        const labels = Array.from((element as HTMLInputElement).labels ?? []);
        const wrapping = element.closest("label");
        return wrapping && !labels.includes(wrapping) ? [...labels, wrapping] : labels;
    };

    /** The nearest text that introduces a control, found by walking up the page. */
    const nearbyLabel = (element: Element, controls: string): string => {
        let node: Element | null = element;
        for (let depth = 0; node && depth < 6; depth++) {
            const parent: Element | null = node.parentElement;
            if (!parent || parent.matches("form, body, main")) break;
            const labelElement = Array.from(parent.querySelectorAll("label, legend, [class*=label i], [class*=question i], h3, h4, h5"))
                .find((candidate) => !candidate.contains(element) && !element.contains(candidate) && textWithoutControls(candidate)
                    && (candidate.compareDocumentPosition(element) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0);
            if (labelElement) return textWithoutControls(labelElement);
            const before = clean(node.previousElementSibling?.textContent);
            if (before && before.length < 300 && !node.previousElementSibling?.querySelector(controls)) return before;
            node = parent;
        }
        return "";
    };
    const CONTROLS = "input, select, textarea, [role=combobox], [role=radio], [role=checkbox]";
    const labelFor = (element: Element): string => {
        const direct = ownLabels(element).map(textWithoutControls).find(Boolean);
        return direct
            || byIds(element, "aria-labelledby")
            || clean(element.getAttribute("aria-label"))
            || nearbyLabel(element, CONTROLS)
            || clean(element.getAttribute("placeholder"))
            || clean(element.getAttribute("title"))
            || clean(element.getAttribute("name")).replace(/[_\-[\].]+/g, " ").trim();
    };
    const groupLabel = (members: Element[], container: Element | null): string => {
        const fieldset = members[0]!.closest("fieldset");
        const legend = fieldset && members.every((member) => fieldset.contains(member)) ? clean(fieldset.querySelector("legend")?.textContent) : "";
        const group = members[0]!.closest("[role=radiogroup], [role=group]") ?? container;
        if (legend) return legend;
        if (group) {
            const named = byIds(group, "aria-labelledby") || clean(group.getAttribute("aria-label"));
            if (named) return named;
        }
        let common: Element | null = members[0]!.parentElement;
        while (common && !members.every((member) => common!.contains(member))) common = common.parentElement;
        for (let node = common, depth = 0; node && depth < 5; node = node.parentElement, depth++) {
            const memberLabels = new Set(members.flatMap(ownLabels));
            const heading = Array.from(node.querySelectorAll("label, legend, [class*=label i], [class*=question i], h3, h4, h5, p"))
                .find((candidate) => !memberLabels.has(candidate) && !members.some((member) => candidate.contains(member) || ownLabels(member).some((own) => own.contains(candidate)))
                    && textWithoutControls(candidate)
                    && (candidate.compareDocumentPosition(members[0]!) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0);
            if (heading) return textWithoutControls(heading);
            const before = clean(node.previousElementSibling?.textContent);
            if (before && before.length < 300 && !node.previousElementSibling?.querySelector(CONTROLS)) return before;
            if (node.matches("form, body, main")) break;
        }
        return clean(members[0]!.getAttribute("name")).replace(/[_\-[\].]+/g, " ").trim();
    };
    const errorFor = (element: Element): string => {
        const described = byIds(element, "aria-errormessage");
        if (described) return described;
        const container = element.closest("[class*=field i], [class*=question i], [class*=form-group i], fieldset") ?? element.parentElement;
        const message = Array.from(container?.querySelectorAll("[class*=error i], [role=alert]") ?? []).find((node) => isVisible(node) && clean(node.textContent));
        return clean(message?.textContent).slice(0, 200);
    };
    const isRequired = (element: Element, label: string): boolean =>
        (element as HTMLInputElement).required === true
        || element.getAttribute("aria-required") === "true"
        || element.closest("[aria-required=true]") !== null
        || /\*\s*$|^\s*\*|[*✱]|\(required\)/i.test(label)
        || ownLabels(element).some((node) => /\brequired\b/i.test(node.className?.toString() ?? ""));
    const tidy = (label: string) => clean(label.replace(/[*✱]|\((required|optional)\)/gi, " ")).slice(0, 500);

    const ignored = (element: Element): boolean =>
        element.closest("[role=search], nav, [id*=cookie i], [class*=cookie-], [id*=onetrust i], .grecaptcha-badge, .g-recaptcha, .h-captcha, .cf-turnstile") !== null
        || element.closest("[aria-hidden=true]") !== null && (element as HTMLInputElement).type !== "file"
        || (element as HTMLInputElement).disabled === true;
    /** Styled radios, checkboxes and file inputs are often hidden behind a visible label. */
    const isReachable = (element: Element): boolean =>
        isVisible(element) || ownLabels(element).some(isVisible) || isVisible(element.parentElement);

    const fields: Array<{ element: Element; field: FormField }> = [];
    const add = (element: Element, field: Omit<FormField, "selector" | "name" | "required" | "label"> & { rawLabel: string; selector?: string; required?: boolean }) => {
        const { rawLabel, ...rest } = field;
        const error = errorFor(element);
        fields.push({
            element,
            field: {
                ...rest,
                selector: field.selector ?? mark(element),
                name: element.getAttribute("name") || element.id || "",
                label: tidy(rawLabel),
                required: field.required ?? isRequired(element, rawLabel),
                invalid: element.getAttribute("aria-invalid") === "true" || error !== "",
                error: error || undefined,
            },
        });
    };

    const handled = new Set<Element>();
    const inputs = collect(document, "input, textarea, select, [contenteditable=true], [contenteditable=''], [role=combobox], [role=radio], [role=checkbox], [role=switch], button[aria-haspopup=listbox]");

    for (const element of inputs) {
        if (handled.has(element) || ignored(element)) continue;
        handled.add(element);
        const input = element as HTMLInputElement;
        const tag = element.tagName.toLowerCase();
        const role = element.getAttribute("role") ?? "";
        const type = (input.type || "").toLowerCase();

        if (tag === "input" && ["hidden", "submit", "button", "reset", "image", "search"].includes(type) && role !== "combobox") continue;

        if (type === "radio" || role === "radio") {
            if (!isReachable(element)) continue;
            const group = role === "radio"
                ? Array.from((element.closest("[role=radiogroup]") ?? element.parentElement!).querySelectorAll("[role=radio]"))
                : inputs.filter((other) => (other as HTMLInputElement).type === "radio" && (other as HTMLInputElement).form === input.form
                    && (input.name ? (other as HTMLInputElement).name === input.name : other.closest("fieldset, [role=radiogroup]") === element.closest("fieldset, [role=radiogroup]")));
            group.forEach((member) => handled.add(member));
            const chosen = group.find((member) => (member as HTMLInputElement).checked || member.getAttribute("aria-checked") === "true");
            const optionLabel = (member: Element) => clean(ownLabels(member).map(textWithoutControls).find(Boolean)
                || byIds(member, "aria-labelledby") || member.getAttribute("aria-label") || member.textContent
                || member.nextElementSibling?.textContent || (member as HTMLInputElement).value);
            const rawLabel = groupLabel(group, element.closest("[role=radiogroup]"));
            add(element, {
                type: "radio",
                rawLabel,
                required: group.some((member) => isRequired(member, "")) || /[*✱]|\(required\)/i.test(rawLabel),
                options: group.map((member) => ({ label: optionLabel(member), value: (member as HTMLInputElement).value ?? "", selector: mark(member) })),
                value: chosen ? optionLabel(chosen) : "",
            });
            continue;
        }

        if (type === "checkbox" || role === "checkbox" || role === "switch") {
            if (!isReachable(element)) continue;
            const isChecked = (member: Element) => (member as HTMLInputElement).checked || member.getAttribute("aria-checked") === "true";
            const own = (member: Element) => clean(ownLabels(member).map(textWithoutControls).find(Boolean) || byIds(member, "aria-labelledby")
                || member.getAttribute("aria-label") || member.nextElementSibling?.textContent || (member as HTMLInputElement).value);
            const scope = element.closest("fieldset, [role=group]");
            const group = inputs.filter((other) => (other as HTMLInputElement).type === "checkbox" && !handled.has(other) || other === element)
                .filter((other) => other === element || (input.name !== "" && (other as HTMLInputElement).name === input.name) || (scope !== null && other.closest("fieldset, [role=group]") === scope));
            if (group.length > 1) {
                group.forEach((member) => handled.add(member));
                const rawLabel = groupLabel(group, scope);
                add(element, {
                    type: "checkbox-group",
                    rawLabel,
                    required: /[*✱]|\(required\)/i.test(rawLabel) || scope?.getAttribute("aria-required") === "true",
                    options: group.map((member) => ({ label: own(member), value: (member as HTMLInputElement).value ?? "", selector: mark(member) })),
                    value: group.filter(isChecked).map(own).join(", "),
                });
            } else {
                add(element, { type: "checkbox", rawLabel: own(element) || labelFor(element), value: isChecked(element) ? "yes" : "" });
            }
            continue;
        }

        if (type === "file") {
            const area = element.closest("[class*=field i], [class*=upload i], fieldset") ?? element.parentElement;
            const rawLabel = ownLabels(element).map(textWithoutControls).find((text) => text && !/^(attach|browse|choose|upload|select)\b.{0,12}$/i.test(text))
                || byIds(element, "aria-labelledby") || element.getAttribute("aria-label") || nearbyLabel(element, CONTROLS) || clean(area?.textContent).slice(0, 80);
            add(element, { type: "file", rawLabel: `${rawLabel}`, accept: input.accept || undefined, value: input.files?.[0]?.name ?? "" });
            continue;
        }

        if (tag === "select") {
            const select = element as HTMLSelectElement;
            if (!isReachable(element)) continue;
            const options = Array.from(select.options).filter((option) => !option.disabled && clean(option.text) && !(option.value === "" || /^(select|choose|please|--|-)/i.test(clean(option.text))));
            const selected = Array.from(select.selectedOptions).filter((option) => options.includes(option));
            // A preselected first option is the browser's default, not an answer.
            const answered = selected.length > 0 && (select.selectedIndex > 0 || options.length < select.options.length);
            add(element, {
                type: select.multiple ? "select-multiple" : "select",
                rawLabel: labelFor(element),
                options: options.map((option) => ({ label: clean(option.text), value: option.value })),
                value: answered ? selected.map((option) => clean(option.text)).join(", ") : "",
            });
            continue;
        }

        if (!isVisible(element)) continue;

        if (tag === "button") {
            const shown = clean(element.textContent);
            add(element, { type: "listbox", rawLabel: labelFor(element), value: /^(select|choose|please)\b|^$/i.test(shown) ? "" : shown });
            continue;
        }

        const isCombobox = role === "combobox" || element.getAttribute("aria-autocomplete") === "list" || element.getAttribute("aria-haspopup") === "listbox";
        if (isCombobox) {
            // React Select and similar show the chosen value next to an empty input.
            const holder = element.closest("[class*=control i], [class*=select i]");
            const shown = clean(holder?.querySelector("[class*=single-value i], [class*=singleValue i]")?.textContent);
            const inner = element.matches("input, textarea") ? element : element.querySelector("input");
            if (inner && inner !== element) handled.add(inner);
            add(element, { type: "combobox", rawLabel: labelFor(inner ?? element) || labelFor(element), value: clean((inner as HTMLInputElement | null)?.value) || shown, placeholder: input.placeholder || undefined });
            continue;
        }

        if (element.hasAttribute("contenteditable")) {
            add(element, { type: "contenteditable", rawLabel: labelFor(element), value: clean(element.textContent) });
            continue;
        }

        add(element, {
            type: tag === "textarea" ? "textarea" : type || "text",
            rawLabel: labelFor(element),
            value: input.value ?? "",
            placeholder: input.placeholder || undefined,
            maxLength: input.maxLength > 0 ? input.maxLength : undefined,
        });
    }

    // Yes/No questions built from plain buttons, as Ashby does.
    const buttons = collect(document, "button, [role=button]").filter((button) => isVisible(button) && !ignored(button) && /^(yes|no)$/i.test(clean(button.textContent)));
    for (const button of buttons) {
        if (handled.has(button)) continue;
        const group = buttons.filter((other) => other.parentElement === button.parentElement);
        group.forEach((member) => handled.add(member));
        if (group.length !== 2) continue;
        const pressed = group.find((member) => member.getAttribute("aria-pressed") === "true" || /\b(active|selected)\b|_active/i.test(member.className?.toString() ?? ""));
        const rawLabel = groupLabel(group, null);
        // The hidden checkbox that stores the answer is the same question.
        const twin = fields.findIndex(({ element, field }) => field.type === "checkbox" && button.parentElement!.contains(element));
        if (twin >= 0) fields.splice(twin, 1);
        add(button, {
            type: "buttons",
            rawLabel,
            required: /[*✱]|\(required\)/i.test(rawLabel) || group[0]!.closest("[class*=field i], fieldset")?.querySelector("[class*=required i]") != null,
            options: group.map((member) => ({ label: clean(member.textContent), value: clean(member.textContent), selector: mark(member) })),
            value: pressed ? clean(pressed.textContent) : "",
        });
    }

    fields.sort((a, b) => (a.element.compareDocumentPosition(b.element) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));

    // Repeated sections use the same label twice; number them so answers cannot be mixed up.
    const seen = new Map<string, number>();
    return fields.map(({ field }) => {
        const count = (seen.get(field.label) ?? 0) + 1;
        seen.set(field.label, count);
        return count > 1 ? { ...field, label: `${field.label} (${count})` } : field;
    });
}

export async function scanFields(page: FormPage): Promise<FormField[]> {
    // Development builds wrap named functions in a helper that pages do not have.
    await page.evaluate("globalThis.__name = globalThis.__name || ((target) => target)");
    return page.evaluate(scanDocument);
}

const NOT_A_FORM_FRAME = /recaptcha|hcaptcha|turnstile|challenges\.cloudflare|arkoselabs|doubleclick|googletagmanager|intercom|drift\.com/i;

/** The page or embedded frame that contains the application form. */
export async function findFormRoot(page: Page): Promise<{ root: FormPage; fields: FormField[] }> {
    let best: { root: FormPage; fields: FormField[] } = { root: page, fields: await scanFields(page) };
    for (const frame of page.frames()) {
        if (frame === page.mainFrame() || NOT_A_FORM_FRAME.test(frame.url())) continue;
        // A form in a tab that is not open yet cannot be filled in.
        const visible = await frame.frameElement().then((element) => element.isVisible()).catch(() => false);
        if (!visible) continue;
        const fields = await scanFields(frame).catch((): FormField[] => []);
        if (fields.length > best.fields.length) best = { root: frame, fields };
    }
    return best;
}
