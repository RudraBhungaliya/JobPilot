"use client";

import React, { useState, useEffect } from "react";
import { JobSearchLoop, UploadedResume } from "../lib/domain-types";
import {
  Activity,
  Plus,
  Compass,
  CheckCircle,
  FileText,
  ShieldCheck,
  Zap,
  RefreshCw,
  Clock,
  Trash,
  Globe,
  AlertTriangle,
} from "./icons";

interface JobSearchLoopsViewProps {
  resumes?: UploadedResume[];
  /** Changes when the server reports news about a loop. */
  news?: number;
  profile?: {
    fullName?: string;
    email?: string;
    phone?: string;
    institution?: string;
    highestDegree?: string;
    currentCompany?: string;
    currentTitle?: string;
    educations?: any[];
    experiences?: any[];
  };
  onNavigateToDiscovery?: (keywords: string[]) => void;
  onSelectLoop?: (loop: JobSearchLoop) => void;
  onOpenPreApplyModal?: () => void;
}

/** Says what happened to the jobs of a run, and why some were not queued. */
function queueSummary(data: { dispatchedCount: number; pipelineSync?: { autoApplyEnabled: boolean; remainingDailyQuota: number; skipped?: Array<{ code: string }> } }): string {
  const sync = data.pipelineSync;
  if (!sync) return "They could not be added to the queue. Please run the loop again.";
  if (!sync.autoApplyEnabled) return "Auto-apply is off for this loop, so they were only saved.";
  const parts = [`${data.dispatchedCount} added to the queue.`];
  const count = (code: string) => sync.skipped?.filter((job) => job.code === code).length ?? 0;
  if (count("UNTRUSTED_SOURCE") > 0) parts.push(`${count("UNTRUSTED_SOURCE")} can only be applied to on the employer's site.`);
  if (count("ALREADY_APPLIED") > 0) parts.push(`${count("ALREADY_APPLIED")} you had already applied to.`);
  if (count("LOW_MATCH") > 0) parts.push(`${count("LOW_MATCH")} matched too little and were only saved.`);
  if (count("JOB_CLOSED") > 0) parts.push(`${count("JOB_CLOSED")} had just closed.`);
  if (sync.remainingDailyQuota === 0) parts.push("Today's limit is reached.");
  return parts.join(" ");
}

export function JobSearchLoopsView({
  resumes = [],
  news = 0,
  profile,
  onNavigateToDiscovery,
  onSelectLoop,
  onOpenPreApplyModal,
}: JobSearchLoopsViewProps) {
  const activeResumes = resumes || [];
  const activeProfile = {
    fullName: profile?.fullName || "Candidate",
    email: profile?.email || "",
    phone: profile?.phone || "",
  };

  const [loops, setLoops] = useState<JobSearchLoop[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isCreating, setIsCreating] = useState(false);
  const [activeStep, setActiveStep] = useState<1 | 2 | 3 | 4 | 5>(1);
  const [runningLoopId, setRunningLoopId] = useState<string | null>(null);
  const [runResultToast, setRunResultToast] = useState<{ message: string; type: "success" | "error" } | null>(null);

  // Form state for creating a loop
  const [formData, setFormData] = useState({
    name: "",
    targetJobTitles: [] as string[],
    targetLocations: [] as string[],
    targetCountries: [] as string[],
    remotePreference: "HYBRID_OR_REMOTE",
    experienceLevel: "ENTRY_MID",
    employmentTypes: [] as string[],
    minimumCompensation: undefined as number | undefined,
    targetTiers: [] as string[],
    autoApplyEnabled: false,
    dailyApplicationLimit: 10,
    dailyDiscoveryLimit: 50,
    minimumMatchScore: 70,
    priorityStrategy: "RELEVANCE",
    resumeId: "",
    excludedCompanies: [] as string[],
    includedCompanies: [] as string[],
  });

  // The list arrives after the first render, so the default is chosen when it is needed.
  const selectedResume = activeResumes.find((r) => r.id === formData.resumeId) ?? activeResumes.find((r) => r.isDefault) ?? activeResumes[0];

  const [wizardError, setWizardError] = useState<string | null>(null);
  const [isLaunching, setIsLaunching] = useState(false);
  const [newTitleInput, setNewTitleInput] = useState("");
  const [newLocationInput, setNewLocationInput] = useState("");

  const fetchLoops = async () => {
    try {
      const res = await fetch("/api/v1/loops");
      const data = await res.json();
      if (data.success && Array.isArray(data.data)) {
        setLoops(data.data);
      }
    } catch (err) {
      console.error("Failed to fetch loops", err);
    } finally {
      setIsLoading(false);
    }
  };

  // Live updates arrive as news. The timer covers the time when the connection is down.
  useEffect(() => {
    void fetchLoops();
    const timer = setInterval(() => void fetchLoops(), 10_000);
    return () => clearInterval(timer);
  }, [news]);

  /** Text typed into a field counts even when it was not added with Enter. */
  const withPendingInput = () => {
    const include = (list: string[], text: string) => (text.trim() && !list.includes(text.trim()) ? [...list, text.trim()] : list);
    return {
      ...formData,
      name: formData.name.trim(),
      targetJobTitles: include(formData.targetJobTitles, newTitleInput),
      targetLocations: include(formData.targetLocations, newLocationInput),
    };
  };

  const missingSearchInfo = (data: typeof formData): string | null => {
    if (!data.name) return "Give the loop a name.";
    if (data.targetJobTitles.length === 0) return "Add at least one target job title.";
    if (!selectedResume) return "Upload a resume on the dashboard first. The loop needs a file to apply with.";
    return null;
  };

  const closeWizard = () => {
    setIsCreating(false);
    setWizardError(null);
  };

  const handleContinue = () => {
    if (activeStep === 1) {
      const data = withPendingInput();
      setFormData(data);
      setNewTitleInput("");
      setNewLocationInput("");
      const missing = missingSearchInfo(data);
      setWizardError(missing);
      if (missing) return;
    }
    setActiveStep((prev) => Math.min(5, prev + 1) as typeof activeStep);
  };

  /** Saves the loop and starts its first search. */
  const handleCreateLoop = async () => {
    const data = withPendingInput();
    const missing = missingSearchInfo(data);
    if (missing) {
      setActiveStep(1);
      setWizardError(missing);
      return;
    }
    setIsLaunching(true);
    setWizardError(null);
    try {
      const res = await fetch("/api/v1/loops", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...data, resumeId: selectedResume?.id }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success) {
        setWizardError(json.message || "The loop could not be saved. Please try again.");
        return;
      }
      closeWizard();
      setActiveStep(1);
      setFormData({ ...formData, name: "", targetJobTitles: [], targetLocations: [] });
      setNewTitleInput("");
      setNewLocationInput("");
      await fetchLoops();
      void handleRunLoop(json.data.id);
    } catch {
      setWizardError("The loop service is unavailable. Nothing was saved.");
    } finally {
      setIsLaunching(false);
    }
  };

  const handleToggleStatus = async (loop: JobSearchLoop) => {
    const nextStatus = loop.status === "ACTIVE" ? "PAUSED" : "ACTIVE";
    try {
      const res = await fetch(`/api/v1/loops/${loop.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: nextStatus }),
      });
      if (res.ok) {
        setLoops((prev) =>
          prev.map((l) => (l.id === loop.id ? { ...l, status: nextStatus } : l))
        );
        return;
      }
    } catch {
      // Told below.
    }
    setRunResultToast({ message: "The loop could not be changed. Please try again.", type: "error" });
  };

  const handleToggleAutoApply = async (loop: JobSearchLoop) => {
    const autoApplyEnabled = !loop.autoApplyEnabled;
    const res = await fetch(`/api/v1/loops/${loop.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ autoApplyEnabled }),
    }).catch(() => null);
    if (res?.ok) setLoops((prev) => prev.map((item) => (item.id === loop.id ? { ...item, autoApplyEnabled } : item)));
    else setRunResultToast({ message: "Auto-apply could not be changed. Please try again.", type: "error" });
  };

  const handleRunLoop = async (loopId: string) => {
    setRunningLoopId(loopId);
    setRunResultToast(null);
    try {
      const res = await fetch(`/api/v1/loops/${loopId}/run`, { method: "POST" });
      const data = await res.json();
      if (data.success) {
        setRunResultToast({
          message: data.discoveredCount === 0
            ? "The search finished, but no open job fits your profile right now. Try a broader title or more locations."
            : `Found ${data.discoveredCount} jobs that fit your profile, ${data.newlyPersistedCount} of them new. ${queueSummary(data)}`,
          type: "success",
        });
        await fetchLoops();
      } else {
        setRunResultToast({
          message: data.message || "The search could not be run. Please try again.",
          type: "error",
        });
      }
    } catch {
      setRunResultToast({ message: "JobPilot did not answer. The search may still be running, so check again in a minute.", type: "error" });
    } finally {
      setRunningLoopId(null);
      setTimeout(() => setRunResultToast(null), 10_000);
    }
  };

  const handleDeleteLoop = async (loopId: string) => {
    try {
      const res = await fetch(`/api/v1/loops/${loopId}`, { method: "DELETE" });
      if (res.ok) {
        setLoops((prev) => prev.filter((l) => l.id !== loopId));
        return;
      }
    } catch {
      // Told below.
    }
    setRunResultToast({ message: "The loop could not be deleted. Please try again.", type: "error" });
  };

  const handleAddTitle = () => {
    if (newTitleInput.trim() && !formData.targetJobTitles.includes(newTitleInput.trim())) {
      setFormData({
        ...formData,
        targetJobTitles: [...formData.targetJobTitles, newTitleInput.trim()],
      });
      setNewTitleInput("");
    }
  };

  const handleRemoveTitle = (title: string) => {
    setFormData({
      ...formData,
      targetJobTitles: formData.targetJobTitles.filter((t) => t !== title),
    });
  };

  const handleAddLocation = () => {
    if (newLocationInput.trim() && !formData.targetLocations.includes(newLocationInput.trim())) {
      setFormData({
        ...formData,
        targetLocations: [...formData.targetLocations, newLocationInput.trim()],
      });
      setNewLocationInput("");
    }
  };

  const handleRemoveLocation = (loc: string) => {
    setFormData({
      ...formData,
      targetLocations: formData.targetLocations.filter((l) => l !== loc),
    });
  };

  return (
    <div className="flex flex-1 flex-col gap-6 p-4 sm:p-6 max-w-7xl w-full mx-auto">
      {/* Top Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 border-b border-[#E5E7EB] pb-5">
        <div>
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-full bg-[#0071E3]/10 text-[#0071E3]">
              <Activity size={17} />
            </div>
            <h1 className="text-xl font-bold tracking-tight text-[#1D1D1F]">
              Search loops
            </h1>
          </div>
          <p className="text-xs text-[#6E6E73] mt-1 leading-relaxed">
            A search loop looks for new openings that fit your profile, again and again. It can also add the best ones to your queue.
          </p>
        </div>

        <button
          onClick={() => setIsCreating(true)}
          className="flex items-center gap-2 rounded-full bg-[#0071E3] px-5 py-2.5 text-xs font-semibold text-white hover:bg-[#2997FF] transition cursor-pointer self-start sm:self-auto shadow-sm"
        >
          <Plus size={15} />
          <span>Create New Loop</span>
        </button>
      </div>

      {/* Toast Notification */}
      {runResultToast && (
        <div
          className={`flex items-center justify-between rounded-2xl border p-4 text-xs font-medium transition-all ${
            runResultToast.type === "success"
              ? "border-[#34C759]/30 bg-[#34C759]/10 text-[#248A3D]"
              : "border-[#D93025]/30 bg-[#D93025]/10 text-[#D93025]"
          }`}
        >
          <div className="flex items-center gap-2">
            <CheckCircle size={16} />
            <span>{runResultToast.message}</span>
          </div>
          <button onClick={() => setRunResultToast(null)} className="text-[#6E6E73] hover:text-[#1D1D1F] cursor-pointer">
            ✕
          </button>
        </div>
      )}

      {/* CREATE NEW LOOP MODAL / STEPPER */}
      {isCreating && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 backdrop-blur-sm p-4 overflow-y-auto">
          <div className="relative w-full max-w-2xl rounded-2xl border border-[#E5E7EB] bg-white shadow-2xl p-6 space-y-6 text-[#1D1D1F]">
            {/* Stepper Header */}
            <div className="flex items-center justify-between border-b border-[#E5E7EB] pb-4">
              <div>
                <h3 className="text-base font-semibold text-[#1D1D1F]">Create a search loop</h3>
                <p className="text-xs text-[#6E6E73] mt-0.5">
                  Step {activeStep} of 5 &middot;{" "}
                  {activeStep === 1 && "Search & Target Information"}
                  {activeStep === 2 && "CV / Candidate Profile Selection"}
                  {activeStep === 3 && "Preferences & Rate Limits"}
                  {activeStep === 4 && "Review & Verification"}
                  {activeStep === 5 && "Activate Campaign"}
                </p>
              </div>
              <button
                onClick={closeWizard}
                aria-label="Close"
                className="rounded-full p-2 text-[#6E6E73] hover:bg-[#F5F5F7] hover:text-[#1D1D1F] transition cursor-pointer"
              >
                ✕
              </button>
            </div>

            {/* Stepper Progress Bar */}
            <div className="grid grid-cols-5 gap-2">
              {[1, 2, 3, 4, 5].map((step) => (
                <div
                  key={step}
                  className={`h-1.5 rounded-full transition-all ${
                    activeStep >= step ? "bg-[#0071E3]" : "bg-[#E5E7EB]"
                  }`}
                />
              ))}
            </div>

            {/* STEP 1: Search Information */}
            {activeStep === 1 && (
              <div className="space-y-4 text-xs">
                <div>
                  <label className="text-[#1D1D1F] block mb-1.5 font-medium">Campaign / Loop Name *</label>
                  <input
                    type="text"
                    value={formData.name}
                    onChange={(e) => setFormData({ ...formData, name: e.target.value })}
                    className="w-full rounded-lg border border-[#E5E7EB] bg-white p-3 text-[#1D1D1F] focus:border-[#0071E3] focus:ring-2 focus:ring-[#0071E3]/15 outline-none transition"
                    placeholder="e.g. SDE Intern - India"
                  />
                </div>

                <div>
                  <label className="text-[#1D1D1F] block mb-1.5 font-medium">Target Job Titles * (press Enter to add another)</label>
                  <div className="flex gap-2 mb-2">
                    <input
                      type="text"
                      value={newTitleInput}
                      onChange={(e) => setNewTitleInput(e.target.value)}
                      onKeyDown={(e) => e.key === "Enter" && (e.preventDefault(), handleAddTitle())}
                      className="flex-1 rounded-lg border border-[#E5E7EB] bg-white p-2.5 text-[#1D1D1F] focus:border-[#0071E3] focus:ring-2 focus:ring-[#0071E3]/15 outline-none text-xs transition"
                      placeholder="e.g. Software Engineer Intern"
                    />
                    <button
                      type="button"
                      onClick={handleAddTitle}
                      className="rounded-lg bg-[#F5F5F7] px-4 py-2 text-[#1D1D1F] hover:bg-[#E5E7EB] font-medium border border-[#E5E7EB] transition cursor-pointer"
                    >
                      Add
                    </button>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {formData.targetJobTitles.map((t, idx) => (
                      <span
                        key={idx}
                        className="inline-flex items-center gap-1.5 rounded-full bg-[#0071E3]/10 px-3 py-1 text-[#0071E3] border border-[#0071E3]/20 font-medium"
                      >
                        <span>{t}</span>
                        <button onClick={() => handleRemoveTitle(t)} className="text-[#0071E3] hover:text-[#0066CC] font-bold">
                          ×
                        </button>
                      </span>
                    ))}
                  </div>
                </div>

                <div>
                  <label className="text-[#1D1D1F] block mb-1.5 font-medium">Target Locations (India & Tech Hubs)</label>
                  <div className="flex gap-2 mb-2">
                    <input
                      type="text"
                      value={newLocationInput}
                      onChange={(e) => setNewLocationInput(e.target.value)}
                      onKeyDown={(e) => e.key === "Enter" && (e.preventDefault(), handleAddLocation())}
                      className="flex-1 rounded-lg border border-[#E5E7EB] bg-white p-2.5 text-[#1D1D1F] focus:border-[#0071E3] focus:ring-2 focus:ring-[#0071E3]/15 outline-none text-xs transition"
                      placeholder="e.g. Bengaluru, Karnataka"
                    />
                    <button
                      type="button"
                      onClick={handleAddLocation}
                      className="rounded-lg bg-[#F5F5F7] px-4 py-2 text-[#1D1D1F] hover:bg-[#E5E7EB] font-medium border border-[#E5E7EB] transition cursor-pointer"
                    >
                      Add
                    </button>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {formData.targetLocations.map((l, idx) => (
                      <span
                        key={idx}
                        className="inline-flex items-center gap-1.5 rounded-full bg-[#F5F5F7] px-3 py-1 text-[#1D1D1F] border border-[#E5E7EB] font-medium"
                      >
                        <span>{l}</span>
                        <button onClick={() => handleRemoveLocation(l)} className="text-[#6E6E73] hover:text-[#1D1D1F]">
                          ×
                        </button>
                      </span>
                    ))}
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <label className="text-[#1D1D1F] block mb-1.5 font-medium">Remote Work Policy</label>
                    <select
                      value={formData.remotePreference}
                      onChange={(e) => setFormData({ ...formData, remotePreference: e.target.value })}
                      className="w-full rounded-lg border border-[#E5E7EB] bg-white p-2.5 text-[#1D1D1F] focus:border-[#0071E3] focus:ring-2 focus:ring-[#0071E3]/15 outline-none transition"
                    >
                      <option value="HYBRID_OR_REMOTE">Hybrid or Remote</option>
                      <option value="REMOTE_ONLY">Remote Only (India / Global)</option>
                      <option value="ONSITE_HYBRID">On-site / Hybrid</option>
                    </select>
                  </div>

                  <div>
                    <label className="text-[#1D1D1F] block mb-1.5 font-medium">Experience Level</label>
                    <select
                      value={formData.experienceLevel}
                      onChange={(e) => setFormData({ ...formData, experienceLevel: e.target.value })}
                      className="w-full rounded-lg border border-[#E5E7EB] bg-white p-2.5 text-[#1D1D1F] focus:border-[#0071E3] focus:ring-2 focus:ring-[#0071E3]/15 outline-none transition"
                    >
                      <option value="ENTRY_MID">Intern to Mid-Level (0-4 yrs)</option>
                      <option value="SENIOR_STAFF">Senior to Staff (5-10 yrs)</option>
                      <option value="LEAD_PRINCIPAL">Lead to Principal (10+ yrs)</option>
                    </select>
                  </div>
                </div>

                <div className="rounded-xl border border-[#E5E7EB] bg-[#F5F5F7] p-3 text-[11px] text-[#1D1D1F] flex items-center gap-2.5">
                  <Globe size={16} className="text-[#0071E3] shrink-0" />
                  <span>
                    <strong>Review source eligibility:</strong> Location and work authorization details depend on job source data and should be verified before applying.
                  </span>
                </div>
              </div>
            )}

            {/* STEP 2: Resume / Candidate Profile Selection */}
            {activeStep === 2 && (
              <div className="space-y-4 text-xs">
                <label className="text-[#1D1D1F] block font-medium">Select Master CV to attach to this loop:</label>
                <div className="space-y-2.5">
                  {activeResumes.map((res) => (
                    <div
                      key={res.id}
                      onClick={() => setFormData({ ...formData, resumeId: res.id })}
                      className={`flex items-center justify-between rounded-xl border p-3.5 cursor-pointer transition-all ${
                        selectedResume?.id === res.id
                          ? "border-[#0071E3] bg-[#0071E3]/5 ring-1 ring-[#0071E3]/30"
                          : "border-[#E5E7EB] bg-white hover:border-[#D1D5DB]"
                      }`}
                    >
                      <div className="flex items-center gap-3">
                        <FileText size={18} className="text-[#0071E3]" />
                        <div>
                          <h4 className="font-semibold text-[#1D1D1F]">{res.name}</h4>
                          <span className="text-[11px] text-[#6E6E73]">
                            Uploaded {new Date(res.updatedAt).toLocaleDateString()}
                          </span>
                        </div>
                      </div>
                      <div className="flex items-center gap-2">
                        <input
                          type="radio"
                          checked={selectedResume?.id === res.id}
                          onChange={() => setFormData({ ...formData, resumeId: res.id })}
                          className="accent-[#0071E3]"
                        />
                      </div>
                    </div>
                  ))}
                </div>

                {/* Candidate Profile & ATS Autofill Vault Status */}
                <div className="rounded-xl border border-[#E5E7EB] bg-[#F5F5F7] p-4 space-y-3">
                  <div className="flex items-center justify-between border-b border-[#E5E7EB] pb-2">
                    <div className="flex items-center gap-2">
                      <ShieldCheck size={16} className="text-[#34C759]" />
                      <span className="font-semibold text-[#1D1D1F]">Candidate Vault Completeness</span>
                    </div>
                    {((profile?.institution || (profile?.educations && profile.educations.length > 0)) &&
                      (profile?.currentCompany || (profile?.experiences && profile.experiences.length > 0))) ? (
                      <span className="text-[10px] font-mono text-[#248A3D] bg-[#34C759]/10 px-2.5 py-0.5 rounded-full border border-[#34C759]/20 font-semibold">
                        ✓ 100% Loop Ready (No Checkpoints)
                      </span>
                    ) : (
                      <button
                        type="button"
                        onClick={onOpenPreApplyModal}
                        className="text-[10px] font-medium text-[#C97700] bg-[#FF9500]/10 hover:bg-[#FF9500]/20 px-2.5 py-0.5 rounded-full border border-[#FF9500]/30 transition cursor-pointer"
                      >
                        ⚠️ Action Required: Complete Vault
                      </button>
                    )}
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-[11px]">
                    <div className="rounded-lg bg-white p-2.5 border border-[#E5E7EB]">
                      <span className="text-[#6E6E73] block text-[10px] uppercase font-mono">Candidate Identity</span>
                      <strong className="text-[#1D1D1F] block truncate">{activeProfile.fullName}</strong>
                      <span className="text-[#6E6E73] text-[10px]">{activeProfile.email}</span>
                    </div>

                    <div className="rounded-lg bg-white p-2.5 border border-[#E5E7EB]">
                      <span className="text-[#6E6E73] block text-[10px] uppercase font-mono">Education History</span>
                      {profile?.institution || (profile?.educations && profile.educations.length > 0) ? (
                        <>
                          <strong className="text-[#248A3D] block truncate">
                            {profile.institution || profile.educations?.[0]?.institution}
                          </strong>
                          <span className="text-[#6E6E73] text-[10px] truncate block">
                            {profile.highestDegree || profile.educations?.[0]?.degree || "B.Tech / Degree"}
                          </span>
                        </>
                      ) : (
                        <span className="text-[#C97700] font-medium">Missing — Required before applying</span>
                      )}
                    </div>

                    <div className="rounded-lg bg-white p-2.5 border border-[#E5E7EB]">
                      <span className="text-[#6E6E73] block text-[10px] uppercase font-mono">Work Experience</span>
                      {profile?.currentCompany || (profile?.experiences && profile.experiences.length > 0) ? (
                        <>
                          <strong className="text-[#248A3D] block truncate">
                            {profile.currentCompany || profile.experiences?.[0]?.company}
                          </strong>
                          <span className="text-[#6E6E73] text-[10px] truncate block">
                            {profile.currentTitle || profile.experiences?.[0]?.title || "Software Engineer"}
                          </span>
                        </>
                      ) : (
                        <span className="text-[#C97700] font-medium">Missing — Required before applying</span>
                      )}
                    </div>

                    <div className="rounded-lg bg-white p-2.5 border border-[#E5E7EB] flex flex-col justify-between">
                      <span className="text-[#6E6E73] block text-[10px] uppercase font-mono">Loop Autonomy</span>
                      <p className="text-[10px] text-[#6E6E73]">
                        Zero checkpoint interruptions: all ATS employer fields resolve automatically from this vault.
                      </p>
                    </div>
                  </div>

                  {onOpenPreApplyModal && (
                    <div className="pt-1 flex justify-end">
                      <button
                        type="button"
                        onClick={onOpenPreApplyModal}
                        className="text-[11px] text-[#0071E3] hover:text-[#0066CC] font-medium underline inline-flex items-center gap-1 cursor-pointer"
                      >
                        Edit or Update Candidate Vault Details ↗
                      </button>
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* STEP 3: Preferences & Rate Limits */}
            {activeStep === 3 && (
              <div className="space-y-4 text-xs">
                <div className="grid grid-cols-2 gap-4">
                  <div className="rounded-xl border border-[#E5E7EB] bg-[#F5F5F7] p-4 space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="font-semibold text-[#1D1D1F]">Daily Apply Limit</span>
                      <span className="font-mono text-[#0071E3] font-bold">{formData.dailyApplicationLimit} / day</span>
                    </div>
                    <input
                      type="range"
                      min="1"
                      max="10"
                      value={formData.dailyApplicationLimit}
                      onChange={(e) => setFormData({ ...formData, dailyApplicationLimit: Number(e.target.value) })}
                      className="w-full accent-[#0071E3]"
                    />
                    <span className="text-[10px] text-[#6E6E73]">Target applications per day</span>
                  </div>

                  <div className="rounded-xl border border-[#E5E7EB] bg-[#F5F5F7] p-4 space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="font-semibold text-[#1D1D1F]">Daily Discovery Cap</span>
                      <span className="font-mono text-[#0071E3] font-bold">{formData.dailyDiscoveryLimit} jobs</span>
                    </div>
                    <input
                      type="range"
                      min="20"
                      max="150"
                      step="10"
                      value={formData.dailyDiscoveryLimit}
                      onChange={(e) => setFormData({ ...formData, dailyDiscoveryLimit: Number(e.target.value) })}
                      className="w-full accent-[#0071E3]"
                    />
                    <span className="text-[10px] text-[#6E6E73]">Scraped from Greenhouse, Lever, Ashby</span>
                  </div>
                </div>

                <div className="rounded-xl border border-[#E5E7EB] bg-[#F5F5F7] p-4 space-y-2">
                  <div className="flex items-center justify-between">
                    <label htmlFor="minimum-match" className="font-semibold text-[#1D1D1F]">Minimum Match Score</label>
                    <span className="font-mono text-[#0071E3] font-bold">{formData.minimumMatchScore}%</span>
                  </div>
                  <input
                    id="minimum-match"
                    type="range"
                    min="70"
                    max="95"
                    step="5"
                    value={formData.minimumMatchScore}
                    onChange={(e) => setFormData({ ...formData, minimumMatchScore: Number(e.target.value) })}
                    className="w-full accent-[#0071E3]"
                  />
                  <span className="text-[10px] text-[#6E6E73]">Only jobs that match your profile at least this well enter the queue</span>
                </div>

                <div className="space-y-2.5 pt-2">
                  <label className="flex items-center justify-between rounded-xl border border-[#E5E7EB] bg-[#F5F5F7] p-3.5 cursor-pointer">
                    <div>
                      <span className="font-semibold text-[#1D1D1F] block">Add matches to the queue</span>
                      <span className="text-[11px] text-[#6E6E73]">
                        Add matching jobs to the application queue. You approve each one before it is sent.
                      </span>
                    </div>
                    <input
                      type="checkbox"
                      checked={formData.autoApplyEnabled}
                      onChange={(e) => setFormData({ ...formData, autoApplyEnabled: e.target.checked })}
                      className="h-4 w-4 rounded accent-[#0071E3]"
                    />
                  </label>
                </div>
              </div>
            )}

            {/* STEP 4: Review */}
            {activeStep === 4 && (
              <div className="space-y-4 text-xs">
                <div className="rounded-xl border border-[#E5E7EB] bg-[#F5F5F7] p-4 space-y-3">
                  <h4 className="font-semibold text-[#1D1D1F] text-sm">{formData.name}</h4>
                  <div className="grid grid-cols-2 gap-3 text-[11px] border-t border-[#E5E7EB] pt-3">
                    <div>
                      <span className="text-[#6E6E73] block font-mono">TARGET TITLES</span>
                      <span className="text-[#1D1D1F] font-medium">{formData.targetJobTitles.join(", ")}</span>
                    </div>
                    <div>
                      <span className="text-[#6E6E73] block font-mono">LOCATIONS</span>
                      <span className="text-[#1D1D1F] font-medium">{formData.targetLocations.join(", ") || "Any location"}</span>
                    </div>
                    <div>
                      <span className="text-[#6E6E73] block font-mono">ATTACHED CV</span>
                      <span className="text-[#1D1D1F] font-medium">
                        {selectedResume?.name || "No resume uploaded"}
                      </span>
                    </div>
                    <div>
                      <span className="text-[#6E6E73] block font-mono">AUTOMATION QUOTA</span>
                      <span className="text-[#0071E3] font-medium">
                        {formData.dailyApplicationLimit} applies / day &middot; {formData.dailyDiscoveryLimit} discoveries
                      </span>
                    </div>
                  </div>
                </div>

                <div className="rounded-xl border border-[#E5E7EB] bg-[#F5F5F7] p-3.5 text-xs text-[#1D1D1F] flex items-center gap-2.5">
                  <AlertTriangle size={16} className="text-[#FF9500] shrink-0" />
                  <span>
                    {formData.autoApplyEnabled ? "Every run, daily or started by you, adds matching jobs to your queue. Nothing is sent before you approve it." : "Matching jobs are only saved. You choose which ones to apply to."}
                  </span>
                </div>
              </div>
            )}

            {/* STEP 5: Activate */}
            {activeStep === 5 && (
              <div className="space-y-4 text-center py-4">
                <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-[#0071E3]/10 text-[#0071E3]">
                  <Zap size={24} />
                </div>
                <div>
                  <h3 className="text-base font-semibold text-[#1D1D1F]">Start the search loop</h3>
                  <p className="text-xs text-[#6E6E73] max-w-md mx-auto mt-1">
                    The first search starts right away, then the loop runs once a day. It saves only open jobs that fit your profile.
                  </p>
                </div>
              </div>
            )}

            {wizardError && (
              <p role="alert" className="flex items-center gap-2 rounded-xl border border-[#D93025]/30 bg-[#D93025]/10 p-3 text-xs font-medium text-[#D93025]">
                <AlertTriangle size={16} className="shrink-0" />
                <span>{wizardError}</span>
              </p>
            )}

            {/* Stepper Navigation Buttons */}
            <div className="flex items-center justify-between border-t border-[#E5E7EB] pt-4">
              <button
                type="button"
                onClick={() => { setWizardError(null); setActiveStep((prev) => Math.max(1, prev - 1) as typeof activeStep); }}
                disabled={activeStep === 1 || isLaunching}
                className="rounded-full bg-[#F5F5F7] px-5 py-2.5 text-xs font-semibold text-[#1D1D1F] hover:bg-[#E5E7EB] disabled:opacity-40 border border-[#E5E7EB] transition cursor-pointer"
              >
                Back
              </button>

              {activeStep < 5 ? (
                <button
                  type="button"
                  onClick={handleContinue}
                  className="rounded-full bg-[#0071E3] px-6 py-2.5 text-xs font-semibold text-white hover:bg-[#2997FF] transition cursor-pointer shadow-sm"
                >
                  Continue
                </button>
              ) : (
                <button
                  type="button"
                  onClick={handleCreateLoop}
                  disabled={isLaunching}
                  className="disabled:opacity-50 rounded-full bg-[#0071E3] px-6 py-2.5 text-xs font-semibold text-white hover:bg-[#2997FF] transition cursor-pointer shadow-sm"
                >
                  {isLaunching ? "Launching..." : "Confirm & Launch Loop"}
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* LOOPS LIST VIEW */}
      {isLoading ? (
        <div className="flex h-64 items-center justify-center">
          <RefreshCw size={24} className="animate-spin text-[#0071E3]" />
        </div>
      ) : loops.length === 0 ? (
        <div className="flex flex-col items-center justify-center rounded-2xl border border-[#E5E7EB] bg-white p-12 text-center space-y-4 shadow-[0_2px_8px_rgba(0,0,0,0.04)]">
          <div className="flex h-12 w-12 items-center justify-center rounded-full bg-[#0071E3]/10 text-[#0071E3]">
            <Compass size={24} />
          </div>
          <div>
            <h3 className="text-base font-semibold text-[#1D1D1F]">No Job Search Loops Active</h3>
            <p className="text-xs text-[#6E6E73] max-w-sm mt-1">
              Create your first search loop to find new openings without searching yourself.
            </p>
          </div>
          <button
            onClick={() => setIsCreating(true)}
            className="flex items-center gap-2 rounded-full bg-[#0071E3] px-5 py-2.5 text-xs font-semibold text-white hover:bg-[#2997FF] transition cursor-pointer shadow-sm"
          >
            <Plus size={15} />
            <span>Create First Search Loop</span>
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
          {loops.map((loop) => (
            <div
              key={loop.id}
              className="rounded-2xl border border-[#E5E7EB] bg-white p-5 shadow-[0_2px_8px_rgba(0,0,0,0.04)] space-y-4 flex flex-col justify-between hover:border-[#0071E3]/40 transition"
            >
              <div className="space-y-3">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <h3 className="text-base font-semibold text-[#1D1D1F] leading-snug">{loop.name}</h3>
                    <span className="text-[11px] text-[#6E6E73] flex items-center gap-1.5 mt-0.5">
                      <Clock size={12} className="text-[#6E6E73]" />
                      <span>
                        Created {new Date(loop.createdAt).toLocaleDateString()} &middot;{" "}
                        {loop.lastRunAt ? `Last run ${new Date(loop.lastRunAt).toLocaleTimeString()}` : "Not run yet"}
                      </span>
                    </span>
                  </div>

                  <span
                    className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold border ${
                      loop.status === "ACTIVE"
                        ? "bg-[#34C759]/10 text-[#248A3D] border-[#34C759]/25"
                        : "bg-[#FF9500]/10 text-[#C97700] border-[#FF9500]/25"
                    }`}
                  >
                    {loop.status}
                  </span>
                </div>

                {/* Target Titles & Locations Badges */}
                <div className="space-y-2 text-xs">
                  <div className="flex flex-wrap gap-1.5">
                    {loop.targetJobTitles.map((t, idx) => (
                      <span
                        key={idx}
                        className="rounded-full bg-[#F5F5F7] px-3 py-1 text-[11px] text-[#1D1D1F] font-medium border border-[#E5E7EB]"
                      >
                        {t}
                      </span>
                    ))}
                  </div>

                  <div className="flex flex-wrap gap-1 text-[11px] text-[#6E6E73]">
                    <span className="text-[#1D1D1F] font-medium">Locations:</span>
                    <span>{loop.targetLocations.join(", ") || "Any location"}</span>
                  </div>
                </div>

                <label className="flex cursor-pointer items-center justify-between text-xs text-[#1D1D1F]">
                  <span>Auto-apply: add matching jobs to the queue</span>
                  <input type="checkbox" checked={loop.autoApplyEnabled} onChange={() => handleToggleAutoApply(loop)} className="h-4 w-4 accent-[#0071E3]" />
                </label>

                {/* Real-time Computed Metrics Grid */}
                <div className="grid grid-cols-4 gap-2 pt-2 border-t border-[#E5E7EB] text-center">
                  <div className="rounded-xl bg-[#F5F5F7] p-2.5 border border-[#E5E7EB]">
                    <span className="font-mono text-sm font-bold text-[#1D1D1F]">
                      {loop.realtimeStats?.appliedCount ?? 0}
                    </span>
                    <span className="block text-[10px] text-[#6E6E73] uppercase mt-0.5 font-medium">Applied</span>
                  </div>
                  <div className="rounded-xl bg-[#F5F5F7] p-2.5 border border-[#E5E7EB]">
                    <span className="font-mono text-sm font-bold text-[#0071E3]">
                      {loop.discoveredCount}
                    </span>
                    <span className="block text-[10px] text-[#6E6E73] uppercase mt-0.5 font-medium">Found</span>
                  </div>
                  <div className="rounded-xl bg-[#F5F5F7] p-2.5 border border-[#E5E7EB]">
                    <span className="font-mono text-sm font-bold text-[#C97700]">
                      {loop.realtimeStats?.waitingUserCount ?? 0}
                    </span>
                    <span className="block text-[10px] text-[#6E6E73] uppercase mt-0.5 font-medium">Review Gate</span>
                  </div>
                  <div className="rounded-xl bg-[#F5F5F7] p-2.5 border border-[#E5E7EB]">
                    <span className="font-mono text-sm font-bold text-[#248A3D]">
                      {loop.realtimeStats?.interviewCount ?? loop.interviewCount}
                    </span>
                    <span className="block text-[10px] text-[#6E6E73] uppercase mt-0.5 font-medium">Interviews</span>
                  </div>
                </div>
              </div>

              {/* Action Buttons */}
              <div className="flex items-center justify-between pt-3 border-t border-[#E5E7EB] text-xs">
                <div className="flex items-center gap-2">
                  <button
                    onClick={() => handleRunLoop(loop.id)}
                    disabled={runningLoopId === loop.id}
                    className="flex items-center gap-1.5 rounded-full bg-[#0071E3]/10 border border-[#0071E3]/25 px-4 py-1.5 font-semibold text-[#0071E3] hover:bg-[#0071E3]/20 transition-all disabled:opacity-50 cursor-pointer"
                  >
                    {runningLoopId === loop.id ? (
                      <>
                        <RefreshCw size={13} className="animate-spin text-[#0071E3]" />
                        <span>Running Loop...</span>
                      </>
                    ) : (
                      <>
                        <Zap size={13} />
                        <span>Run Loop Now</span>
                      </>
                    )}
                  </button>

                  <button
                    onClick={() => handleToggleStatus(loop)}
                    className="rounded-full bg-[#F5F5F7] px-4 py-1.5 text-[#1D1D1F] hover:bg-[#E5E7EB] border border-[#E5E7EB] font-medium transition cursor-pointer"
                  >
                    {loop.status === "ACTIVE" ? "Pause" : "Resume"}
                  </button>
                </div>

                <button
                  onClick={() => handleDeleteLoop(loop.id)}
                  className="p-2 text-[#6E6E73] hover:text-[#D93025] hover:bg-[#D93025]/10 rounded-full transition cursor-pointer"
                  title="Delete Loop"
                >
                  <Trash size={15} />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export default JobSearchLoopsView;
