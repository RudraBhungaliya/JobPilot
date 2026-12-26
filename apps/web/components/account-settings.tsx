"use client";

import { useEffect, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { UserRound } from "lucide-react";
import { Field, Message, PASSWORD_HINT } from "@/components/auth-ui";
import { authRequest, readSession, type Session } from "@/lib/session";

const BUTTON = "rounded-full border border-[#D2D2D7] bg-white px-4 py-2 font-medium text-[#1D1D1F] transition hover:bg-[#F5F5F7] disabled:opacity-50";

/** Who is signed in, and what they can do with their account and data. */
export function AccountSettings() {
  const router = useRouter();
  const [session, setSession] = useState<Session | null>(null);
  const [open, setOpen] = useState<"password" | "delete" | null>(null);
  const [current, setCurrent] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null);

  useEffect(() => {
    void readSession().then((found) => setSession(found ?? null));
  }, []);

  const show = (next: "password" | "delete") => {
    setOpen(open === next ? null : next);
    setCurrent("");
    setPassword("");
    setResult(null);
  };

  const signOut = async () => {
    const answer = await authRequest("logout");
    if (answer.ok) router.replace("/login");
    else setResult(answer);
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    const answer = open === "delete"
      ? await authRequest("delete-account", { password: current })
      : await authRequest("change-password", { currentPassword: current, password });
    setBusy(false);
    if (answer.ok && open === "delete") return router.replace("/login");
    if (answer.ok) show("password");
    setResult(answer.ok ? { ok: true, message: "Your password is changed. Other devices are signed out." } : answer);
  };

  if (!session) return null;
  return (
    <section className="space-y-4 border-t border-[#E5E7EB] pt-6 text-xs">
      <h3 className="flex items-center gap-2 text-sm font-semibold text-[#1D1D1F]">
        <UserRound className="h-4 w-4 text-[#0071E3]" aria-hidden /> Account and data
      </h3>
      <p className="text-[#6E6E73]">
        {session.localMode ? "You are using the local development account, which has no sign-in." : <>Signed in as <strong className="text-[#1D1D1F]">{session.user.email}</strong>.</>}
      </p>
      <div className="flex flex-wrap gap-3">
        <a href="/api/v1/auth/export" download className={BUTTON}>Download my data</a>
        {!session.localMode && (
          <>
            <button type="button" onClick={() => show("password")} aria-expanded={open === "password"} className={BUTTON}>Change password</button>
            <button type="button" onClick={() => void signOut()} className={BUTTON}>Sign out</button>
            <button type="button" onClick={() => show("delete")} aria-expanded={open === "delete"} className={`${BUTTON} !text-[#B3261E]`}>Delete account</button>
          </>
        )}
      </div>
      {result && <Message ok={result.ok}>{result.message}</Message>}
      {open && (
        <form onSubmit={(event) => void submit(event)} className="max-w-sm space-y-4">
          {open === "delete" && <p className="text-[#1D1D1F]">This removes your profile, resumes, jobs and applications for good. Applications that were already sent stay with the employers.</p>}
          <Field id="current-password" label="Current password" type="password" autoComplete="current-password" required value={current} onChange={(event) => setCurrent(event.target.value)} />
          {open === "password" && <Field id="new-password" label="New password" type="password" autoComplete="new-password" required hint={PASSWORD_HINT} value={password} onChange={(event) => setPassword(event.target.value)} />}
          <button type="submit" disabled={busy} className={BUTTON}>{open === "delete" ? "Delete my account for good" : "Save new password"}</button>
        </form>
      )}
    </section>
  );
}
