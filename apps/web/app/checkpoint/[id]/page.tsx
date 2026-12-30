"use client";

import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from "react";
import { useParams, useSearchParams } from "next/navigation";
import Link from "next/link";
import { AlertTriangle, AppWindow, ArrowLeft, CheckCircle2, ExternalLink, KeyRound, RefreshCw } from "lucide-react";
import { RemoteBrowser } from "@/components/remote-browser";
import { toTrackerStatus } from "@/lib/application-status";
import { CheckpointQuestionField, needsAnswer, type CheckpointQuestion } from "@/components/checkpoint-question";

interface Checkpoint {
  kind: string | null;
  reason: string | null;
  url: string | null;
  step: number | null;
  answers: Record<string, string>;
  questions: CheckpointQuestion[];
  liveBrowserAvailable: boolean;
  /** The employer's page is shown here instead of in a window of its own. */
  remoteBrowser: boolean;
  signIn: { domain: string; windowOpen: boolean; signedIn: boolean } | null;
}

interface CheckpointApplication {
  jobTitle: string;
  company?: { name: string };
  jobUrl?: string;
  status: string;
  failureReason?: string | null;
  confirmationCode?: string;
  submissionProof?: { source: "EMPLOYER" | "EMPLOYER_ON_FILE" | "CANDIDATE"; text: string; url: string | null; createdAt: string };
  checkpoint: Checkpoint | null;
}

const SENT = ["SUBMITTED", "APPLIED", "INTERVIEW", "OFFER", "ACCEPTED"];
const WAITING = ["WAITING_FOR_USER", "REVIEW_REQUIRED", "VERIFICATION_PENDING"];
const POLL_MS = 3_000;

const PRIMARY = "inline-flex items-center justify-center gap-2 rounded-full bg-[#0071E3] px-5 py-2.5 text-sm font-semibold text-white transition hover:bg-[#2997FF] disabled:opacity-50";
const SECONDARY = "inline-flex items-center justify-center gap-2 rounded-full border border-[#D2D2D7] bg-white px-5 py-2.5 text-sm font-medium text-[#1D1D1F] transition hover:bg-[#F5F5F7] disabled:opacity-50";

const HEADINGS: Record<string, string> = {
  missing_fields: "The employer needs a few answers",
  challenge: "The employer wants to check that it is you",
  sign_in: "Step 1: sign in to the employer's site",
  unconfirmed: "Did your application arrive?",
  error: "The application stopped",
};

function Notice({ icon, title, children }: { icon: ReactNode; title: string; children: ReactNode }) {
  return (
    <section className="rounded-2xl border border-[#E5E7EB] bg-white p-6" aria-live="polite">
      <div className="flex items-start gap-3">
        <span className="mt-0.5">{icon}</span>
        <div className="space-y-1.5">
          <h2 className="text-lg font-semibold">{title}</h2>
          <div className="text-sm leading-relaxed text-[#6E6E73]">{children}</div>
        </div>
      </div>
    </section>
  );
}

export default function CheckpointPage() {
  const id = String(useParams()?.id ?? "");
  const token = useSearchParams()?.get("token") ?? "";
  const [application, setApplication] = useState<CheckpointApplication | null>(null);
  const [loading, setLoading] = useState(true);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [remoteOpen, setRemoteOpen] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [offerSeparate, setOfferSeparate] = useState(false);
  const [pictureMissing, setPictureMissing] = useState(false);

  const request = useCallback(async (path: string, init: RequestInit = {}) => {
    const response = await fetch(`/api/v1/applications/${encodeURIComponent(id)}${path}`, {
      ...init,
      cache: "no-store",
      headers: { Accept: "application/json", "Content-Type": "application/json", ...(token ? { "X-Checkpoint-Token": token } : {}) },
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw Object.assign(new Error(body.message || "Something went wrong. Please try again."), { canUseSeparateWindow: body.canUseSeparateWindow === true });
    return body;
  }, [id, token]);

  const load = useCallback(async () => {
    try {
      const body = await request(token ? `?token=${encodeURIComponent(token)}` : "");
      setApplication(body.data);
      return true;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The application could not be loaded.");
      return false;
    } finally {
      setLoading(false);
    }
  }, [request, token]);

  const status = application?.status ?? "";
  const proof = application?.submissionProof;
  const stage = application ? toTrackerStatus(status) : null;
  const inProgress = stage === "QUEUED" || stage === "RUNNING";

  useEffect(() => {
    const first = setTimeout(() => void load(), 0);
    return () => clearTimeout(first);
  }, [load]);

  const signIn = application?.checkpoint?.signIn ?? null;
  const awaitingSignIn = WAITING.includes(status) && signIn?.windowOpen === true && !signIn.signedIn;

  useEffect(() => {
    if (!inProgress && !awaitingSignIn) return;
    const timer = setInterval(() => void load(), POLL_MS);
    return () => clearInterval(timer);
  }, [inProgress, awaitingSignIn, load]);

  const continueWith = async (given: Record<string, string>) => {
    setBusy(true);
    setError(null);
    setMessage(null);
    setOfferSeparate(false);
    try {
      await request("/resolve-checkpoint", { method: "POST", body: JSON.stringify({ answers: given }) });
      setAnswers({});
      await load();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Your answers could not be saved.");
      setOfferSeparate((cause as { canUseSeparateWindow?: boolean } | null)?.canUseSeparateWindow === true);
    } finally {
      setBusy(false);
    }
  };

  const openEmployerPage = async (separateWindow = false) => {
    setBusy(true);
    setError(null);
    setMessage(null);
    setOfferSeparate(false);
    try {
      const opened = await request("/live-browser", { method: "POST", body: JSON.stringify({ separateWindow }) });
      if (opened.remote) setRemoteOpen(true);
      else setMessage(opened.message);
      await load();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The employer's page could not be opened.");
      setOfferSeparate((cause as { canUseSeparateWindow?: boolean } | null)?.canUseSeparateWindow === true);
    } finally {
      setBusy(false);
    }
  };

  const checkpoint = application?.checkpoint ?? null;
  const showRemote = checkpoint?.remoteBrowser === true && WAITING.includes(status) && (remoteOpen || signIn?.windowOpen === true);
  const closeRemote = useCallback(() => {
    setRemoteOpen(false);
    void load();
  }, [load]);
  const questions = checkpoint?.questions ?? [];
  const incomplete = questions.some((question) => needsAnswer(question) && !answers[question.selector]?.trim());
  const isApproval = questions.some((question) => question.type === "approval");
  const isUnconfirmed = checkpoint?.kind === "unconfirmed";
  const saved = Object.entries(checkpoint?.answers ?? {});

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const given = Object.fromEntries(Object.entries(answers).filter(([, value]) => value.trim()));
    for (const question of questions) {
      if (question.type === "approval") given[question.selector] = "true";
      else if (!needsAnswer(question) && !given[question.selector] && question.type !== "file") given[question.selector] = "done";
    }
    void continueWith(given);
  };

  return (
    <div className="min-h-screen bg-[#F5F5F7] font-sans text-[#1D1D1F]">
      <main className={`mx-auto space-y-5 px-5 py-8 ${showRemote ? "max-w-5xl" : "max-w-2xl"}`}>
        <Link href="/?tab=pipeline" className="inline-flex items-center gap-1.5 text-sm text-[#0071E3] hover:underline">
          <ArrowLeft className="h-4 w-4" aria-hidden /> Applications
        </Link>

        {application && (
          <header>
            <h1 className="text-2xl font-bold tracking-tight">{application.jobTitle}</h1>
            <p className="mt-1 text-sm text-[#6E6E73]">
              {application.company?.name}
              {application.jobUrl && (
                <a href={application.jobUrl} target="_blank" rel="noopener noreferrer" className="ml-3 inline-flex items-center gap-1 text-[#0071E3] hover:underline">
                  View job <ExternalLink className="h-3.5 w-3.5" aria-hidden />
                </a>
              )}
            </p>
          </header>
        )}

        {error && <p role="alert" className="rounded-xl border border-[#D93025]/25 bg-[#D93025]/5 px-4 py-3 text-sm text-[#B3261E]">{error}</p>}
        {offerSeparate && (
          <p className="text-sm text-[#6E6E73]">
            Prefer to keep JobPilot out of this browser?{" "}
            <button type="button" disabled={busy} className="text-[#0071E3] hover:underline" onClick={() => void openEmployerPage(true)}>Use a separate window</button>. You sign in to Google there yourself.
          </p>
        )}
        {message && <p role="status" className="rounded-xl border border-[#0071E3]/25 bg-[#0071E3]/5 px-4 py-3 text-sm">{message} Come back here when you are done.</p>}

        {loading && <p role="status" className="flex items-center gap-2 text-sm text-[#6E6E73]"><RefreshCw className="h-4 w-4 animate-spin" aria-hidden /> Loading your application</p>}
        {!loading && !application && (
          <Notice icon={<AlertTriangle className="h-5 w-5 text-[#C97700]" aria-hidden />} title="This application is not available">
            The link may have expired. Sign in to JobPilot and open the application from your list.
          </Notice>
        )}

        {SENT.includes(status) && (
          proof && proof.source !== "CANDIDATE" ? (
            <Notice icon={<CheckCircle2 className="h-5 w-5 text-[#248A3D]" aria-hidden />} title={proof.source === "EMPLOYER" ? "The employer confirmed your application" : "The employer already has your application"}>
              <p>Their site said:</p>
              <blockquote className="my-2 border-l-2 border-[#34C759] pl-3 text-[#1D1D1F]">{proof.text}</blockquote>
              <p>{new Date(proof.createdAt).toLocaleString()}. {application?.confirmationCode ? <>Reference: <strong>{application.confirmationCode}</strong>.</> : "They did not give a reference number."} Not every employer also sends an email.</p>
              {pictureMissing ? <p className="mt-2">No picture of the page was saved.</p> : (
                // eslint-disable-next-line @next/next/no-img-element -- private and loaded once
                <img src={`/api/v1/applications/${encodeURIComponent(id)}/confirmation${token ? `?token=${encodeURIComponent(token)}` : ""}`} alt="The employer's page after your application was sent" onError={() => setPictureMissing(true)} className="mt-3 w-full rounded-xl border border-[#E5E7EB]" />
              )}
            </Notice>
          ) : (
            <Notice icon={<AlertTriangle className="h-5 w-5 text-[#C97700]" aria-hidden />} title="You marked this application as sent">
              JobPilot has not seen a confirmation from the employer.
            </Notice>
          )
        )}
        {(stage === "FAILED" || stage === "ARCHIVED") && (
          <Notice icon={<AlertTriangle className="h-5 w-5 text-[#B3261E]" aria-hidden />} title="This application has ended">
            {application?.failureReason || "It will not continue."}
          </Notice>
        )}
        {stage === "SAVED" && (
          <Notice icon={<AppWindow className="h-5 w-5 text-[#6E6E73]" aria-hidden />} title="This job is only saved">
            No application has been started. Apply to it from Job Openings.
          </Notice>
        )}
        {inProgress && (
          <Notice icon={<RefreshCw className="h-5 w-5 animate-spin text-[#0071E3]" aria-hidden />} title={stage === "QUEUED" ? "Your application is in the queue" : "Your application is in progress"}>
            {stage === "QUEUED" ? "It starts by itself." : "JobPilot is working on it."} You can close this page. We will email you if you are needed.
          </Notice>
        )}

        {showRemote && <RemoteBrowser applicationId={id} site={signIn?.domain ?? application?.company?.name ?? "the employer"} onClosed={closeRemote} />}

        {application && WAITING.includes(status) && (
          <form onSubmit={submit} className="space-y-5 rounded-2xl border border-[#E5E7EB] bg-white p-6">
            <div>
              <h2 className="text-lg font-semibold">{isApproval ? "Ready to send" : HEADINGS[checkpoint?.kind ?? ""] ?? "Your input is needed"}</h2>
              <p className="mt-1 text-sm text-[#6E6E73]">
                {isUnconfirmed ? "It may have been sent already. Nothing is sent again unless you say so." : saved.length > 0 ? `Your progress is saved: ${saved.length} ${saved.length === 1 ? "field is" : "fields are"} already filled in.` : "Nothing has been sent yet."}
              </p>
            </div>

            {signIn && (
              <div className="flex items-center gap-3 rounded-xl border border-[#E5E7EB] bg-[#F5F5F7] px-4 py-3" role="status">
                {signIn.signedIn
                  ? <CheckCircle2 className="h-5 w-5 shrink-0 text-[#248A3D]" aria-hidden />
                  : <KeyRound className="h-5 w-5 shrink-0 text-[#0071E3]" aria-hidden />}
                <div className="min-w-0">
                  <p className="truncate text-sm font-semibold">{signIn.domain}</p>
                  <p className="text-xs text-[#6E6E73]">
                    {signIn.signedIn
                      ? "You are signed in. JobPilot can continue."
                      : signIn.windowOpen
                        ? checkpoint?.remoteBrowser ? "Sign in on the page above." : "The sign-in page is open. Waiting for you to sign in."
                        : checkpoint?.remoteBrowser ? "Not signed in yet." : "Not signed in yet. JobPilot uses the tab where you have this job open, or opens one in this browser. Your browser may ask you to allow it."}
                  </p>
                </div>
              </div>
            )}

            {questions.map((question) => (
              <CheckpointQuestionField
                key={question.selector}
                question={question}
                value={answers[question.selector] ?? ""}
                onChange={(value) => setAnswers((current) => ({ ...current, [question.selector]: value }))}
              />
            ))}

            {questions.map((question) => question.review && question.review.length > 0 && (
              <dl key={`${question.selector}-review`} aria-label="Your answers" className="max-h-96 divide-y divide-[#E5E7EB] overflow-y-auto rounded-xl border border-[#E5E7EB] bg-[#F5F5F7] px-4">
                {question.review.map(({ label, value }) => (
                  <div key={label} className="py-3">
                    <dt className="text-xs text-[#6E6E73]">{label}</dt>
                    <dd className="mt-0.5 whitespace-pre-wrap break-words text-sm">{value}</dd>
                  </div>
                ))}
              </dl>
            ))}

            {isUnconfirmed ? (
              <div className="flex flex-wrap gap-3">
                <button type="button" disabled={busy} className={PRIMARY} onClick={() => void continueWith({ submission_outcome: "submitted" })}>Yes, it arrived</button>
                <button type="button" disabled={busy} className={SECONDARY} onClick={() => void continueWith({ submission_outcome: "retry" })}>No, send it again</button>
              </div>
            ) : (
              <div className="flex flex-wrap gap-3">
                {checkpoint?.liveBrowserAvailable && !showRemote && (
                  <button type="button" disabled={busy} className={signIn && !signIn.signedIn && !signIn.windowOpen ? PRIMARY : SECONDARY} onClick={() => void openEmployerPage()}>
                    <AppWindow className="h-4 w-4" aria-hidden /> {signIn ? (signIn.windowOpen ? "Show sign-in page" : checkpoint.remoteBrowser ? "Sign in" : "Open sign-in page") : <>Open employer&apos;s page</>}
                  </button>
                )}
                <button type="submit" disabled={busy || incomplete} className={signIn && !signIn.signedIn && !signIn.windowOpen ? SECONDARY : PRIMARY}>
                  {busy && <RefreshCw className="h-4 w-4 animate-spin" aria-hidden />} {isApproval ? "Approve and send" : checkpoint?.kind === "sign_in" ? (signIn?.signedIn ? "Continue automation" : "I've signed in — continue") : "Continue application"}
                </button>
              </div>
            )}

            {!isUnconfirmed && !isApproval && checkpoint?.url && (
              <p className="border-t border-[#E5E7EB] pt-4 text-xs text-[#6E6E73]">
                Already applied on the employer&apos;s site yourself?{" "}
                <button type="button" disabled={busy} className="text-[#0071E3] hover:underline" onClick={() => void continueWith({ submission_outcome: "submitted" })}>Mark as sent</button>
              </p>
            )}

            {saved.length > 0 && !isApproval && (
              <details className="border-t border-[#E5E7EB] pt-4 text-sm">
                <summary className="cursor-pointer text-[#0071E3]">Review saved answers</summary>
                <dl className="mt-3 space-y-2">
                  {saved.map(([label, value]) => (
                    <div key={label}>
                      <dt className="text-xs text-[#6E6E73]">{label}</dt>
                      <dd className="break-words">{value}</dd>
                    </div>
                  ))}
                </dl>
              </details>
            )}
          </form>
        )}
      </main>
    </div>
  );
}
