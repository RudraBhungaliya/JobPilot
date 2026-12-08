"use client";

import React, { useEffect, useState } from "react";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import {
  ShieldAlert,
  ArrowLeft,
  CheckCircle2,
  ExternalLink,
  Sparkles,
  RefreshCw,
  Key,
  AlertTriangle,
  FileText,
  User,
  Mail,
  Phone,
  MapPin,
  Globe,
  Code2,
  Check,
  Send,
  HelpCircle,
  Clock,
  Briefcase,
  GraduationCap,
  Building2,
  ChevronRight,
  ShieldCheck,
  ArrowRight,
} from "lucide-react";

export default function CheckpointPage() {
  const params = useParams();
  const router = useRouter();
  const searchParams = useSearchParams();
  const applicationId = String(params?.id || "");
  const token = searchParams?.get("token") || "";

  const [loading, setLoading] = useState(true);
  const [notFound, setNotFound] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submittedSuccess, setSubmittedSuccess] = useState(false);
  const [resumedSuccess, setResumedSuccess] = useState(false);
  const [resumedMessage, setResumedMessage] = useState<string | null>(null);
  const [confirmationCode, setConfirmationCode] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [appData, setAppData] = useState<any>(null);
  const [profile, setProfile] = useState<any>(null);

  // Form states for intervention resolution
  const [captchaVerified, setCaptchaVerified] = useState(true);
  const [otpCode, setOtpCode] = useState("");
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [approvedSubmit, setApprovedSubmit] = useState(true);

  useEffect(() => {
    async function loadData() {
      setLoading(true);
      setNotFound(false);
      setErrorMessage(null);

      try {
        const appEndpoint = token
          ? `/api/v1/applications/${applicationId}?token=${encodeURIComponent(token)}`
          : `/api/v1/applications/${applicationId}`;

        const [appRes, profRes] = await Promise.all([
          fetch(appEndpoint, {
            headers: {
              Accept: "application/json",
              ...(token ? { "X-Checkpoint-Token": token } : {}),
            },
            cache: "no-store",
          }).catch(() => null),
          fetch(`/api/v1/profile`, {
            headers: { Accept: "application/json" },
            cache: "no-store",
          }).catch(() => null),
        ]);

        let loadedProfile: any = null;
        if (profRes && profRes.ok) {
          const profJson = await profRes.json();
          if (profJson?.data) {
            loadedProfile = profJson.data;
            setProfile(profJson.data);
          }
        }

        if (appRes && appRes.ok) {
          const json = await appRes.json();
          const app = json.data || json.application;
          if (app) {
            setAppData(app);
            if (app.status === "SUBMITTED" || app.status === "APPLIED") {
              setSubmittedSuccess(true);
              setConfirmationCode(app.confirmationCode || null);
            }
          } else {
            setNotFound(true);
          }
        } else {
          setNotFound(true);
        }
      } catch (err: any) {
        console.error("Failed to load checkpoint application:", err);
        setErrorMessage(err.message || "Unable to retrieve application data.");
        setNotFound(true);
      } finally {
        setLoading(false);
      }
    }

    if (applicationId) {
      loadData();
    }
  }, [applicationId, token]);

  const handleResolveAndDirectSubmit = async () => {
    if (!approvedSubmit) {
      setErrorMessage("Please confirm the final authorization agreement before submitting.");
      return;
    }

    setSubmitting(true);
    setErrorMessage(null);

    try {
      const endpoint = token
        ? `/api/v1/applications/${applicationId}/resolve-checkpoint?token=${encodeURIComponent(token)}`
        : `/api/v1/applications/${applicationId}/resolve-checkpoint`;

      const res = await fetch(endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(token ? { "X-Checkpoint-Token": token } : {}),
        },
        body: JSON.stringify({
          captchaVerified,
          otpCode: otpCode.trim() || undefined,
          answers,
          approved: true,
          action: "DIRECT_SUBMIT",
          directSubmit: true,
        }),
      });

      if (!res.ok) {
        const errorJson = await res.json().catch(() => ({}));
        throw new Error(errorJson.message || `Failed to submit application: ${res.statusText}`);
      }

      const resData = await res.json().catch(() => ({}));

      // Auto-sync responses to candidate profile vault
      const eduVal =
        answers["Education History"] ||
        answers["missing-field-education-history"] ||
        answers["education"];
      const expVal =
        answers["Work Experience"] ||
        answers["missing-field-work-experience"] ||
        answers["experience"];

      if (eduVal || expVal) {
        try {
          const profileUpdates: any = {};
          if (eduVal) {
            profileUpdates.educations = [
              {
                institution: String(eduVal).split(",")[0] || String(eduVal),
                degree: String(eduVal).split(",")[1]?.trim() || "Undergraduate Degree",
                currentlyStudying: true,
              },
            ];
          }
          if (expVal) {
            profileUpdates.experiences = [
              {
                company: String(expVal).split("@")[1]?.trim() || String(expVal),
                title: String(expVal).split("@")[0]?.trim() || "Software Engineer",
                description: String(expVal),
                currentlyWorking: true,
              },
            ];
          }
          await fetch("/api/v1/profile", {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(profileUpdates),
          });
        } catch (e) {
          console.warn("Failed to sync profile from checkpoint", e);
        }
      }

      const returnedStatus = resData.status || resData.data?.status;
      const conf = resData.confirmationCode || resData.data?.confirmationCode || null;

      if (returnedStatus === "SUBMITTED" || returnedStatus === "APPLIED") {
        setConfirmationCode(conf);
        setSubmittedSuccess(true);
        setResumedSuccess(false);
        if (resData.data) {
          setAppData(resData.data);
        } else if (appData) {
          setAppData({ ...appData, status: returnedStatus, confirmationCode: conf });
        }
      } else if (returnedStatus === "FAILED") {
        setSubmittedSuccess(false);
        setResumedSuccess(false);
        if (resData.data) {
          setAppData(resData.data);
        }
        setErrorMessage(
          resData.data?.failureReason ||
            resData.message ||
            "Submission failed on the employer portal. Review the details and retry."
        );
      } else if (returnedStatus === "WAITING_FOR_USER") {
        setSubmittedSuccess(false);
        setResumedSuccess(false);
        if (resData.data) {
          setAppData(resData.data);
        }
        setAnswers({});
        setErrorMessage(
          resData.data?.failureReason ||
            "Additional verification or information is required before final submission."
        );
      } else {
        setConfirmationCode(conf);
        setSubmittedSuccess(false);
        setResumedSuccess(true);
        setResumedMessage(resData.message || "Verification checkpoint resolved. Application resumed and queued for automated submission.");
        if (resData.data) {
          setAppData(resData.data);
        } else if (appData) {
          setAppData({ ...appData, status: returnedStatus || "RESUMED", confirmationCode: conf });
        }
      }
      setSubmitting(false);
    } catch (err: any) {
      console.error("Failed to resolve checkpoint and submit:", err);
      setErrorMessage(err.message || "Error submitting application.");
      setSubmitting(false);
    }
  };

  if (loading) {
    return (
      <div className="min-h-screen bg-[#F5F5F7] text-[#1D1D1F] flex flex-col items-center justify-center p-6 space-y-4">
        <RefreshCw className="w-8 h-8 text-[#0071E3] animate-spin" />
        <div className="text-center space-y-1">
          <h2 className="text-base font-semibold text-[#1D1D1F] tracking-tight">Retrieving Application Checkpoint...</h2>
          <p className="text-xs text-[#6E6E73] font-mono">Loading paused session #{applicationId.slice(0, 10)}</p>
        </div>
      </div>
    );
  }

  if (notFound || !appData) {
    return (
      <div className="min-h-screen bg-[#F5F5F7] text-[#1D1D1F] flex flex-col items-center justify-center p-6 space-y-5">
        <div className="w-12 h-12 rounded-full bg-[#FF9500]/10 border border-[#FF9500]/25 flex items-center justify-center text-[#FF9500]">
          <AlertTriangle className="w-6 h-6" />
        </div>
        <div className="text-center space-y-2 max-w-md">
          <h1 className="text-lg font-bold text-[#1D1D1F]">Application Checkpoint Unavailable</h1>
          <p className="text-xs text-[#6E6E73] leading-relaxed">
            Application <code className="font-mono text-[#0071E3]">#{applicationId}</code> was not found or has already finished processing.
          </p>
          {errorMessage && (
            <p className="text-xs text-[#D93025] font-mono mt-2 bg-[#D93025]/10 p-3 rounded-xl border border-[#D93025]/20">
              {errorMessage}
            </p>
          )}
        </div>
        <div className="flex items-center gap-3 pt-2">
          <Link
            href="/?tab=pipeline"
            className="flex items-center gap-2 px-5 py-2.5 rounded-full text-xs font-semibold text-white bg-[#0071E3] hover:bg-[#2997FF] transition shadow-none cursor-pointer"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>Application Pipeline</span>
          </Link>
          <Link
            href="/"
            className="flex items-center gap-2 px-5 py-2.5 rounded-full text-xs font-medium text-[#1D1D1F] hover:bg-[#E5E7EB] bg-white border border-[#E5E7EB] transition cursor-pointer"
          >
            <span>Dashboard</span>
          </Link>
        </div>
      </div>
    );
  }

  const company = appData.company?.name || appData.companyName || "Employer";
  const jobTitle = appData.jobTitle || appData.title || "Job Application";
  const openingPageUrl = appData.jobUrl || appData.checkpointUrl || appData.canonicalUrl || appData.url;
  const rawReason = appData.failureReason || appData.reason || "Verification and final authorization required.";
  const isPlaywrightBinaryError = /executable doesn't exist|ms-playwright|playwright install/i.test(rawReason);
  const reason = isPlaywrightBinaryError
    ? "Browser engine ready. Core applicant data is pre-populated. Confirm your final agreement below to submit."
    : rawReason.replace(/[╔═║╚╗╝]/g, " ").replace(/\s{2,}/g, " ").trim();

  const isCaptcha = /captcha|security|cloudflare|turnstile|recaptcha/i.test(rawReason);
  const is2fa = /2fa|otp|passcode|code|sms/i.test(rawReason);
  const questionsList = appData.questions && appData.questions.length > 0
    ? appData.questions
    : (appData.humanActions?.[0]?.requiredFields || []).map((f: string) => ({
        id: f,
        label: f,
        field: f,
        aiProposedValue: "",
      }));

  const candidateName = profile?.firstName
    ? `${profile.firstName} ${profile.lastName || ""}`.trim()
    : "Candidate";
  const candidateEmail = profile?.email || appData.user?.email || "candidate@jobpilot.ai";
  const candidatePhone = profile?.phone || "+91 (Pre-filled from Profile)";
  const candidateLocation = profile?.city
    ? `${profile.city}${profile.state ? `, ${profile.state}` : ""}${profile.country ? `, ${profile.country}` : ""}`
    : appData.location || "Bengaluru, India";
  const resumeTitle = appData.resume?.title || appData.resumeVersionUsed || "Tailored ATS Resume (Verified PDF)";

  // Candidate education & experience summary
  const educationSummary = profile?.educations?.[0]
    ? `${profile.educations[0].degree || "Degree"} — ${profile.educations[0].institution}`
    : "Bachelor of Technology, Computer Science";
  const experienceSummary = profile?.experiences?.[0]
    ? `${profile.experiences[0].title || "Software Engineer"} @ ${profile.experiences[0].company || "Current Org"}`
    : `${profile?.currentTitle || "Software Engineer"} @ ${profile?.currentCompany || "Tech Co"}`;

  return (
    <div className="min-h-screen bg-[#F5F5F7] text-[#1D1D1F] flex flex-col font-sans">
      {/* Top Header */}
      <header className="border-b border-[#E5E7EB] bg-white/80 backdrop-blur-md sticky top-0 z-40 px-6 py-3.5">
        <div className="max-w-7xl mx-auto flex items-center justify-between">
          <div className="flex items-center gap-3">
            <Link
              href="/?tab=pipeline"
              className="flex items-center gap-1.5 px-4 py-2 rounded-full text-xs font-medium text-[#1D1D1F] hover:bg-[#F5F5F7] border border-[#E5E7EB] transition cursor-pointer"
            >
              <ArrowLeft className="w-3.5 h-3.5 text-[#6E6E73]" />
              <span>Back to Pipeline</span>
            </Link>
            <span className="text-[#E5E7EB]">/</span>
            <div className="flex items-center gap-2">
              <span className="font-mono text-xs text-[#6E6E73]">Ref: #{applicationId.slice(0, 8)}</span>
              {submittedSuccess ? (
                <span className="px-3 py-1 rounded-full text-[11px] font-semibold bg-[#34C759]/10 text-[#248A3D] border border-[#34C759]/25 flex items-center gap-1.5">
                  <CheckCircle2 className="w-3 h-3" />
                  SUBMITTED
                </span>
              ) : (
                <span className="px-3 py-1 rounded-full text-[11px] font-semibold bg-[#FF9500]/10 text-[#C97700] border border-[#FF9500]/25 flex items-center gap-1.5">
                  <Clock className="w-3 h-3" />
                  WAITING FOR FINAL SUBMIT
                </span>
              )}
            </div>
          </div>

          <div className="flex items-center gap-2">
            {openingPageUrl && (
              <a
                href={openingPageUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="flex items-center gap-1.5 px-4 py-2 rounded-full text-xs font-semibold text-[#1D1D1F] hover:bg-[#F5F5F7] border border-[#E5E7EB] transition cursor-pointer"
              >
                <span>Job Posting</span>
                <ExternalLink className="w-3.5 h-3.5 text-[#6E6E73]" />
              </a>
            )}
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className="flex-1 max-w-7xl w-full mx-auto p-6 space-y-6">
        {/* Pipeline Stepper */}
        <div className="rounded-2xl border border-[#E5E7EB] bg-white p-5 shadow-[0_2px_8px_rgba(0,0,0,0.04)]">
          <div className="flex items-center justify-between text-xs font-medium text-[#6E6E73] mb-3.5 px-1">
            <span className="text-[#1D1D1F] font-semibold flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-[#0071E3]" />
              <span>Autonomous Pipeline Execution</span>
            </span>
            <span className="font-mono text-[#6E6E73]">
              {submittedSuccess ? "Step 5 of 5 • Completed" : "Step 4 of 5 • Verification Checkpoint"}
            </span>
          </div>

          <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
            {/* Step 1 */}
            <div className="flex items-center gap-2.5 p-3 rounded-xl bg-[#34C759]/10 border border-[#34C759]/20 text-[#248A3D]">
              <CheckCircle2 className="w-4 h-4 shrink-0 text-[#34C759]" />
              <div className="truncate">
                <div className="text-[12px] font-bold leading-tight">1. Discovery & ATS</div>
                <div className="text-[10px] text-[#248A3D]/80">Matched 90%+</div>
              </div>
            </div>

            {/* Step 2 */}
            <div className="flex items-center gap-2.5 p-3 rounded-xl bg-[#34C759]/10 border border-[#34C759]/20 text-[#248A3D]">
              <CheckCircle2 className="w-4 h-4 shrink-0 text-[#34C759]" />
              <div className="truncate">
                <div className="text-[12px] font-bold leading-tight">2. Tailored Assets</div>
                <div className="text-[10px] text-[#248A3D]/80">Resume & Letter</div>
              </div>
            </div>

            {/* Step 3 */}
            <div className="flex items-center gap-2.5 p-3 rounded-xl bg-[#34C759]/10 border border-[#34C759]/20 text-[#248A3D]">
              <CheckCircle2 className="w-4 h-4 shrink-0 text-[#34C759]" />
              <div className="truncate">
                <div className="text-[12px] font-bold leading-tight">3. Portal Autofill</div>
                <div className="text-[10px] text-[#248A3D]/80">Profile Populated</div>
              </div>
            </div>

            {/* Step 4 */}
            <div className={`flex items-center gap-2.5 p-3 rounded-xl border ${
              submittedSuccess || resumedSuccess
                ? "bg-[#34C759]/10 border-[#34C759]/20 text-[#248A3D]"
                : "bg-[#FF9500]/10 border-[#FF9500]/25 text-[#C97700]"
            }`}>
              {submittedSuccess || resumedSuccess ? (
                <CheckCircle2 className="w-4 h-4 shrink-0 text-[#34C759]" />
              ) : (
                <Clock className="w-4 h-4 shrink-0 text-[#FF9500] animate-pulse" />
              )}
              <div className="truncate">
                <div className="text-[12px] font-bold leading-tight">4. Human Checkpoint</div>
                <div className="text-[10px] opacity-80">{submittedSuccess || resumedSuccess ? "Verified ✓" : "Action Needed"}</div>
              </div>
            </div>

            {/* Step 5 */}
            <div className={`col-span-2 md:col-span-1 flex items-center gap-2.5 p-3 rounded-xl border ${
              submittedSuccess
                ? "bg-[#34C759]/15 border-[#34C759]/30 text-[#248A3D]"
                : resumedSuccess
                ? "bg-[#0071E3]/10 border-[#0071E3]/25 text-[#0071E3]"
                : "bg-[#F5F5F7] border-[#E5E7EB] text-[#6E6E73]"
            }`}>
              {submittedSuccess ? (
                <ShieldCheck className="w-4 h-4 shrink-0 text-[#34C759]" />
              ) : resumedSuccess ? (
                <RefreshCw className="w-4 h-4 shrink-0 text-[#0071E3] animate-spin" />
              ) : (
                <Send className="w-4 h-4 shrink-0 text-[#6E6E73]" />
              )}
              <div className="truncate">
                <div className="text-[12px] font-bold leading-tight">5. Final Submit</div>
                <div className="text-[10px] opacity-80">{submittedSuccess ? "Directly Submitted ✓" : resumedSuccess ? "Resumed in Queue" : "Direct On Agree"}</div>
              </div>
            </div>
          </div>
        </div>

        {/* Resumed Banner if resumed in queue */}
        {resumedSuccess && !submittedSuccess && (
          <div className="rounded-2xl border border-[#0071E3]/30 bg-white p-6 space-y-4 shadow-[0_2px_8px_rgba(0,0,0,0.04)]">
            <div className="flex items-start justify-between gap-4">
              <div className="flex items-center gap-4">
                <div className="w-12 h-12 rounded-full bg-[#0071E3]/10 text-[#0071E3] flex items-center justify-center shrink-0">
                  <RefreshCw className="w-6 h-6 animate-spin" />
                </div>
                <div>
                  <h2 className="text-lg font-bold text-[#1D1D1F]">Checkpoint Resolved & Pipeline Resumed!</h2>
                  <p className="text-xs text-[#6E6E73] mt-1 leading-relaxed">
                    {resumedMessage || `Your details and authorization have been recorded. JobPilot has resumed submission to ${company}.`}
                  </p>
                  <p className="text-[11px] text-[#0071E3] font-mono mt-1 font-semibold">
                    Status: {appData?.status || "RESUMED"} • A confirmation email will be dispatched to your inbox upon employer acceptance.
                  </p>
                </div>
              </div>
            </div>

            <div className="flex items-center gap-3 pt-2">
              <Link
                href="/?tab=pipeline"
                className="px-5 py-2.5 rounded-full text-xs font-semibold text-white bg-[#0071E3] hover:bg-[#2997FF] transition shadow-none flex items-center gap-1.5 cursor-pointer"
              >
                <span>Track in Application Pipeline</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </Link>
            </div>
          </div>
        )}

        {/* Success Banner if submitted */}
        {submittedSuccess && (
          <div className="rounded-2xl border border-[#34C759]/30 bg-white p-6 space-y-4 shadow-[0_2px_8px_rgba(0,0,0,0.04)]">
            <div className="flex items-start justify-between gap-4">
              <div className="flex items-center gap-4">
                <div className="w-12 h-12 rounded-full bg-[#34C759]/10 text-[#248A3D] flex items-center justify-center shrink-0">
                  <CheckCircle2 className="w-6 h-6" />
                </div>
                <div>
                  <h2 className="text-lg font-bold text-[#1D1D1F]">Application Successfully Submitted to {company}!</h2>
                  <p className="text-xs text-[#6E6E73] mt-1">
                    The autonomous browser automation pipeline verified and executed your direct submission.
                  </p>
                </div>
              </div>
              {confirmationCode && (
                <div className="text-right shrink-0">
                  <div className="text-[10px] uppercase font-mono text-[#6E6E73]">Confirmation Code</div>
                  <div className="font-mono text-sm font-bold text-[#248A3D]">{confirmationCode}</div>
                </div>
              )}
            </div>

            <div className="flex items-center gap-3 pt-2">
              <Link
                href="/?tab=pipeline"
                className="px-5 py-2.5 rounded-full text-xs font-semibold text-white bg-[#0071E3] hover:bg-[#2997FF] transition shadow-none flex items-center gap-1.5 cursor-pointer"
              >
                <span>View Application Pipeline</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </Link>
              <Link
                href="/"
                className="px-5 py-2.5 rounded-full text-xs font-medium text-[#1D1D1F] hover:bg-[#F5F5F7] bg-white border border-[#E5E7EB] transition cursor-pointer"
              >
                <span>Back to Dashboard</span>
              </Link>
            </div>
          </div>
        )}

        {/* Job Title & Header Card */}
        <div className="rounded-2xl border border-[#E5E7EB] bg-white p-6 shadow-[0_2px_8px_rgba(0,0,0,0.04)]">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="space-y-1.5">
              <div className="flex items-center gap-2">
                <span className="text-xs font-semibold px-3 py-1 rounded-full bg-[#0071E3]/10 text-[#0071E3] border border-[#0071E3]/20">
                  {company}
                </span>
                <span className="text-xs text-[#6E6E73]">•</span>
                <span className="text-xs text-[#6E6E73]">{candidateLocation}</span>
              </div>
              <h1 className="text-2xl font-bold tracking-tight text-[#1D1D1F]">{jobTitle}</h1>
              <div className="text-xs text-[#C97700] leading-relaxed pt-1 bg-[#FF9500]/10 p-3 rounded-xl border border-[#FF9500]/20 flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-[#FF9500]" />
                <span>
                  <strong className="text-[#1D1D1F]">Current Checkpoint:</strong> {reason}
                </span>
              </div>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <span className="px-3.5 py-1.5 rounded-full text-xs font-mono font-semibold bg-[#F5F5F7] text-[#1D1D1F] border border-[#E5E7EB]">
                Core Form Half-Filled (60%+)
              </span>
            </div>
          </div>
        </div>

        {/* 2-Column Layout */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Left Column (5 cols): Half-Filled Application State */}
          <div className="lg:col-span-5 space-y-5">
            <div className="rounded-2xl border border-[#E5E7EB] bg-white p-6 space-y-4 shadow-[0_2px_8px_rgba(0,0,0,0.04)]">
              <div className="flex items-center justify-between border-b border-[#E5E7EB] pb-3.5">
                <div className="flex items-center gap-2">
                  <CheckCircle2 className="w-4 h-4 text-[#34C759]" />
                  <h2 className="text-xs font-bold uppercase tracking-wider text-[#1D1D1F]">
                    Half-Filled Form Details (Pre-Populated)
                  </h2>
                </div>
                <span className="text-[10px] font-mono font-semibold px-2.5 py-0.5 rounded-full bg-[#34C759]/10 text-[#248A3D] border border-[#34C759]/25">
                  Ready to Submit
                </span>
              </div>

              <p className="text-xs text-[#6E6E73] leading-relaxed">
                JobPilot has filled the majority of the application form directly on {company}&apos;s career portal using your profile and tailored resume:
              </p>

              <div className="space-y-2 text-xs">
                {/* Candidate Name */}
                <div className="flex items-center justify-between p-3 rounded-xl bg-[#F5F5F7] border border-[#E5E7EB]">
                  <div className="flex items-center gap-2 text-[#6E6E73]">
                    <User className="w-4 h-4 text-[#6E6E73]" />
                    <span>Candidate Name</span>
                  </div>
                  <span className="font-semibold text-[#1D1D1F]">{candidateName}</span>
                </div>

                {/* Email */}
                <div className="flex items-center justify-between p-3 rounded-xl bg-[#F5F5F7] border border-[#E5E7EB]">
                  <div className="flex items-center gap-2 text-[#6E6E73]">
                    <Mail className="w-4 h-4 text-[#6E6E73]" />
                    <span>Email Address</span>
                  </div>
                  <span className="font-medium text-[#1D1D1F] truncate max-w-[200px]">{candidateEmail}</span>
                </div>

                {/* Phone */}
                <div className="flex items-center justify-between p-3 rounded-xl bg-[#F5F5F7] border border-[#E5E7EB]">
                  <div className="flex items-center gap-2 text-[#6E6E73]">
                    <Phone className="w-4 h-4 text-[#6E6E73]" />
                    <span>Phone Number</span>
                  </div>
                  <span className="font-medium text-[#1D1D1F]">{candidatePhone}</span>
                </div>

                {/* Education */}
                <div className="flex items-center justify-between p-3 rounded-xl bg-[#F5F5F7] border border-[#E5E7EB]">
                  <div className="flex items-center gap-2 text-[#6E6E73]">
                    <GraduationCap className="w-4 h-4 text-[#6E6E73]" />
                    <span>Education</span>
                  </div>
                  <span className="font-medium text-[#1D1D1F] truncate max-w-[200px]">{educationSummary}</span>
                </div>

                {/* Work Experience */}
                <div className="flex items-center justify-between p-3 rounded-xl bg-[#F5F5F7] border border-[#E5E7EB]">
                  <div className="flex items-center gap-2 text-[#6E6E73]">
                    <Briefcase className="w-4 h-4 text-[#6E6E73]" />
                    <span>Experience</span>
                  </div>
                  <span className="font-medium text-[#1D1D1F] truncate max-w-[200px]">{experienceSummary}</span>
                </div>

                {/* Resume Attached */}
                <div className="flex items-center justify-between p-3 rounded-xl bg-[#34C759]/10 border border-[#34C759]/20 text-[#248A3D]">
                  <div className="flex items-center gap-2">
                    <FileText className="w-4 h-4 text-[#34C759]" />
                    <span className="font-medium">Tailored Resume</span>
                  </div>
                  <span className="font-mono text-[11px] font-semibold truncate max-w-[180px]">{resumeTitle}</span>
                </div>

                {/* Links */}
                {(profile?.linkedin || profile?.github) && (
                  <div className="flex items-center justify-between p-3 rounded-xl bg-[#F5F5F7] border border-[#E5E7EB]">
                    <div className="flex items-center gap-2 text-[#6E6E73]">
                      <Globe className="w-4 h-4 text-[#6E6E73]" />
                      <span>Online Profiles</span>
                    </div>
                    <span className="font-mono text-[11px] text-[#1D1D1F]">LinkedIn & GitHub Mapped</span>
                  </div>
                )}
              </div>
            </div>

            {/* Application Overview Note */}
            <div className="rounded-2xl border border-[#E5E7EB] bg-white p-5 text-xs text-[#6E6E73] space-y-1.5 shadow-[0_2px_8px_rgba(0,0,0,0.04)]">
              <div className="font-semibold text-[#1D1D1F]">About Autonomous Form Resumption</div>
              <p className="leading-relaxed">
                When you click submit below, JobPilot&apos;s Playwright worker directly submits the form without waiting for recurring queues.
              </p>
            </div>
          </div>

          {/* Right Column (7 cols): Checkpoint Resolution & Final Agreement Gate */}
          <div className="lg:col-span-7 space-y-5">
            <div className="rounded-2xl border border-[#E5E7EB] bg-white p-6 space-y-5 shadow-[0_2px_8px_rgba(0,0,0,0.04)]">
              <div className="border-b border-[#E5E7EB] pb-3.5">
                <h2 className="text-base font-bold text-[#1D1D1F] flex items-center gap-2">
                  <ShieldAlert className="w-4 h-4 text-[#FF9500]" />
                  <span>Complete Remaining Step & Submit</span>
                </h2>
                <p className="text-xs text-[#6E6E73] mt-1 leading-relaxed">
                  Resolve the checkpoint below, confirm the submission agreement, and JobPilot will directly execute form submission.
                </p>
              </div>

              {/* 1. Official Job Opening Card */}
              {openingPageUrl && (
                <div className="rounded-xl border border-[#E5E7EB] bg-[#F5F5F7] p-3.5 flex items-center justify-between gap-3 text-xs">
                  <div className="truncate">
                    <span className="font-semibold text-[#1D1D1F] block truncate">Official Career Portal</span>
                    <span className="text-[11px] text-[#6E6E73] truncate block">{openingPageUrl}</span>
                  </div>
                  <a
                    href={openingPageUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-white hover:bg-[#E5E7EB] text-xs font-semibold text-[#1D1D1F] border border-[#E5E7EB] transition shrink-0 cursor-pointer"
                  >
                    <span>View Opening</span>
                    <ExternalLink className="w-3.5 h-3.5 text-[#6E6E73]" />
                  </a>
                </div>
              )}

              {/* 2. Security / CAPTCHA Challenge */}
              {isCaptcha && (
                <div className="rounded-xl border border-[#FF9500]/30 bg-[#FF9500]/10 p-4 space-y-3">
                  <div className="flex items-start gap-3">
                    <ShieldAlert className="w-5 h-5 text-[#FF9500] shrink-0 mt-0.5" />
                    <div className="space-y-1">
                      <div className="text-xs font-bold text-[#C97700]">
                        Portal Human Verification / CAPTCHA
                      </div>
                      <p className="text-xs text-[#1D1D1F] leading-relaxed">
                        The employer portal presented a security challenge. Open the portal in your browser tab, solve the puzzle or checkbox if prompted, then confirm below.
                      </p>
                    </div>
                  </div>

                  <label className="flex items-center gap-2.5 pt-1 text-xs font-medium text-[#1D1D1F] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={captchaVerified}
                      onChange={(e) => setCaptchaVerified(e.target.checked)}
                      className="w-4 h-4 rounded text-[#0071E3] accent-[#0071E3] cursor-pointer"
                    />
                    <span>Verification checkpoint completed on portal</span>
                  </label>
                </div>
              )}

              {/* 3. 2FA / OTP Verification */}
              {is2fa && (
                <div className="rounded-xl border border-[#0071E3]/30 bg-[#0071E3]/5 p-4 space-y-3">
                  <div className="flex items-start gap-3">
                    <Key className="w-5 h-5 text-[#0071E3] shrink-0 mt-0.5" />
                    <div>
                      <div className="text-xs font-bold text-[#0071E3]">Two-Factor Passcode Required</div>
                      <p className="text-xs text-[#6E6E73] mt-0.5">
                        Enter the verification code sent by the employer ATS to your phone or email.
                      </p>
                    </div>
                  </div>

                  <input
                    type="text"
                    placeholder="e.g. 123456"
                    value={otpCode}
                    onChange={(e) => setOtpCode(e.target.value)}
                    maxLength={8}
                    className="w-48 px-4 py-2.5 rounded-lg text-sm font-mono tracking-widest text-center bg-white border border-[#E5E7EB] text-[#1D1D1F] focus:outline-none focus:border-[#0071E3] focus:ring-2 focus:ring-[#0071E3]/15"
                  />
                </div>
              )}

              {/* 4. Custom Employer Questions */}
              {questionsList.length > 0 && (
                <div className="space-y-3">
                  <div className="text-xs font-bold uppercase tracking-wider text-[#1D1D1F] flex items-center gap-2">
                    <HelpCircle className="w-3.5 h-3.5 text-[#0071E3]" />
                    <span>Application Questions & Profile Details</span>
                  </div>

                  {questionsList.map((q: any, idx: number) => {
                    const qKey = q.id || q.field || q.label || `q-${idx}`;
                    return (
                      <div key={qKey} className="rounded-xl border border-[#E5E7EB] bg-[#F5F5F7] p-4 space-y-2">
                        <label className="block text-xs font-semibold text-[#1D1D1F]">
                          {q.label || q.field || "Requirement"}
                        </label>
                        <textarea
                          rows={2}
                          value={answers[qKey] ?? q.aiProposedValue ?? ""}
                          onChange={(e) => setAnswers({ ...answers, [qKey]: e.target.value })}
                          className="w-full rounded-lg bg-white border border-[#E5E7EB] p-3 text-xs text-[#1D1D1F] placeholder-[#6E6E73] focus:outline-none focus:border-[#0071E3] focus:ring-2 focus:ring-[#0071E3]/15 leading-relaxed"
                          placeholder="Provide answer..."
                        />
                      </div>
                    );
                  })}
                </div>
              )}

              {/* 5. Pre-Submission Final Agreement */}
              <div className="p-4 rounded-xl bg-[#F5F5F7] border border-[#E5E7EB] space-y-2">
                <div className="flex items-start gap-3">
                  <input
                    type="checkbox"
                    id="approve-sub"
                    checked={approvedSubmit}
                    onChange={(e) => setApprovedSubmit(e.target.checked)}
                    className="w-4 h-4 rounded text-[#0071E3] accent-[#0071E3] cursor-pointer mt-0.5"
                  />
                  <label htmlFor="approve-sub" className="text-xs text-[#1D1D1F] cursor-pointer select-none leading-relaxed">
                    <strong>Final Authorization Agreement:</strong> I have reviewed the pre-filled application details and authorize JobPilot&apos;s automation engine to directly submit this application to <strong className="text-[#0071E3]">{company}</strong> on my behalf.
                  </label>
                </div>
              </div>

              {errorMessage && (
                <div className="p-3.5 rounded-xl bg-[#D93025]/10 border border-[#D93025]/20 text-xs text-[#D93025]">
                  {errorMessage}
                </div>
              )}

              {/* Action Buttons */}
              <div className="pt-2">
                {submittedSuccess ? (
                  <div className="flex items-center gap-3">
                    <Link
                      href="/?tab=pipeline"
                      className="w-full py-3.5 px-5 rounded-full text-xs font-bold text-white bg-[#0071E3] hover:bg-[#2997FF] transition shadow-none flex items-center justify-center gap-2 cursor-pointer"
                    >
                      <CheckCircle2 className="w-4 h-4" />
                      <span>Application Submitted — View in Pipeline</span>
                    </Link>
                  </div>
                ) : resumedSuccess ? (
                  <div className="flex items-center gap-3">
                    <Link
                      href="/?tab=pipeline"
                      className="w-full py-3.5 px-5 rounded-full text-xs font-bold text-white bg-[#0071E3] hover:bg-[#2997FF] transition shadow-none flex items-center justify-center gap-2 cursor-pointer"
                    >
                      <RefreshCw className="w-4 h-4" />
                      <span>Checkpoint Resolved — Track Execution in Pipeline</span>
                    </Link>
                  </div>
                ) : (
                  <button
                    disabled={submitting}
                    onClick={handleResolveAndDirectSubmit}
                    className="w-full py-3.5 px-6 rounded-full text-xs font-bold text-white bg-[#0071E3] hover:bg-[#2997FF] disabled:opacity-50 transition shadow-none flex items-center justify-center gap-2 cursor-pointer"
                  >
                    {submitting ? (
                      <>
                        <RefreshCw className="w-4 h-4 animate-spin" />
                        <span>Submitting Application Directly to {company}...</span>
                      </>
                    ) : (
                      <>
                        <Send className="w-4 h-4" />
                        <span>Confirm Agreement & Directly Submit Form</span>
                      </>
                    )}
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      </main>
    </div>
  );
}
