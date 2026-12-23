"use client";

import { useEffect, useState } from "react";
import { Mail } from "lucide-react";

interface EmailStatus {
  recipient: string | null;
  provider: "smtp" | "resend" | "none";
  canReachAnyRecipient: boolean;
  note?: string;
  recent: Array<{ id: string; subject: string; status: string; lastError: string | null; createdAt: string }>;
}

async function readStatus(): Promise<EmailStatus | null> {
  const response = await fetch("/api/v1/notifications/email-status").catch(() => null);
  return response?.ok ? (await response.json()).data : null;
}

/** Shows where update emails go and whether they can be delivered. */
export function EmailUpdates() {
  const [status, setStatus] = useState<EmailStatus | null>(null);
  const [result, setResult] = useState<string | null>(null);
  const [sending, setSending] = useState(false);

  useEffect(() => {
    let active = true;
    void readStatus().then((loaded) => {
      if (active) setStatus(loaded);
    });
    return () => {
      active = false;
    };
  }, []);

  const sendTest = async () => {
    setSending(true);
    const response = await fetch("/api/v1/notifications/test-email", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" }).catch(() => null);
    const body = await response?.json().catch(() => null);
    setResult(body?.message ?? "The JobPilot server is not reachable.");
    setStatus(await readStatus());
    setSending(false);
  };

  if (!status) return null;
  return (
    <section className="space-y-3 border-t border-[#E5E7EB] pt-6 text-xs">
      <h3 className="flex items-center gap-2 text-sm font-semibold text-[#1D1D1F]">
        <Mail className="h-4 w-4 text-[#0071E3]" aria-hidden /> Email updates
      </h3>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-[#6E6E73]">
          {status.recipient ? <>Updates go to <strong className="text-[#1D1D1F]">{status.recipient}</strong>.</> : "Save an email address in your profile to receive updates."}
        </p>
        <button
          type="button"
          onClick={() => void sendTest()}
          disabled={sending || !status.recipient}
          className="rounded-full border border-[#D2D2D7] bg-white px-4 py-2 font-medium text-[#1D1D1F] transition hover:bg-[#F5F5F7] disabled:opacity-50"
        >
          {sending ? "Sending" : "Send test email"}
        </button>
      </div>
      {!status.canReachAnyRecipient && <p className="rounded-lg border border-[#FF9500]/30 bg-[#FF9500]/10 px-3 py-2 text-[#8A5200]">{status.note}</p>}
      {result && <p role="status" className="text-[#1D1D1F]">{result}</p>}
      {status.recent.length > 0 && (
        <details>
          <summary className="cursor-pointer text-[#0071E3]">Recent emails</summary>
          <ul className="mt-2 space-y-1.5">
            {status.recent.map((email) => (
              <li key={email.id} className="text-[#6E6E73]">
                {new Date(email.createdAt).toLocaleString()}: {email.subject} ({email.status.toLowerCase()}{email.lastError ? `, ${email.lastError}` : ""})
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}
