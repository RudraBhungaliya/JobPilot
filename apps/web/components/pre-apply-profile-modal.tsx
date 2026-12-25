"use client";

import React, { useState } from "react";
import {
  GraduationCap,
  Briefcase,
  User,
  AlertCircle,
  X,
  ArrowRight,
  ShieldCheck,
  Building,
  Layers,
} from "lucide-react";

import { graduationDate, historyEntry } from "@/lib/history-entry";

export interface PreApplyProfileData {
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
  city: string;
  country: string;
  // Education
  institution: string;
  highestDegree: string;
  fieldOfStudy: string;
  graduationYear: string;
  // Experience
  currentTitle: string;
  currentCompany: string;
  yearsOfExperience: number | null;
  experienceDescription: string;
  // Skills & Links
  skills: string[];
  linkedin: string;
  github: string;
  portfolio: string;
  // Preferences
  workMode: "REMOTE" | "HYBRID" | "ONSITE" | null;
  noticePeriodDays: number | null;
  workAuthorization: string;
  sponsorshipRequired: boolean | null;
}

interface PreApplyProfileModalProps {
  isOpen: boolean;
  onClose: () => void;
  profile: any;
  targetJob?: {
    id?: string;
    title: string;
    company: string;
    location?: string;
    atsProvider?: string;
  } | null;
  onConfirmApply: (updatedProfile: PreApplyProfileData) => Promise<void>;
}

function buildInitialProfileData(profile: any): PreApplyProfileData {
  const firstEdu = Array.isArray(profile?.educations) && profile.educations.length > 0
    ? profile.educations[0]
    : null;
  const firstExp = Array.isArray(profile?.experiences) && profile.experiences.length > 0
    ? profile.experiences[0]
    : null;

  const skillsList = Array.isArray(profile?.skills)
    ? profile.skills.map((s: any) => (typeof s === "string" ? s : s.name)).filter(Boolean)
    : [];

  return {
    firstName: profile?.firstName || "",
    lastName: profile?.lastName || "",
    email: profile?.email || "",
    phone: profile?.phone || "",
    city: profile?.city || "",
    country: profile?.country || "",
    institution: firstEdu?.institution || profile?.institution || "",
    highestDegree: firstEdu?.degree || profile?.highestDegree || "",
    fieldOfStudy: firstEdu?.fieldOfStudy || profile?.fieldOfStudy || "",
    graduationYear: profile?.graduationYear || "",
    currentTitle: firstExp?.title || profile?.currentTitle || "",
    currentCompany: firstExp?.company || profile?.currentCompany || "",
    yearsOfExperience: typeof profile?.yearsOfExperience === "number" ? profile.yearsOfExperience : null,
    experienceDescription: firstExp?.description || profile?.experienceDescription || "",
    skills: skillsList,
    linkedin: profile?.linkedin || "",
    github: profile?.github || "",
    portfolio: profile?.portfolio || "",
    workMode: profile?.workMode ?? null,
    noticePeriodDays: profile?.noticePeriodDays ?? null,
    workAuthorization: profile?.workAuthorization || "",
    sponsorshipRequired: profile?.sponsorshipRequired ?? null,
  };
}

export function PreApplyProfileModal(props: PreApplyProfileModalProps) {
  // Mounting on open also resets the form to the current profile.
  return props.isOpen ? <PreApplyProfileForm {...props} /> : null;
}

function PreApplyProfileForm({
  onClose,
  profile,
  targetJob,
  onConfirmApply,
}: PreApplyProfileModalProps) {
  const [formData, setFormData] = useState<PreApplyProfileData>(() =>
    buildInitialProfileData(profile)
  );

  const [skillsInput, setSkillsInput] = useState<string>(
    Array.isArray(formData.skills) ? formData.skills.join(", ") : ""
  );

  // Only what the profile states. A year alone does not say whether the course is finished.
  const course = profile?.educations?.[0];
  const studyStatus = course?.currentlyStudying ? "Currently enrolled"
    : course?.endDate && new Date(course.endDate) < new Date() ? "Completed"
    : course?.endDate ? "In progress" : "Not stated";

  const [activeTab, setActiveTab] = useState<"education" | "experience" | "identity" | "preferences">("education");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSubmitting(true);
    setErrorMessage(null);

    try {
      const parsedSkills = skillsInput
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);

      const finalProfileData: PreApplyProfileData = {
        ...formData,
        skills: parsedSkills.length > 0 ? parsedSkills : formData.skills,
      };

      // 1. Sync full profile with PostgreSQL backend
      const saved = await fetch("/api/v1/profile", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          firstName: finalProfileData.firstName,
          lastName: finalProfileData.lastName,
          email: finalProfileData.email || undefined,
          phone: finalProfileData.phone,
          city: finalProfileData.city || undefined,
          country: finalProfileData.country || undefined,
          currentTitle: finalProfileData.currentTitle || undefined,
          currentCompany: finalProfileData.currentCompany || undefined,
          yearsOfExperience: finalProfileData.yearsOfExperience,
          noticePeriod: finalProfileData.noticePeriodDays,
          noticePeriodDays: finalProfileData.noticePeriodDays,
          workMode: finalProfileData.workMode,
          github: finalProfileData.github,
          linkedin: finalProfileData.linkedin,
          portfolio: finalProfileData.portfolio,
          workAuthorization: finalProfileData.workAuthorization,
          sponsorshipRequired: finalProfileData.sponsorshipRequired,
          address: profile?.address || undefined,
          state: profile?.state || undefined,
          zipCode: profile?.zipCode || undefined,
          veteran: profile?.veteran,
          disability: profile?.disability,
          gender: profile?.gender,
          race: profile?.race,
          skills: finalProfileData.skills.map((name) => ({ name })),
          educations: !finalProfileData.institution || !finalProfileData.highestDegree ? undefined : [
            {
              ...historyEntry(profile?.educations?.[0]),
              institution: finalProfileData.institution,
              degree: finalProfileData.highestDegree,
              fieldOfStudy: finalProfileData.fieldOfStudy || undefined,
              endDate: graduationDate(finalProfileData.graduationYear, profile?.educations?.[0]?.endDate),
            },
            ...(profile?.educations ?? []).slice(1).map(historyEntry),
          ],
          experiences: !finalProfileData.currentCompany || !finalProfileData.currentTitle ? undefined : [
            {
              ...historyEntry(profile?.experiences?.[0]),
              company: finalProfileData.currentCompany,
              title: finalProfileData.currentTitle,
              description: finalProfileData.experienceDescription || undefined,
            },
            ...(profile?.experiences ?? []).slice(1).map(historyEntry),
          ],
        }),
      });

      if (!saved.ok) throw new Error((await saved.json().catch(() => null))?.message || "Your profile could not be saved.");

      // 2. Trigger apply callback with updated profile
      await onConfirmApply(finalProfileData);
      onClose();
    } catch (err: any) {
      console.error("Failed to complete pre-apply profile setup:", err);
      setErrorMessage(err.message || "Failed to update candidate profile.");
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-black/30 backdrop-blur-sm animate-in fade-in duration-200">
      <div className="relative w-full max-w-2xl max-h-[92vh] flex flex-col rounded-2xl border border-[#E5E7EB] bg-white shadow-2xl text-[#1D1D1F] overflow-hidden">
        {/* Top Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-[#E5E7EB] bg-white">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-full bg-[#0071E3]/10 text-[#0071E3]">
              <User size={19} />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h2 className="text-base font-semibold text-[#1D1D1F] tracking-tight">
                  Candidate Profile & Pre-Apply Setup
                </h2>
                <span className="inline-flex items-center gap-1 rounded-full bg-[#34C759]/10 px-2.5 py-0.5 text-[11px] font-medium text-[#248A3D] border border-[#34C759]/25">
                  <ShieldCheck size={12} />
                  Vault Saved
                </span>
              </div>
              <p className="text-xs text-[#6E6E73] mt-0.5">
                Provide your details before applying so JobPilot runs continuously without stopping for education or experience checkpoints.
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="rounded-full p-2 text-[#6E6E73] hover:text-[#1D1D1F] hover:bg-[#F5F5F7] transition-colors cursor-pointer"
          >
            <X size={18} />
          </button>
        </div>

        {/* Target Job Banner (if applicable) */}
        {targetJob && (
          <div className="flex items-center justify-between px-6 py-3 bg-[#F5F5F7] border-b border-[#E5E7EB] text-xs">
            <div className="flex items-center gap-2">
              <Building size={14} className="text-[#0071E3]" />
              <span className="text-[#6E6E73]">
                Applying to: <strong className="text-[#1D1D1F]">{targetJob.title}</strong> at{" "}
                <strong className="text-[#0071E3]">{targetJob.company}</strong>
              </span>
            </div>
            {targetJob.atsProvider && (
              <span className="font-mono text-[10px] uppercase font-semibold text-[#0071E3] bg-[#0071E3]/10 px-2.5 py-0.5 rounded-full border border-[#0071E3]/20">
                {targetJob.atsProvider}
              </span>
            )}
          </div>
        )}

        {/* Navigation Tabs */}
        <div className="flex border-b border-[#E5E7EB] px-6 text-xs gap-6 bg-white">
          <button
            type="button"
            onClick={() => setActiveTab("education")}
            className={`flex items-center gap-1.5 py-3 font-medium transition-colors border-b-2 cursor-pointer ${
              activeTab === "education"
                ? "border-[#0071E3] text-[#0071E3] font-semibold"
                : "border-transparent text-[#6E6E73] hover:text-[#1D1D1F]"
            }`}
          >
            <GraduationCap size={15} />
            <span>Education History *</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveTab("experience")}
            className={`flex items-center gap-1.5 py-3 font-medium transition-colors border-b-2 cursor-pointer ${
              activeTab === "experience"
                ? "border-[#0071E3] text-[#0071E3] font-semibold"
                : "border-transparent text-[#6E6E73] hover:text-[#1D1D1F]"
            }`}
          >
            <Briefcase size={15} />
            <span>Work Experience *</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveTab("identity")}
            className={`flex items-center gap-1.5 py-3 font-medium transition-colors border-b-2 cursor-pointer ${
              activeTab === "identity"
                ? "border-[#0071E3] text-[#0071E3] font-semibold"
                : "border-transparent text-[#6E6E73] hover:text-[#1D1D1F]"
            }`}
          >
            <User size={15} />
            <span>Identity & Contact</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveTab("preferences")}
            className={`flex items-center gap-1.5 py-3 font-medium transition-colors border-b-2 cursor-pointer ${
              activeTab === "preferences"
                ? "border-[#0071E3] text-[#0071E3] font-semibold"
                : "border-transparent text-[#6E6E73] hover:text-[#1D1D1F]"
            }`}
          >
            <Layers size={15} />
            <span>Skills & Links</span>
          </button>
        </div>

        {/* Error message */}
        {errorMessage && (
          <div className="mx-6 mt-4 flex items-center gap-2 rounded-xl bg-[#D93025]/10 border border-[#D93025]/20 px-4 py-2.5 text-xs text-[#D93025]">
            <AlertCircle size={15} className="shrink-0" />
            <span>{errorMessage}</span>
          </div>
        )}

        {/* Scrollable Form Body */}
        <form onSubmit={handleSubmit} className="flex-1 overflow-y-auto p-6 space-y-5 bg-white">
          {/* TAB 1: EDUCATION HISTORY */}
          {activeTab === "education" && (
            <div className="space-y-4 text-xs animate-in fade-in duration-150">
              <div className="rounded-xl border border-[#E5E7EB] bg-[#F5F5F7] p-4 text-[#1D1D1F]">
                <p className="font-semibold text-sm">🎓 ATS Education Verification</p>
                <p className="text-xs text-[#6E6E73] mt-1">
                  Greenhouse and Lever require university credentials. Filling this now prevents checkpoint pauses across all future applications.
                </p>
              </div>

              <div>
                <label className="text-[#1D1D1F] block mb-1.5 font-medium">
                  Institution / College / University *
                </label>
                <input
                  type="text"
                  placeholder="e.g. Your university"
                  value={formData.institution}
                  onChange={(e) => setFormData({ ...formData, institution: e.target.value })}
                  className="w-full rounded-lg border border-[#E5E7EB] bg-white p-3 text-[#1D1D1F] placeholder:text-[#6E6E73] focus:border-[#0071E3] focus:ring-2 focus:ring-[#0071E3]/15 outline-none transition"
                  required
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="text-[#1D1D1F] block mb-1.5 font-medium">Degree Program *</label>
                  <input
                    type="text"
                    placeholder="e.g. B.Tech Computer Science & Engineering"
                    value={formData.highestDegree}
                    onChange={(e) => setFormData({ ...formData, highestDegree: e.target.value })}
                    className="w-full rounded-lg border border-[#E5E7EB] bg-white p-3 text-[#1D1D1F] placeholder:text-[#6E6E73] focus:border-[#0071E3] focus:ring-2 focus:ring-[#0071E3]/15 outline-none transition"
                    required
                  />
                </div>
                <div>
                  <label className="text-[#1D1D1F] block mb-1.5 font-medium">Field of Study / Major</label>
                  <input
                    type="text"
                    placeholder="e.g. Computer Science and Engineering"
                    value={formData.fieldOfStudy}
                    onChange={(e) => setFormData({ ...formData, fieldOfStudy: e.target.value })}
                    className="w-full rounded-lg border border-[#E5E7EB] bg-white p-3 text-[#1D1D1F] placeholder:text-[#6E6E73] focus:border-[#0071E3] focus:ring-2 focus:ring-[#0071E3]/15 outline-none transition"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="text-[#1D1D1F] block mb-1.5 font-medium">Graduation Year</label>
                  <input
                    type="text"
                    placeholder="e.g. 2028"
                    value={formData.graduationYear}
                    onChange={(e) => setFormData({ ...formData, graduationYear: e.target.value })}
                    className="w-full rounded-lg border border-[#E5E7EB] bg-white p-3 text-[#1D1D1F] placeholder:text-[#6E6E73] focus:border-[#0071E3] focus:ring-2 focus:ring-[#0071E3]/15 outline-none transition"
                  />
                </div>
                <div>
                  <label className="text-[#1D1D1F] block mb-1.5 font-medium">Status</label>
                  <div className="rounded-lg border border-[#E5E7EB] bg-[#F5F5F7] p-3 text-[#1D1D1F] flex items-center justify-between">
                    <span>{studyStatus}</span>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* TAB 2: WORK EXPERIENCE */}
          {activeTab === "experience" && (
            <div className="space-y-4 text-xs animate-in fade-in duration-150">
              <div className="rounded-xl border border-[#E5E7EB] bg-[#F5F5F7] p-4 text-[#1D1D1F]">
                <p className="font-semibold text-sm">💼 Candidate Work Experience</p>
                <p className="text-xs text-[#6E6E73] mt-1">
                  Autofills current employment and years of experience on company career forms.
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="text-[#1D1D1F] block mb-1.5 font-medium">Current Role / Title *</label>
                  <input
                    type="text"
                    placeholder="e.g. SDE Intern"
                    value={formData.currentTitle}
                    onChange={(e) => setFormData({ ...formData, currentTitle: e.target.value })}
                    className="w-full rounded-lg border border-[#E5E7EB] bg-white p-3 text-[#1D1D1F] placeholder:text-[#6E6E73] focus:border-[#0071E3] focus:ring-2 focus:ring-[#0071E3]/15 outline-none transition"
                    required
                  />
                </div>
                <div>
                  <label className="text-[#1D1D1F] block mb-1.5 font-medium">Company Name *</label>
                  <input
                    type="text"
                    placeholder="e.g. Your employer"
                    value={formData.currentCompany}
                    onChange={(e) => setFormData({ ...formData, currentCompany: e.target.value })}
                    className="w-full rounded-lg border border-[#E5E7EB] bg-white p-3 text-[#1D1D1F] placeholder:text-[#6E6E73] focus:border-[#0071E3] focus:ring-2 focus:ring-[#0071E3]/15 outline-none transition"
                    required
                  />
                </div>
              </div>

              <div>
                <label className="text-[#1D1D1F] block mb-1.5 font-medium">Total Years of Experience</label>
                <input
                  type="number"
                  step="0.5"
                  min="0"
                  max="40"
                  value={formData.yearsOfExperience ?? ""}
                  onChange={(e) => setFormData({ ...formData, yearsOfExperience: e.target.value === "" ? null : Number(e.target.value) })}
                  className="w-full rounded-lg border border-[#E5E7EB] bg-white p-3 text-[#1D1D1F] placeholder:text-[#6E6E73] focus:border-[#0071E3] focus:ring-2 focus:ring-[#0071E3]/15 outline-none transition"
                />
              </div>

              <div>
                <label className="text-[#1D1D1F] block mb-1.5 font-medium">
                  Experience Summary / Key Responsibilities
                </label>
                <textarea
                  rows={3}
                  placeholder="e.g. Working on full-stack web applications, TypeScript backend services, and automated distributed pipelines."
                  value={formData.experienceDescription}
                  onChange={(e) => setFormData({ ...formData, experienceDescription: e.target.value })}
                  className="w-full rounded-lg border border-[#E5E7EB] bg-white p-3 text-[#1D1D1F] placeholder:text-[#6E6E73] focus:border-[#0071E3] focus:ring-2 focus:ring-[#0071E3]/15 outline-none resize-none transition"
                />
              </div>
            </div>
          )}

          {/* TAB 3: IDENTITY & CONTACT */}
          {activeTab === "identity" && (
            <div className="space-y-4 text-xs animate-in fade-in duration-150">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="text-[#1D1D1F] block mb-1.5 font-medium">First Name *</label>
                  <input
                    type="text"
                    value={formData.firstName}
                    onChange={(e) => setFormData({ ...formData, firstName: e.target.value })}
                    className="w-full rounded-lg border border-[#E5E7EB] bg-white p-3 text-[#1D1D1F] focus:border-[#0071E3] focus:ring-2 focus:ring-[#0071E3]/15 outline-none transition"
                    required
                  />
                </div>
                <div>
                  <label className="text-[#1D1D1F] block mb-1.5 font-medium">Last Name *</label>
                  <input
                    type="text"
                    value={formData.lastName}
                    onChange={(e) => setFormData({ ...formData, lastName: e.target.value })}
                    className="w-full rounded-lg border border-[#E5E7EB] bg-white p-3 text-[#1D1D1F] focus:border-[#0071E3] focus:ring-2 focus:ring-[#0071E3]/15 outline-none transition"
                    required
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="text-[#1D1D1F] block mb-1.5 font-medium">Contact Email *</label>
                  <input
                    type="email"
                    value={formData.email}
                    onChange={(e) => setFormData({ ...formData, email: e.target.value })}
                    className="w-full rounded-lg border border-[#E5E7EB] bg-white p-3 text-[#1D1D1F] focus:border-[#0071E3] focus:ring-2 focus:ring-[#0071E3]/15 outline-none transition"
                    required
                  />
                </div>
                <div>
                  <label className="text-[#1D1D1F] block mb-1.5 font-medium">Phone Number *</label>
                  <input
                    type="tel"
                    value={formData.phone}
                    onChange={(e) => setFormData({ ...formData, phone: e.target.value })}
                    className="w-full rounded-lg border border-[#E5E7EB] bg-white p-3 text-[#1D1D1F] focus:border-[#0071E3] focus:ring-2 focus:ring-[#0071E3]/15 outline-none transition"
                    required
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="text-[#1D1D1F] block mb-1.5 font-medium">City</label>
                  <input
                    type="text"
                    value={formData.city}
                    onChange={(e) => setFormData({ ...formData, city: e.target.value })}
                    className="w-full rounded-lg border border-[#E5E7EB] bg-white p-3 text-[#1D1D1F] focus:border-[#0071E3] focus:ring-2 focus:ring-[#0071E3]/15 outline-none transition"
                  />
                </div>
                <div>
                  <label className="text-[#1D1D1F] block mb-1.5 font-medium">Country</label>
                  <input
                    type="text"
                    value={formData.country}
                    onChange={(e) => setFormData({ ...formData, country: e.target.value })}
                    className="w-full rounded-lg border border-[#E5E7EB] bg-white p-3 text-[#1D1D1F] focus:border-[#0071E3] focus:ring-2 focus:ring-[#0071E3]/15 outline-none transition"
                  />
                </div>
              </div>
            </div>
          )}

          {/* TAB 4: SKILLS & LINKS */}
          {activeTab === "preferences" && (
            <div className="space-y-4 text-xs animate-in fade-in duration-150">
              <div>
                <label className="text-[#1D1D1F] block mb-1.5 font-medium">
                  Technical Skills (Comma separated)
                </label>
                <input
                  type="text"
                  placeholder="TypeScript, React, Node.js, Next.js, PostgreSQL, C++"
                  value={skillsInput}
                  onChange={(e) => setSkillsInput(e.target.value)}
                  className="w-full rounded-lg border border-[#E5E7EB] bg-white p-3 text-[#1D1D1F] focus:border-[#0071E3] focus:ring-2 focus:ring-[#0071E3]/15 outline-none transition"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="text-[#1D1D1F] block mb-1.5 font-medium">LinkedIn Profile URL</label>
                  <input
                    type="url"
                    value={formData.linkedin}
                    onChange={(e) => setFormData({ ...formData, linkedin: e.target.value })}
                    className="w-full rounded-lg border border-[#E5E7EB] bg-white p-3 text-[#1D1D1F] focus:border-[#0071E3] focus:ring-2 focus:ring-[#0071E3]/15 outline-none transition"
                  />
                </div>
                <div>
                  <label className="text-[#1D1D1F] block mb-1.5 font-medium">GitHub Profile URL</label>
                  <input
                    type="url"
                    value={formData.github}
                    onChange={(e) => setFormData({ ...formData, github: e.target.value })}
                    className="w-full rounded-lg border border-[#E5E7EB] bg-white p-3 text-[#1D1D1F] focus:border-[#0071E3] focus:ring-2 focus:ring-[#0071E3]/15 outline-none transition"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="text-[#1D1D1F] block mb-1.5 font-medium">Work Mode Preference</label>
                  <select
                    value={formData.workMode ?? ""}
                    onChange={(e) => setFormData({ ...formData, workMode: (e.target.value || null) as any })}
                    className="w-full rounded-lg border border-[#E5E7EB] bg-white p-3 text-[#1D1D1F] focus:border-[#0071E3] focus:ring-2 focus:ring-[#0071E3]/15 outline-none transition"
                  >
                    <option value="">Not answered</option>
                    <option value="HYBRID">Hybrid</option>
                    <option value="REMOTE">Remote</option>
                    <option value="ONSITE">On-Site</option>
                  </select>
                </div>
                <div>
                  <label className="text-[#1D1D1F] block mb-1.5 font-medium">Notice Period (Days)</label>
                  <input
                    type="number"
                    value={formData.noticePeriodDays ?? ""}
                    onChange={(e) => setFormData({ ...formData, noticePeriodDays: e.target.value === "" ? null : Number(e.target.value) })}
                    className="w-full rounded-lg border border-[#E5E7EB] bg-white p-3 text-[#1D1D1F] focus:border-[#0071E3] focus:ring-2 focus:ring-[#0071E3]/15 outline-none transition"
                  />
                </div>
              </div>
            </div>
          )}

          {/* Action buttons inside form */}
          <div className="pt-4 border-t border-[#E5E7EB] flex items-center justify-between gap-3">
            <div className="text-[12px] text-[#6E6E73]">
              Saved to your permanent profile vault.
            </div>

            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={onClose}
                className="px-5 py-2.5 rounded-full text-[14px] font-medium text-[#6E6E73] hover:text-[#1D1D1F] hover:bg-[#F5F5F7] transition cursor-pointer"
              >
                Cancel
              </button>

              <button
                type="submit"
                disabled={isSubmitting}
                className="flex items-center gap-2 rounded-full bg-[#0071E3] hover:bg-[#2997FF] active:scale-[0.98] px-6 py-2.5 text-[14px] font-medium text-white transition disabled:opacity-50 cursor-pointer shadow-sm"
              >
                {isSubmitting ? (
                  <span>Saving & Queueing...</span>
                ) : (
                  <>
                    <span>Save to Vault & Start Auto-Apply</span>
                    <ArrowRight size={15} />
                  </>
                )}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
