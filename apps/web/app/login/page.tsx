"use client";

import { useEffect, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { AuthCard, Field, LINK_BUTTON, Message, PASSWORD_HINT, PRIMARY_BUTTON } from "@/components/auth-ui";
import { authRequest, readSession } from "@/lib/session";

type Mode = "login" | "register" | "forgot-password";

const TEXT: Record<Mode, { title: string; button: string }> = {
  login: { title: "Sign in", button: "Sign in" },
  register: { title: "Create your account", button: "Create account" },
  "forgot-password": { title: "Reset your password", button: "Send link" },
};

export default function LoginPage() {
  const router = useRouter();
  const [mode, setMode] = useState<Mode>("login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; message: string; code?: string } | null>(null);

  useEffect(() => {
    void readSession().then((session) => {
      if (session) router.replace("/");
    });
  }, [router]);

  const change = (next: Mode) => {
    setMode(next);
    setResult(null);
    setPassword("");
  };

  const send = async (path: string, body: object) => {
    setBusy(true);
    const answer = await authRequest(path, body);
    setResult(answer);
    setBusy(false);
    return answer;
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const { ok } = await send(mode, mode === "forgot-password" ? { email } : { email, password });
    if (ok && mode === "login") router.replace("/");
  };

  const { title, button } = TEXT[mode];
  return (
    <AuthCard title={title}>
      {result?.message && <Message ok={result.ok}>{result.message}</Message>}
      {result?.code === "EMAIL_NOT_VERIFIED" && (
        <button type="button" disabled={busy} onClick={() => void send("resend-verification", { email })} className={`text-sm ${LINK_BUTTON}`}>Send the link again</button>
      )}
      <form onSubmit={(event) => void submit(event)} className="space-y-4">
        <Field id="email" label="Email" type="email" autoComplete="email" required value={email} onChange={(event) => setEmail(event.target.value)} />
        {mode !== "forgot-password" && (
          <Field
            id="password" label="Password" type="password" required value={password} onChange={(event) => setPassword(event.target.value)}
            autoComplete={mode === "login" ? "current-password" : "new-password"} hint={mode === "register" ? PASSWORD_HINT : undefined}
          />
        )}
        <button type="submit" disabled={busy} className={PRIMARY_BUTTON}>{busy ? "Please wait" : button}</button>
      </form>
      <p className="flex justify-between text-sm">
        {mode === "login" ? (
          <>
            <button type="button" onClick={() => change("register")} className={LINK_BUTTON}>Create an account</button>
            <button type="button" onClick={() => change("forgot-password")} className={LINK_BUTTON}>Forgot password?</button>
          </>
        ) : (
          <button type="button" onClick={() => change("login")} className={LINK_BUTTON}>Back to sign in</button>
        )}
      </p>
    </AuthCard>
  );
}
