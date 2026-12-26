"use client";

import React, { useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import {
  ShieldAlert,
  AlertTriangle,
  ExternalLink,
  CheckCircle2,
  ArrowRight,
  RefreshCw,
  Key,
  KeyRound,
  AppWindow,
  HelpCircle,
} from "lucide-react";

export interface InterventionApplication {
  id: string;
  jobTitle: string;
  companyName: string;
  location?: string;
  salaryRange?: string;
  status: string;
  failureReason?: string;
  checkpointUrl?: string;
  sourceUrl?: string;
  atsProvider?: string;
  matchScore?: number;
  tier?: string;
  prefilledFields?: Array<{ label: string; value: string }>;
  questions?: Array<{ id: string; label: string; field?: string; type?: string; aiProposedValue?: string }>;
  verificationType?: string;
  pausedAt?: string;
}

interface InterventionsHubProps {
  applications: any[];
  onRefresh?: () => void;
  onOpenDirectCheckpoint?: (appId: string) => void;
}

function domainOf(url?: string): string | null {
  try {
    return new URL(url ?? "").hostname.replace(/^www\./, "");
  } catch {
    return null;
  }
}

export function InterventionsHub({
  applications,
  onRefresh,
  onOpenDirectCheckpoint,
}: InterventionsHubProps) {
  const router = useRouter();
  const [filterType, setFilterType] = useState<string>("ALL");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ id: string; text: string; failed: boolean } | null>(null);

  const send = async (id: string, path: string, body?: unknown) => {
    setBusyId(id);
    setNotice(null);
    try {
      const response = await fetch(`/api/v1/applications/${encodeURIComponent(id)}/${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: body ? JSON.stringify(body) : undefined,
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.message || "Something went wrong. Please try again.");
      setNotice({ id, text: result.message, failed: false });
      return result as { remote?: boolean };
    } catch (cause) {
      setNotice({ id, text: cause instanceof Error ? cause.message : "Something went wrong. Please try again.", failed: true });
      return null;
    } finally {
      setBusyId(null);
    }
  };
  const openSignIn = async (id: string) => {
    const result = await send(id, "live-browser");
    // The page itself is shown next to the questions of the application.
    if (result?.remote) router.push(`/checkpoint/${encodeURIComponent(id)}`);
  };
  const continueAutomation = async (id: string) => {
    if (await send(id, "resolve-checkpoint", { answers: { sign_in: "done" } })) onRefresh?.();
  };

  // Filter paused / waiting applications in real-time
  const waitingApps = applications.filter(
    (app) =>
      app.status === "WAITING_FOR_USER" ||
      app.status === "NEEDS_INTERVENTION" ||
      app.status === "NEEDS_SIGN_IN" ||
      app.status === "VERIFICATION_PENDING" ||
      (Array.isArray(app.humanActions) && app.humanActions.some((h: any) => h.status === "PENDING" || h.status === "WAITING_FOR_USER"))
  );

  const classifyIntervention = (app: any): { type: string; label: string; color: string; icon: any } => {
    const reason = (app.failureReason || app.reason || app.humanActions?.[0]?.title || "").toLowerCase();
    if (app.status === "NEEDS_SIGN_IN") {
      return { type: "SIGN_IN", label: "Sign in first", color: "bg-[#0071E3]/10 text-[#0071E3] border-[#0071E3]/25", icon: KeyRound };
    }
    if (reason.includes("captcha") || reason.includes("cloudflare") || reason.includes("turnstile") || reason.includes("security")) {
      return {
        type: "CAPTCHA",
        label: "Security Checkpoint / CAPTCHA",
        color: "bg-[#D93025]/10 text-[#D93025] border-[#D93025]/25",
        icon: ShieldAlert,
      };
    }
    if (reason.includes("2fa") || reason.includes("otp") || reason.includes("passcode") || reason.includes("two-factor")) {
      return {
        type: "2FA",
        label: "2FA / One-Time Passcode",
        color: "bg-[#0071E3]/10 text-[#0071E3] border-[#0071E3]/25",
        icon: Key,
      };
    }
    if (reason.includes("question") || reason.includes("missing") || reason.includes("custom field") || reason.includes("unmapped")) {
      return {
        type: "QUESTIONS",
        label: "Employer Custom Question",
        color: "bg-[#AF52DE]/10 text-[#AF52DE] border-[#AF52DE]/25",
        icon: HelpCircle,
      };
    }
    return {
      type: "APPROVAL",
      label: "Final Verification & Authorization",
      color: "bg-[#FF9500]/10 text-[#C97700] border-[#FF9500]/25",
      icon: CheckCircle2,
    };
  };

  const filteredApps = waitingApps.filter((app) => {
    if (filterType === "ALL") return true;
    const classification = classifyIntervention(app);
    return classification.type === filterType;
  });

  return (
    <div className="space-y-6 animate-in fade-in duration-200">
      {/* Top Header & Metrics Banner */}
      <div className="relative overflow-hidden rounded-2xl border border-[#E5E7EB] bg-white p-6 shadow-[0_2px_8px_rgba(0,0,0,0.04)]">
        <div className="flex flex-col md:flex-row items-start md:items-center justify-between gap-4">
          <div className="flex items-center gap-4">
            <div className="flex h-12 w-12 items-center justify-center rounded-full bg-[#FF9500]/10 text-[#FF9500] shrink-0">
              <ShieldAlert className="h-6 w-6" />
            </div>
            <div>
              <div className="flex items-center gap-3">
                <h1 className="text-xl font-bold tracking-tight text-[#1D1D1F]">
                  Human Interventions Hub
                </h1>
                <span className="px-3 py-0.5 rounded-full text-xs font-semibold bg-[#FF9500]/10 text-[#C97700] border border-[#FF9500]/25">
                  {waitingApps.length} Required
                </span>
              </div>
              <p className="text-xs text-[#6E6E73] mt-1 max-w-2xl leading-relaxed">
                When the autonomous Playwright agent encounters anti-bot security challenges, CAPTCHAs, or employer custom questions, execution pauses safely. Review and resolve below to resume the pipeline.
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {onRefresh && (
              <button
                onClick={onRefresh}
                className="flex items-center gap-2 px-4 py-2 rounded-full text-xs font-medium text-[#1D1D1F] bg-white hover:bg-[#F5F5F7] border border-[#E5E7EB] transition cursor-pointer shadow-sm"
              >
                <RefreshCw className="w-3.5 h-3.5 text-[#6E6E73]" />
                <span>Refresh Queue</span>
              </button>
            )}
          </div>
        </div>

        {/* Quick KPI stats */}
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 mt-6 pt-5 border-t border-[#E5E7EB]">
          <div className="bg-[#F5F5F7] rounded-xl p-3.5 border border-[#E5E7EB]">
            <span className="text-[12px] font-medium text-[#6E6E73]">Total Interventions</span>
            <div className="text-xl font-bold text-[#1D1D1F] mt-0.5">{waitingApps.length}</div>
          </div>
          <div className="bg-[#F5F5F7] rounded-xl p-3.5 border border-[#E5E7EB]">
            <span className="text-[12px] font-medium text-[#C97700]">Security / CAPTCHAs</span>
            <div className="text-xl font-bold text-[#C97700] mt-0.5">
              {waitingApps.filter((a) => classifyIntervention(a).type === "CAPTCHA").length}
            </div>
          </div>
          <div className="bg-[#F5F5F7] rounded-xl p-3.5 border border-[#E5E7EB]">
            <span className="text-[12px] font-medium text-[#0071E3]">2FA & Passcodes</span>
            <div className="text-xl font-bold text-[#0071E3] mt-0.5">
              {waitingApps.filter((a) => classifyIntervention(a).type === "2FA").length}
            </div>
          </div>
        </div>
      </div>

      {/* Filter Tabs */}
      <div className="flex items-center gap-2 overflow-x-auto pb-1 text-xs">
        {[
          { key: "ALL", label: `All Interventions (${waitingApps.length})` },
          { key: "SIGN_IN", label: `Sign In First (${waitingApps.filter((a) => classifyIntervention(a).type === "SIGN_IN").length})` },
          { key: "CAPTCHA", label: "Security & CAPTCHAs" },
          { key: "QUESTIONS", label: "Custom Questions" },
          { key: "2FA", label: "2FA & Passcodes" },
          { key: "APPROVAL", label: "Submission Approval" },
        ].map((tab) => (
          <button
            key={tab.key}
            onClick={() => setFilterType(tab.key)}
            className={`px-4 py-2 rounded-full font-medium transition cursor-pointer whitespace-nowrap text-xs ${
              filterType === tab.key
                ? "bg-[#0071E3] text-white font-semibold shadow-sm"
                : "bg-white text-[#6E6E73] hover:text-[#1D1D1F] border border-[#E5E7EB]"
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* Applications List */}
      {filteredApps.length === 0 ? (
        <div className="rounded-2xl border border-[#E5E7EB] bg-white p-12 text-center space-y-4 shadow-[0_2px_8px_rgba(0,0,0,0.04)]">
          <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-[#34C759]/10 text-[#248A3D]">
            <CheckCircle2 className="h-7 w-7" />
          </div>
          <div className="space-y-1">
            <h3 className="text-base font-semibold text-[#1D1D1F]">No Interventions Currently Pending</h3>
            <p className="text-xs text-[#6E6E73] max-w-md mx-auto leading-relaxed">
              All applications in your pipeline are either running automatically or completed. When an employer asks an unanswerable question or presents a CAPTCHA, it will appear here.
            </p>
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4">
          {filteredApps.map((app) => {
            const classification = classifyIntervention(app);
            const Icon = classification.icon;
            const companyName = (typeof app.company === "string" ? app.company : app.company?.name) || app.companyName || "Company";
            const jobTitle = app.jobTitle || app.title || "Job";
            const portalUrl = app.checkpointUrl || app.jobUrl || app.canonicalUrl || app.url;
            const checkpointId = app.id;
            const isSignIn = classification.type === "SIGN_IN";
            const domain = isSignIn ? domainOf(portalUrl) : null;

            return (
              <div
                key={app.id}
                className="group relative rounded-2xl border border-[#E5E7EB] bg-white hover:border-[#0071E3]/50 transition-all p-5 shadow-[0_2px_8px_rgba(0,0,0,0.04)] space-y-4"
              >
                {/* Header Row */}
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="flex items-start gap-3.5">
                    <div className="flex h-11 w-11 items-center justify-center rounded-full bg-[#F5F5F7] text-[#1D1D1F] border border-[#E5E7EB] font-bold text-sm shrink-0">
                      {companyName.slice(0, 2).toUpperCase()}
                    </div>
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="text-base font-semibold text-[#1D1D1F] group-hover:text-[#0071E3] transition">
                          {jobTitle}
                        </h3>
                        <span className={`px-2.5 py-0.5 rounded-full text-[11px] font-medium border flex items-center gap-1 ${classification.color}`}>
                          <Icon className="w-3 h-3" />
                          <span>{classification.label}</span>
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center gap-3 text-xs text-[#6E6E73] mt-1">
                        <span className="font-medium text-[#1D1D1F]">{companyName}</span>
                        {domain && <span className="font-medium text-[#0071E3]">{domain}</span>}
                        {app.location && <span>• {app.location}</span>}
                        {app.atsProvider && (
                          <span className="font-mono text-[10px] px-2 py-0.5 rounded-full bg-[#F5F5F7] text-[#6E6E73] border border-[#E5E7EB]">
                            ATS: {app.atsProvider}
                          </span>
                        )}
                        {app.matchScore && (
                          <span className="text-[#248A3D] font-mono font-semibold">
                            ★ {app.matchScore}% Match
                          </span>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Status Badge */}
                  <div className="flex items-center gap-2 self-start sm:self-auto">
                    <span className="px-3 py-1 rounded-full text-[11px] font-semibold bg-[#FF9500]/10 text-[#C97700] border border-[#FF9500]/25 flex items-center gap-1.5">
                      <span className="w-1.5 h-1.5 rounded-full bg-[#FF9500] animate-ping" />
                      PAUSED - ACTION NEEDED
                    </span>
                  </div>
                </div>

                {/* Reason Banner */}
                <div className="rounded-xl bg-[#F5F5F7] border border-[#E5E7EB] p-3.5 flex items-start gap-3 text-xs">
                  <AlertTriangle className="w-4 h-4 text-[#FF9500] shrink-0 mt-0.5" />
                  <div className="space-y-1">
                    <div className="font-semibold text-[#1D1D1F]">
                      Checkpoint Trigger Reason:
                    </div>
                    <div className="text-[#6E6E73] leading-relaxed">
                      {app.failureReason || app.reason || "Autonomous automation reached verification check. Human approval required to complete."}
                    </div>
                  </div>
                </div>

                {notice && notice.id === app.id && (
                  <p role={notice.failed ? "alert" : "status"} className={`text-xs ${notice.failed ? "text-[#B3261E]" : "text-[#6E6E73]"}`}>{notice.text}</p>
                )}

                {/* Bottom Actions Row */}
                <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
                  <div className="flex items-center gap-2">
                    {portalUrl && (
                      <a
                        href={portalUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full text-xs font-medium text-[#6E6E73] hover:text-[#1D1D1F] bg-[#F5F5F7] hover:bg-[#E5E7EB] border border-[#E5E7EB] transition cursor-pointer"
                      >
                        <ExternalLink className="w-3.5 h-3.5" />
                        <span>Open Career Portal Page</span>
                      </a>
                    )}
                  </div>

                  <div className="flex items-center gap-2">
                    {isSignIn && (
                      <>
                        <button
                          type="button"
                          disabled={busyId === app.id}
                          onClick={() => void openSignIn(app.id)}
                          className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full text-xs font-semibold text-white bg-[#0071E3] hover:bg-[#2997FF] transition cursor-pointer disabled:opacity-50"
                        >
                          <AppWindow className="w-3.5 h-3.5" />
                          <span>Open sign-in window</span>
                        </button>
                        <button
                          type="button"
                          disabled={busyId === app.id}
                          onClick={() => void continueAutomation(app.id)}
                          className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full text-xs font-medium text-[#1D1D1F] bg-white hover:bg-[#F5F5F7] border border-[#E5E7EB] transition cursor-pointer disabled:opacity-50"
                        >
                          <span>Continue Automation</span>
                        </button>
                      </>
                    )}
                    {/* Primary Button: Navigate directly to the half-filled checkpoint page */}
                    <Link
                      href={`/checkpoint/${checkpointId}`}
                      className={`inline-flex items-center gap-2 px-5 py-2 rounded-full text-xs font-semibold shadow-none transition cursor-pointer ${isSignIn ? "text-[#0071E3] hover:bg-[#F5F5F7]" : "text-white bg-[#0071E3] hover:bg-[#2997FF]"}`}
                    >
                      <span>{isSignIn ? "Details" : "Fix & Continue Application"}</span>
                      <ArrowRight className="w-3.5 h-3.5" />
                    </Link>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

export default InterventionsHub;
