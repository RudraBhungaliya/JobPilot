"use client";

import { useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AuthCard, Field, LINK_BUTTON, Message, PASSWORD_HINT, PRIMARY_BUTTON } from "@/components/auth-ui";
import { authRequest } from "@/lib/session";

export default function ResetPasswordPage() {
  const router = useRouter();
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    const token = new URLSearchParams(window.location.hash.slice(1)).get("token") ?? "";
    const { ok, message } = await authRequest("reset-password", { token, password });
    if (ok) return router.replace("/");
    setError(message);
    setBusy(false);
  };

  return (
    <AuthCard title="Choose a new password">
      {error && <Message ok={false}>{error}</Message>}
      <form onSubmit={(event) => void submit(event)} className="space-y-4">
        <Field id="password" label="New password" type="password" autoComplete="new-password" required hint={PASSWORD_HINT} value={password} onChange={(event) => setPassword(event.target.value)} />
        <button type="submit" disabled={busy} className={PRIMARY_BUTTON}>{busy ? "Please wait" : "Save and sign in"}</button>
      </form>
      <Link href="/login" className={`block text-sm ${LINK_BUTTON}`}>Back to sign in</Link>
    </AuthCard>
  );
}
