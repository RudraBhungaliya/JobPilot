"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AuthCard, LINK_BUTTON, Message, PRIMARY_BUTTON } from "@/components/auth-ui";
import { authRequest } from "@/lib/session";

/** Asks for a click, because mail scanners open every link before the reader does. */
export default function VerifyEmailPage() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const confirm = async () => {
    setBusy(true);
    const token = new URLSearchParams(window.location.hash.slice(1)).get("token") ?? "";
    const { ok, message } = await authRequest("verify-email", { token });
    if (ok) return router.replace("/");
    setError(message);
    setBusy(false);
  };

  return (
    <AuthCard title="Confirm your email address">
      {error && <Message ok={false}>{error}</Message>}
      <button type="button" disabled={busy} onClick={() => void confirm()} className={PRIMARY_BUTTON}>{busy ? "Please wait" : "Confirm and continue"}</button>
      <Link href="/login" className={`block text-sm ${LINK_BUTTON}`}>Back to sign in</Link>
    </AuthCard>
  );
}
