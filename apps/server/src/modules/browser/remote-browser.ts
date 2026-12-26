import type { BrowserContext, Frame, Page } from "playwright";
import { z } from "zod";
import { isPublicUrl } from "../../core/net/public-url.js";

/**
 * Shows a page that runs on the server to the candidate, and passes on what
 * they do. Their input includes passwords, so it is never stored or logged.
 */
export const REMOTE_VIEWPORT = { width: 1024, height: 720 };
const ACTION_TIMEOUT = 5_000;

const position = z.number().min(0).max(1);
export const remoteInputSchema = z.discriminatedUnion("type", [
    // Positions are shares of the width and height, so they fit any screen.
    z.object({ type: z.literal("click"), x: position, y: position }),
    z.object({ type: z.literal("scroll"), x: position, y: position, by: z.number().min(-3).max(3) }),
    z.object({ type: z.literal("text"), text: z.string().min(1).max(2_000) }),
    z.object({ type: z.literal("key"), key: z.enum(["Enter", "Tab", "Shift+Tab", "Backspace", "Delete", "Escape", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End", "ControlOrMeta+a"]) }),
    z.object({ type: z.literal("select"), value: z.string().max(500) }),
    z.object({ type: z.literal("back") }),
]);
export type RemoteInput = z.infer<typeof remoteInputSchema>;

/** The field that has the focus. The list of a dropdown is not part of the picture, so its choices are sent along. */
export type FocusedField = { kind: "text" | "password" } | { kind: "select"; value: string; options: Array<{ value: string; label: string }> } | null;

export function capture(page: Page): Promise<Buffer> {
    return page.screenshot({ type: "jpeg", quality: 65, scale: "css", caret: "initial", timeout: ACTION_TIMEOUT });
}

/** The innermost frame that has the focus. Sign-in forms are often inside a frame of another site. */
async function focusedFrame(page: Page): Promise<Frame> {
    let frame = page.mainFrame();
    for (;;) {
        const handle = await frame.evaluateHandle(() => {
            let active = document.activeElement;
            while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
            return active;
        });
        const inner = await handle.asElement()?.contentFrame();
        await handle.dispose();
        if (!inner) return frame;
        frame = inner;
    }
}

async function focusedField(page: Page): Promise<FocusedField> {
    return (await focusedFrame(page)).evaluate(() => {
        let active = document.activeElement;
        while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
        if (active instanceof HTMLSelectElement) {
            return { kind: "select" as const, value: active.value, options: [...active.options].filter((option) => !option.disabled).map((option) => ({ value: option.value, label: option.label })) };
        }
        if (active instanceof HTMLInputElement) {
            if (["button", "submit", "reset", "checkbox", "radio", "image", "file"].includes(active.type)) return null;
            return { kind: active.type === "password" ? "password" as const : "text" as const };
        }
        return active instanceof HTMLTextAreaElement || (active as HTMLElement | null)?.isContentEditable ? { kind: "text" as const } : null;
    });
}

export async function perform(page: Page, input: RemoteInput): Promise<FocusedField> {
    const { width, height } = page.viewportSize() ?? REMOTE_VIEWPORT;
    switch (input.type) {
        case "click":
            await page.mouse.click(input.x * width, input.y * height);
            break;
        case "scroll":
            await page.mouse.move(input.x * width, input.y * height);
            await page.mouse.wheel(0, input.by * height);
            break;
        case "text":
            await page.keyboard.type(input.text);
            break;
        case "key":
            await page.keyboard.press(input.key);
            break;
        case "select": {
            const frame = await focusedFrame(page);
            await frame.locator("select:focus").selectOption(input.value, { timeout: ACTION_TIMEOUT });
            break;
        }
        case "back":
            await page.goBack({ waitUntil: "domcontentloaded", timeout: ACTION_TIMEOUT }).catch(() => null);
    }
    // The action may have opened another page, which has no focused field yet.
    return focusedField(page).catch(() => null);
}

/** The candidate can go anywhere from the employer's page, but not into the network of the server. */
export async function keepOutOfPrivateNetwork(context: BrowserContext): Promise<void> {
    await context.route("**/*", async (route) => {
        const url = route.request().url();
        if (/^(data|blob|about):/.test(url) || await isPublicUrl(url)) await route.fallback();
        else await route.abort("blockedbyclient");
    });
}
