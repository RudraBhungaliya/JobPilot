import type { InputHTMLAttributes, ReactNode } from "react";

export const PASSWORD_HINT = "At least 8 characters, with an uppercase and a lowercase letter, a number and a symbol.";
export const PRIMARY_BUTTON = "w-full rounded-full bg-[#0071E3] px-5 py-2.5 text-sm font-semibold text-white transition hover:bg-[#0077ED] disabled:opacity-50";
export const LINK_BUTTON = "text-[#0066CC] hover:underline";

export function AuthCard({ title, children }: { title: string; children: ReactNode }) {
  return (
    <main className="m-auto w-full max-w-sm px-5 py-12">
      <p className="mb-6 text-center text-lg font-bold tracking-tight">JobPilot</p>
      <section className="space-y-5 rounded-2xl border border-[#E5E7EB] bg-white p-7">
        <h1 className="text-xl font-semibold">{title}</h1>
        {children}
      </section>
    </main>
  );
}

export function Field({ label, hint, id, ...input }: { label: string; hint?: string; id: string } & InputHTMLAttributes<HTMLInputElement>) {
  return (
    <div className="space-y-1.5">
      <label htmlFor={id} className="block text-sm font-medium">{label}</label>
      <input id={id} aria-describedby={hint ? `${id}-hint` : undefined} className="w-full rounded-lg border border-[#D2D2D7] bg-white px-3 py-2.5 text-sm focus:border-[#0071E3] focus:outline-none focus:ring-2 focus:ring-[#0071E3]/20" {...input} />
      {hint && <p id={`${id}-hint`} className="text-xs text-[#6E6E73]">{hint}</p>}
    </div>
  );
}

export function Message({ ok, children }: { ok: boolean; children: ReactNode }) {
  return (
    <p role={ok ? "status" : "alert"} className={`rounded-lg border px-3 py-2.5 text-sm ${ok ? "border-[#248A3D]/25 bg-[#248A3D]/5 text-[#1D6F31]" : "border-[#D93025]/25 bg-[#D93025]/5 text-[#B3261E]"}`}>{children}</p>
  );
}
