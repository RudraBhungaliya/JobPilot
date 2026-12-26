"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent, type KeyboardEvent, type MouseEvent } from "react";
import { ArrowLeft, Lock, X } from "lucide-react";

type Focused = { kind: "text" | "password" } | { kind: "select"; value: string; options: Array<{ value: string; label: string }> } | null;
type Input = { type: string; [key: string]: unknown };

const FRAME_PAUSE_MS = 300;
const KEYS = new Set(["Enter", "Tab", "Backspace", "Delete", "Escape", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End"]);
const BUTTON = "inline-flex items-center gap-1.5 rounded-full border border-[#D2D2D7] bg-white px-3 py-1.5 text-xs font-medium hover:bg-[#F5F5F7]";

/** The employer's page, running on the server. Clicks and keys go to it in the order they were made. */
export function RemoteBrowser({ applicationId, site, onClosed }: { applicationId: string; site: string; onClosed: () => void }) {
  const base = `/api/v1/applications/${encodeURIComponent(applicationId)}/live-browser`;
  const screen = useRef<HTMLDivElement>(null);
  const waiting = useRef<Input[]>([]);
  const sending = useRef(false);
  const [picture, setPicture] = useState<string | null>(null);
  const [focused, setFocused] = useState<Focused>(null);
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    let shown: string | null = null;
    let timer: ReturnType<typeof setTimeout>;
    const next = async () => {
      const response = await fetch(`${base}/frame`, { cache: "no-store" }).catch(() => null);
      if (!active) return;
      if (response?.status === 404 || response?.status === 401) return onClosed();
      if (response?.status === 200) {
        const url = URL.createObjectURL(await response.blob());
        if (!active) return URL.revokeObjectURL(url);
        setPicture(url);
        if (shown) URL.revokeObjectURL(shown);
        shown = url;
      }
      timer = setTimeout(() => void next(), FRAME_PAUSE_MS);
    };
    void next();
    return () => {
      active = false;
      clearTimeout(timer);
      if (shown) URL.revokeObjectURL(shown);
    };
  }, [base, onClosed]);

  const send = useCallback(async (input: Input) => {
    const last = waiting.current.at(-1);
    // Fast typing becomes one request.
    if (input.type === "text" && last?.type === "text") last.text = `${last.text}${input.text}`;
    else waiting.current.push(input);
    if (sending.current) return;
    sending.current = true;
    while (waiting.current.length > 0) {
      const response = await fetch(`${base}/input`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(waiting.current.shift()) }).catch(() => null);
      const body = await response?.json().catch(() => null);
      setError(response?.ok ? null : body?.message ?? "The page did not react. Please try again.");
      if (response?.ok) setFocused(body.focused);
    }
    sending.current = false;
  }, [base]);

  const place = (event: { clientX: number; clientY: number }) => {
    const box = screen.current!.getBoundingClientRect();
    const share = (value: number) => Math.min(Math.max(value, 0), 1);
    return { x: share((event.clientX - box.left) / box.width), y: share((event.clientY - box.top) / box.height) };
  };

  // React listens to the wheel passively, which would scroll this page as well.
  useEffect(() => {
    const element = screen.current;
    if (!element) return;
    const scroll = (event: WheelEvent) => {
      event.preventDefault();
      const by = Math.min(Math.max(event.deltaY / element.clientHeight, -3), 3);
      const last = waiting.current.at(-1);
      if (last?.type === "scroll") last.by = Math.min(Math.max(Number(last.by) + by, -3), 3);
      else void send({ type: "scroll", ...place(event), by });
    };
    element.addEventListener("wheel", scroll, { passive: false });
    return () => element.removeEventListener("wheel", scroll);
  }, [send]);

  const click = (event: MouseEvent) => {
    screen.current?.focus();
    void send({ type: "click", ...place(event) });
  };

  const press = (event: KeyboardEvent) => {
    if (event.key.toLowerCase() === "a" && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      return void send({ type: "key", key: "ControlOrMeta+a" });
    }
    // Leaves shortcuts to the browser, such as the one for pasting.
    if ((event.ctrlKey || event.metaKey) && !event.getModifierState("AltGraph")) return;
    if (event.key.length === 1) {
      event.preventDefault();
      void send({ type: "text", text: event.key });
    } else if (KEYS.has(event.key)) {
      event.preventDefault();
      void send({ type: "key", key: event.key === "Tab" && event.shiftKey ? "Shift+Tab" : event.key });
    }
  };

  const enter = (event: FormEvent) => {
    event.preventDefault();
    if (text) void send({ type: "text", text });
    setText("");
  };

  const close = async () => {
    await fetch(base, { method: "DELETE" }).catch(() => null);
    onClosed();
  };

  return (
    <section aria-label={`Page of ${site}`} className="overflow-hidden rounded-2xl border border-[#D2D2D7] bg-white">
      <div className="flex flex-wrap items-center gap-3 border-b border-[#E5E7EB] px-4 py-2.5">
        <button type="button" onClick={() => void send({ type: "back" })} className={BUTTON}><ArrowLeft className="h-3.5 w-3.5" aria-hidden /> Back</button>
        <p className="min-w-0 flex-1 truncate text-sm font-semibold">{site}</p>
        <button type="button" onClick={() => void close()} className={BUTTON}><X className="h-3.5 w-3.5" aria-hidden /> Close</button>
      </div>
      <div
        ref={screen}
        role="application"
        aria-label="Employer's page. Click a field, then type."
        tabIndex={0}
        onClick={click}
        onKeyDown={press}
        onPaste={(event) => {
          event.preventDefault();
          const pasted = event.clipboardData.getData("text").slice(0, 2_000);
          if (pasted) void send({ type: "text", text: pasted });
        }}
        className="relative aspect-[1024/720] w-full cursor-pointer bg-[#F5F5F7] outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#0071E3]"
      >
        {picture
          // eslint-disable-next-line @next/next/no-img-element -- a picture from memory that changes several times a second
          ? <img src={picture} alt="" draggable={false} className="h-full w-full select-none" />
          : <p role="status" className="grid h-full place-items-center text-sm text-[#6E6E73]">Opening the page</p>}
      </div>
      <div className="space-y-3 border-t border-[#E5E7EB] px-4 py-3">
        {error && <p role="alert" className="text-sm text-[#B3261E]">{error}</p>}
        {focused?.kind === "select" && (
          <label className="flex flex-wrap items-center gap-3 text-sm">
            Choose an option
            <select value={focused.value} onChange={(event) => void send({ type: "select", value: event.target.value })} className="rounded-lg border border-[#D2D2D7] bg-white px-3 py-2">
              {focused.options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
            </select>
          </label>
        )}
        {(focused?.kind === "text" || focused?.kind === "password") && (
          <form onSubmit={enter} className="flex gap-2 sm:hidden">
            <input
              aria-label="Text for the selected field" type={focused.kind} autoComplete="off" autoCapitalize="none" value={text} onChange={(event) => setText(event.target.value)}
              className="min-w-0 flex-1 rounded-lg border border-[#D2D2D7] px-3 py-2 text-base"
            />
            <button type="submit" className={BUTTON}>Enter text</button>
          </form>
        )}
        <p className="flex items-start gap-2 text-xs text-[#6E6E73]">
          <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
          Click a field and type as usual. JobPilot passes on what you type and does not store your password. It keeps the employer&apos;s sign-in, encrypted, for 14 days.
        </p>
      </div>
    </section>
  );
}
