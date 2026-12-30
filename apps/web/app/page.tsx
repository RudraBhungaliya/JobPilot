"use client";

import React, { useState, useEffect, useRef } from "react";
import {
  Upload,
  FileText,
  CheckCircle2,
  Search,
  MapPin,
  Check,
  ChevronRight,
  X,
  ArrowUpRight,
  RefreshCw,
  Building2,
  ShieldCheck,
  Briefcase,
  Layers,
  Activity,
  Zap,
  ExternalLink,
  BarChart3,
  Copy,
  Eye,
  Target,
  Bell,
  User,
  ShieldAlert,
  Loader2,
  Globe,
  Code2,
  GraduationCap,
} from "lucide-react";
import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";
import type { UploadedResume } from "../lib/domain-types";
import { RequireSession } from "../components/require-session";
import { ServerStatus } from "../components/server-status";
import { formatPeriod, graduationDate, historyEntry } from "../lib/history-entry";
import { TRACKER_LABELS, isInQueue, needsCandidate, toTrackerStatus, type TrackerStatus } from "../lib/application-status";

// Only needed on some tabs, so they are loaded when they are first shown.
const JobSearchLoopsView = dynamic(() => import("../components/job-search-loops").then((module) => module.JobSearchLoopsView));
const InterventionsHub = dynamic(() => import("../components/interventions-hub").then((module) => module.InterventionsHub));
const AccountSettings = dynamic(() => import("../components/account-settings").then((module) => module.AccountSettings));
const EmailUpdates = dynamic(() => import("../components/email-updates").then((module) => module.EmailUpdates));
const PreApplyProfileModal = dynamic(() => import("../components/pre-apply-profile-modal").then((module) => module.PreApplyProfileModal));
const Mascot = dynamic(() => import("../components/mascot").then((module) => module.Mascot));

/** Live updates bring changes at once. This only catches what they missed. */
const REFRESH_MS = 60_000;
const REFRESH_OFFLINE_MS = 10_000;

export interface JobOpening {
  id: string;
  title: string;
  department: string;
  company: string;
  category: "TIER_1_MNC" | "TIER_2_UNICORN" | "TIER_3_MIDMARKET" | "TIER_4_SERVICES" | "REMOTE" | "MNC" | "SEMI_MNC";
  categoryLabel: string;
  location: string;
  city: string;
  workMode: string;
  isRemote: boolean;
  url: string;
  atsUrl?: string;
  canonicalUrl?: string;
  source: string;
  atsProvider: string;
  salaryINR: string;
  salaryMinLPA?: number;
  salaryMaxLPA?: number;
  experienceLevel: string;
  /** False when the employer's board is not supported or the match is too low. */
  autoApply?: boolean;
  unsuitableReason?: string;
  tags: string[];
  description: string;
  matchScore?: number;
  matchedSkills?: string[];
}

export interface CandidateProfile {
  firstName: string;
  middleName?: string;
  lastName: string;
  preferredName?: string;
  pronouns?: string;
  email: string;
  phone: string;
  dateOfBirth?: string;
  gender?: string;
  nationality?: string;

  address?: string;
  city: string;
  state?: string;
  country?: string;
  zipCode?: string;

  summary?: string;
  currentTitle: string;
  currentCompany: string;
  yearsOfExperience: number | null;
  expectedSalaryLPA: number | null;
  currentSalaryLPA: number | null;
  noticePeriodDays: number | null;
  availableStartDate?: string;

  workMode: "REMOTE" | "HYBRID" | "ONSITE" | null;
  willingToRelocate?: boolean | null;
  willingToTravel?: boolean | null;

  workAuthorization?: string;
  sponsorshipRequired?: boolean | null;
  visaStatus?: string;
  is18OrOlder?: boolean | null;
  previousEmployee?: boolean | null;
  nonCompeteAgreement?: boolean | null;

  veteran?: boolean | null;
  disability?: boolean | null;

  github: string;
  linkedin: string;
  portfolio: string;
  website?: string;
  leetcode?: string;
  codeforces?: string;

  skills: string[];
  projects?: Array<{ id?: string; title: string; description?: string | null; technologies?: string | null; githubUrl?: string | null; liveUrl?: string | null }>;
  certifications?: Array<{ id?: string; name: string; issuer?: string | null; issuedAt?: string | null }>;
  languages?: Array<{ id?: string; name: string; proficiency?: string | null }>;

  // Education fields
  institution?: string;
  highestDegree?: string;
  fieldOfStudy?: string;
  graduationYear?: string;
  grade?: string;
  educations?: Array<{
    id?: string;
    institution: string;
    degree: string;
    fieldOfStudy?: string;
    grade?: string;
    startDate?: string;
    endDate?: string;
    currentlyStudying?: boolean;
  }>;

  // Experience fields
  experienceDescription?: string;
  experiences?: Array<{
    id?: string;
    company: string;
    title: string;
    location?: string;
    description?: string;
    startDate?: string;
    endDate?: string;
    currentlyWorking?: boolean;
  }>;
}

export interface ApplicationTrackerItem {
  id: string;
  title: string;
  company: string;
  status: TrackerStatus;
  time: string;
  atsProvider: string;
  salaryINR: string;
  location: string;
  canonicalUrl?: string;
  checkpointUrl?: string;
  reason?: string;
  step?: string;
  /** Sent according to the candidate, and not confirmed by the employer. */
  unconfirmed?: boolean;
  questions?: Array<{ selector: string; label: string; type?: string; hint?: string; required?: boolean }>;
}

/** Nothing here may be guessed: these values end up on real applications. */
const EMPTY_PROFILE: CandidateProfile = {
  firstName: "",
  lastName: "",
  email: "",
  phone: "",
  city: "",
  currentTitle: "",
  currentCompany: "",
  yearsOfExperience: null,
  expectedSalaryLPA: null,
  currentSalaryLPA: null,
  noticePeriodDays: null,
  workMode: null,
  github: "",
  linkedin: "",
  portfolio: "",
  skills: [],
  educations: [],
  experiences: [],
};

/** Shows exactly what is stored. A field that is empty in the database is empty here. */
function toCandidateProfile(d: any): CandidateProfile {
  const education = d.educations?.[0];
  const experience = d.experiences?.[0];
  const lakhs = (amount: unknown) => (typeof amount === "number" ? amount / 100000 : null);
  return {
    firstName: d.firstName ?? "",
    middleName: d.middleName ?? "",
    lastName: d.lastName ?? "",
    preferredName: d.preferredName ?? "",
    pronouns: d.pronouns ?? "",
    email: d.email ?? "",
    phone: d.phone ?? "",
    dateOfBirth: d.dateOfBirth ? String(d.dateOfBirth).slice(0, 10) : "",
    gender: d.gender ?? "",
    nationality: d.nationality ?? "",
    address: d.address ?? "",
    city: d.city ?? "",
    state: d.state ?? "",
    country: d.country ?? "",
    zipCode: d.zipCode ?? "",
    summary: d.summary ?? "",
    // The form saves these two into the latest job, so they are read from it as well.
    currentTitle: experience?.title ?? d.currentTitle ?? "",
    currentCompany: experience?.company ?? d.currentCompany ?? "",
    yearsOfExperience: d.yearsOfExperience ?? null,
    expectedSalaryLPA: lakhs(d.expectedSalary),
    currentSalaryLPA: lakhs(d.currentSalary),
    noticePeriodDays: d.noticePeriodDays ?? d.noticePeriod ?? null,
    availableStartDate: d.availableStartDate ?? "",
    workMode: d.workMode ?? null,
    willingToRelocate: d.willingToRelocate ?? null,
    willingToTravel: d.willingToTravel ?? null,
    workAuthorization: d.workAuthorization ?? "",
    sponsorshipRequired: d.sponsorshipRequired ?? null,
    visaStatus: d.visaStatus ?? "",
    is18OrOlder: d.is18OrOlder ?? null,
    previousEmployee: d.previousEmployee ?? null,
    nonCompeteAgreement: d.nonCompeteAgreement ?? null,
    veteran: d.veteran ?? null,
    disability: d.disability ?? null,
    github: d.github ?? "",
    linkedin: d.linkedin ?? "",
    portfolio: d.portfolio ?? "",
    website: d.website ?? "",
    leetcode: d.leetcode ?? "",
    codeforces: d.codeforces ?? "",
    skills: (d.skills ?? []).map((skill: any) => (typeof skill === "string" ? skill : skill.name)).filter(Boolean),
    institution: education?.institution ?? "",
    highestDegree: education?.degree ?? "",
    fieldOfStudy: education?.fieldOfStudy ?? "",
    graduationYear: education?.endDate ? String(new Date(education.endDate).getUTCFullYear()) : "",
    grade: education?.grade ?? "",
    educations: d.educations ?? [],
    experienceDescription: experience?.description ?? "",
    experiences: d.experiences ?? [],
    projects: d.profileProjects ?? [],
    certifications: d.certifications ?? [],
    languages: d.languages ?? [],
  };
}

/** A yes/no answer that stays unanswered until the candidate chooses. */
function DeclarationSelect({ label, value, onChange, yes = "Yes", no = "No" }: { label: string; value?: boolean | null; onChange: (value: boolean | null) => void; yes?: string; no?: string }) {
  return (
    <label className="block">
      <span className="block text-[#1D1D1F] mb-1.5 font-medium">{label}</span>
      <select
        value={value == null ? "" : value ? "YES" : "NO"}
        onChange={(event) => onChange(event.target.value === "" ? null : event.target.value === "YES")}
        className="w-full bg-white border border-[#E5E7EB] rounded-lg px-3.5 py-2 text-[#1D1D1F] focus:outline-none focus:border-[#0071E3] focus:ring-2 focus:ring-[#0071E3]/15 transition"
      >
        <option value="">Not answered</option>
        <option value="YES">{yes}</option>
        <option value="NO">{no}</option>
      </select>
    </label>
  );
}

const CATEGORY_LABELS = { TIER_1_MNC: "MNC", TIER_2_UNICORN: "Semi-MNC", REMOTE: "Remote" } as const;
const JOBS_PER_PAGE = 40;

export default function Home() {
  return (
    <RequireSession>
      <Cockpit />
    </RequireSession>
  );
}

function Cockpit() {
  const router = useRouter();
  // Navigation Tabs: dashboard | jobs | pipeline | loops | profile | reviews | interventions
  const [currentTab, setCurrentTab] = useState<"dashboard" | "jobs" | "pipeline" | "loops" | "profile" | "reviews" | "interventions">("dashboard");

  // Candidate & Resume State
  const [resumes, setResumes] = useState<UploadedResume[]>([]);
  /** Changes whenever the server reports news about a search loop. */
  const [loopNews, setLoopNews] = useState(0);
  const [isParsing, setIsParsing] = useState(false);
  const [profile, setProfile] = useState<CandidateProfile>(EMPTY_PROFILE);
  const [newSkillInput, setNewSkillInput] = useState("");
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Resume Text Paste Modal
  const [pasteModalOpen, setPasteModalOpen] = useState(false);
  const [pasteText, setPasteText] = useState("");

  // Resume Tailoring / Polish Modal
  const [tailorModal, setTailorModal] = useState<{
    job: JobOpening;
    isGenerating: boolean;
    tailoredResumeText?: string;
  } | null>(null);

  // AI Match Banner
  const [aiMatchBanner, setAiMatchBanner] = useState<{
    visible: boolean;
    candidateName: string;
    title: string;
    skillsCount: number;
    matchesCount: number;
    topJob?: string;
  } | null>(null);

  // Job Filters
  const [categoryFilter, setCategoryFilter] = useState<string>("ALL");
  const [searchQuery, setSearchQuery] = useState("");
  const [locationQuery, setLocationQuery] = useState("");
  /** Every match in the database; `jobs` holds only the pages loaded so far. */
  const [jobTotal, setJobTotal] = useState(0);
  const [jobPage, setJobPage] = useState(1);
  const [loadingMore, setLoadingMore] = useState(false);
  const [jobCategories, setJobCategories] = useState({ TIER_1_MNC: 0, TIER_2_UNICORN: 0, REMOTE: 0 });
  const [jobsError, setJobsError] = useState<string | null>(null);
  const latestSearch = useRef(0);
  const [showAllJobs, setShowAllJobs] = useState(false);
  const [hiddenJobs, setHiddenJobs] = useState(0);
  const [openingTotal, setOpeningTotal] = useState<number | null>(null);

  // Jobs State (Live Real-Time ATS)
  const [jobs, setJobs] = useState<JobOpening[]>([]);
  const [loadingJobs, setLoadingJobs] = useState(false);
  const [selectedJobForDetails, setSelectedJobForDetails] = useState<JobOpening | null>(null);

  // Applications Pipeline State
  const [applications, setApplications] = useState<ApplicationTrackerItem[]>([]);
  const [isApplying, setIsApplying] = useState(false);
  const [pipelineFilter, setPipelineFilter] = useState<string>("IN_QUEUE");
  const [isCleaning, setIsCleaning] = useState(false);
  const [applicationsLoaded, setApplicationsLoaded] = useState(false);
  const [profileLoaded, setProfileLoaded] = useState(false);

  // Human-in-the-Loop Checkpoint Modal
  const [directCheckpointId, setDirectCheckpointId] = useState<string | null>(null);
  const [toastTone, setToastTone] = useState<"success" | "error">("success");
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [preApplyModalOpen, setPreApplyModalOpen] = useState(false);
  const [preApplyTargetJob, setPreApplyTargetJob] = useState<JobOpening | null>(null);

  // Backend Stats & Notifications
  const [pipelineStats, setPipelineStats] = useState<{
    totalApplications: number;
    queuedCount: number;
    runningCount: number;
    submittedCount: number;
    savedCount: number;
    appliedTodayCount: number;
    maxDailyQueue: number;
    minMatchScore: number;
    waitingUserCount: number;
    totalMatches: number;
    unreadNotificationsCount: number;
    tierBreakdown: {
      tier1Mnc: number;
      tier2Unicorn: number;
      remoteTech: number;
      midMarket: number;
      total: number;
    };
  } | null>(null);

  interface AppNotification {
    id: string;
    title: string;
    message: string;
    createdAt: string;
    readAt?: string | null;
    applicationId?: string | null;
    type?: string;
  }
  const liveUpdates = useRef(false);
  const [notifications, setNotifications] = useState<AppNotification[]>([]);
  const [unreadCount, setUnreadCount] = useState<number>(0);
  const [isNotificationsOpen, setIsNotificationsOpen] = useState(false);
  const [queuedJobAlert, setQueuedJobAlert] = useState<{ title: string; company: string; id: string } | null>(null);

  // Toast feedback helper
  const showToast = (msg: string, tone: "success" | "error" = "success") => {
    setToastMessage(msg);
    setToastTone(tone);
    setTimeout(() => setToastMessage(null), 4500);
  };

  // Convert raw backend job to JobOpening
  const formatRawJob = (raw: any): JobOpening => {
    const location = raw.location || "";
    const isRemote = raw.isRemote ?? /remote/i.test(raw.workMode || location);
    const category: keyof typeof CATEGORY_LABELS = raw.category ?? (isRemote ? "REMOTE" : "TIER_2_UNICORN");
    const categoryLabel = CATEGORY_LABELS[category];
    const url = raw.sourceUrl || raw.url || "";
    return {
      id: raw.id || url,
      title: raw.title,
      company: raw.company,
      department: raw.department || "",
      category,
      categoryLabel,
      isRemote,
      location: location || "Location not stated",
      city: location.split(",")[0].trim(),
      workMode: raw.workMode || (isRemote ? "Remote" : ""),
      url,
      atsUrl: raw.applicationUrl || url,
      canonicalUrl: url,
      source: raw.source,
      atsProvider: (raw.source || "").toUpperCase(),
      salaryINR: raw.salaryRange || "Undisclosed by Employer",
      experienceLevel: raw.employmentType || "Not Specified",
      tags: Array.isArray(raw.tags) ? raw.tags.slice(0, 6) : [],
      description: raw.description || "",
      matchScore: typeof raw.matchScore === "number" ? raw.matchScore : undefined,
      matchedSkills: raw.matchedSkills ?? [],
      autoApply: raw.autoApply !== false,
      unsuitableReason: raw.unsuitableReason ?? undefined,
    };
  };

  // Helper to format/clean raw HTML or text job descriptions
  const cleanJobDescription = (desc?: string) => {
    if (!desc) return "Detailed responsibilities, team structure, and full technical requirements are available on the official careers portal.";
    const cleaned = desc
      .replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, "")
      .replace(/<style\b[^<]*(?:(?!<\/style>)<[^<]*)*<\/style>/gi, "")
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<\/p>/gi, "\n\n")
      .replace(/<li>/gi, "\n• ")
      .replace(/<\/li>/gi, "")
      .replace(/<[^>]+>/g, "")
      .replace(/&nbsp;/g, " ")
      .replace(/&amp;/g, "&")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/\n\s*\n\s*\n/g, "\n\n")
      .trim();
    return cleaned || "Role overview and technical requirements are available on the official career board.";
  };

  // Search the stored openings. Matching, filters, ranking and paging happen on the server.
  const fetchLiveJobs = async (keyword = searchQuery, location = locationQuery, showAll = showAllJobs, category = categoryFilter, page = 1) => {
    const request = ++latestSearch.current;
    const setBusy = page === 1 ? setLoadingJobs : setLoadingMore;
    setBusy(true);
    setJobsError(null);
    try {
      const params = new URLSearchParams({ page: String(page), limit: String(JOBS_PER_PAGE) });
      if (keyword.trim()) params.set("keyword", keyword.trim());
      if (location.trim()) params.set("location", location.trim());
      if (category !== "ALL") params.set("category", category);
      if (showAll) params.set("relevant", "false");
      const res = await fetch(`/api/v1/jobs/live?${params}`, { signal: AbortSignal.timeout(30_000) });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.message || "Job search is unavailable. Please try again.");
      // A slower, older search must not replace a newer one.
      if (request !== latestSearch.current) return;
      const found: JobOpening[] = (json.data ?? []).map(formatRawJob);
      // An opening can move to another page while its board is refreshed.
      setJobs((shown) => (page === 1 ? found : [...shown, ...found.filter((job) => !shown.some((item) => item.id === job.id))]));
      setJobPage(page);
      setJobTotal(json.total ?? found.length);
      setHiddenJobs(json.hiddenCount ?? 0);
      if (json.categories) setJobCategories(json.categories);
      if (typeof json.totalOpen === "number") setOpeningTotal(json.totalOpen);
    } catch (error) {
      if (request !== latestSearch.current) return;
      const message = error instanceof DOMException && error.name === "TimeoutError" ? "The search took too long. Please try again." : error instanceof Error ? error.message : "Job search is unavailable.";
      if (page === 1) setJobsError(message);
      else showToast(message);
    } finally {
      // A newer search replaces both the list and any page still loading.
      if (request === latestSearch.current) {
        setLoadingJobs(false);
        setLoadingMore(false);
      }
    }
  };

  const fetchOpeningTotal = async () => {
    const res = await fetch("/api/v1/jobs/sources").catch(() => null);
    if (res?.ok) setOpeningTotal((await res.json()).data.open);
  };

  // Fetch PostgreSQL Pipeline Stats
  const fetchPipelineStats = async () => {
    try {
      const res = await fetch("/api/v1/applications/pipeline/stats");
      if (res.ok) {
        const json = await res.json();
        if (json.data) {
          setPipelineStats(json.data);
          if (typeof json.data.unreadNotificationsCount === "number") {
            setUnreadCount(json.data.unreadNotificationsCount);
          }
        }
      }
    } catch {
      // Fallback
    }
  };

  // Fetch PostgreSQL Applications
  const fetchBackendApplications = async () => {
    try {
      const res = await fetch("/api/v1/applications");
      if (res.ok) {
        const json = await res.json();
        const items = Array.isArray(json) ? json : (Array.isArray(json?.data) ? json.data : []);
        const mapped: ApplicationTrackerItem[] = items.map((item: any) => {
          const rawQuestions = item.questions || item.humanActions?.[0]?.questions || [];
          const mappedQuestions = Array.isArray(rawQuestions)
            ? rawQuestions.map((q: any) => ({
                selector: q.field || q.selector || q.id,
                label: q.label || q.field || q.selector || "Required Information",
                type: q.type || "text",
                hint: q.hint || q.reviewReason || undefined,
                required: q.required !== false,
              }))
            : [];
          const mappedStatus = toTrackerStatus(item.status, mappedQuestions);

          return {
            id: item.id,
            title: item.jobTitle || item.job?.title || item.title || "Job",
            company: item.company?.name || item.companyName || item.job?.company?.name || (typeof item.company === "string" ? item.company : "Company"),
            status: mappedStatus,
            time: item.appliedAt ? new Date(item.appliedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : item.lastUpdated || "Recently",
            atsProvider: item.company?.verifiedAts || item.atsProvider || item.job?.atsProvider || "Universal Web",
            salaryINR: item.salaryRange || item.salaryINR || "",
            location: item.location || "",
            canonicalUrl: item.jobUrl || item.canonicalUrl || item.job?.url || item.url,
            checkpointUrl: item.canonicalUrl || item.jobUrl || item.job?.url || item.url,
            step: item.status === "WAITING_FOR_USER"
              ? (item.failureReason || "Human verification or security challenge required")
              : mappedStatus === "SUBMITTED"
              ? (item.submissionProof?.source === "EMPLOYER" ? `Employer confirmed: \u201c${item.submissionProof.text}\u201d`
                : item.submissionProof?.source === "EMPLOYER_ON_FILE" ? "The employer already had your application"
                : "You marked it as sent. The employer has not confirmed it to JobPilot.")
              : mappedStatus === "SAVED"
              ? "Saved. Not in the queue."
              : mappedStatus === "ARCHIVED" || mappedStatus === "FAILED"
              ? (item.failureReason || "No reason was recorded")
              : `Application status: ${item.status}`,
            reason: item.failureReason,
            unconfirmed: mappedStatus === "SUBMITTED" && !(item.submissionProof && item.submissionProof.source !== "CANDIDATE"),
            questions: mappedQuestions,
          };
        });
        setApplications(mapped);
        setApplicationsLoaded(true);
      }
    } catch {
      // Fallback
    }
  };

  // Fetch Notifications
  const fetchNotifications = async () => {
    try {
      const [notifsRes, countRes] = await Promise.all([
        fetch("/api/v1/notifications?limit=20"),
        fetch("/api/v1/notifications/unread-count"),
      ]);
      if (notifsRes.ok) {
        const notifsData = await notifsRes.json();
        const list = Array.isArray(notifsData)
          ? notifsData
          : (Array.isArray(notifsData?.data) ? notifsData.data : []);
        setNotifications(list);
      }
      if (countRes.ok) {
        const countData = await countRes.json();
        const count = typeof countData?.unreadCount === "number"
          ? countData.unreadCount
          : (typeof countData?.count === "number" ? countData.count : 0);
        setUnreadCount(count);
      }
    } catch {
      // Fallback
    }
  };

  const markAllNotificationsRead = async () => {
    try {
      const res = await fetch("/api/v1/notifications/read-all", { method: "PATCH" });
      if (res.ok) {
        setNotifications((prev) => prev.map((n) => ({ ...n, readAt: new Date().toISOString() })));
        setUnreadCount(0);
      }
    } catch {
      // Fallback
    }
  };

  const [isSavingProfile, setIsSavingProfile] = useState(false);

  // Fetch PostgreSQL Profile
  const fetchCandidateProfile = async () => {
    try {
      const res = await fetch("/api/v1/profile");
      if (res.ok) {
        const json = await res.json();
        setProfileLoaded(true);
        if (json?.data) {
          setProfile(toCandidateProfile(json.data));
        }
      }
    } catch {
      // The next refresh tries again; the form keeps what it already shows.
    }
  };

  const saveCandidateProfile = async () => {
    // An empty form would replace the stored profile.
    if (!profileLoaded) {
      showToast("Your profile has not been loaded yet, so it was not saved.", "error");
      return;
    }
    const prof = profile;
    setIsSavingProfile(true);
    try {
      // The form edits the most recent entry; the rest of the history is kept as it is.
      const [education, ...olderEducations] = prof.educations ?? [];
      const [experience, ...olderExperiences] = prof.experiences ?? [];
      const eduPayload = prof.institution && prof.highestDegree
        ? [
            {
              ...historyEntry(education),
              institution: prof.institution,
              degree: prof.highestDegree,
              fieldOfStudy: prof.fieldOfStudy || undefined,
              grade: prof.grade || undefined,
              endDate: graduationDate(prof.graduationYear, education?.endDate),
            },
            ...olderEducations.map(historyEntry),
          ]
        : undefined;
      const expPayload = prof.currentCompany && prof.currentTitle
        ? [
            {
              ...historyEntry(experience),
              company: prof.currentCompany,
              title: prof.currentTitle,
              description: prof.experienceDescription || undefined,
            },
            ...olderExperiences.map(historyEntry),
          ]
        : undefined;

      const res = await fetch("/api/v1/profile", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          firstName: prof.firstName,
          middleName: prof.middleName || null,
          lastName: prof.lastName,
          preferredName: prof.preferredName || null,
          pronouns: prof.pronouns || null,
          availableStartDate: prof.availableStartDate || null,
          email: prof.email || null,
          phone: prof.phone,
          dateOfBirth: prof.dateOfBirth ? new Date(prof.dateOfBirth) : null,
          gender: prof.gender || null,
          nationality: prof.nationality || null,
          address: prof.address || null,
          city: prof.city || null,
          state: prof.state || null,
          country: prof.country || null,
          zipCode: prof.zipCode || null,
          summary: prof.summary || null,
          currentTitle: prof.currentTitle || null,
          currentCompany: prof.currentCompany || null,
          yearsOfExperience: prof.yearsOfExperience,
          expectedSalary: prof.expectedSalaryLPA ? prof.expectedSalaryLPA * 100000 : null,
          currentSalary: prof.currentSalaryLPA ? prof.currentSalaryLPA * 100000 : null,
          noticePeriod: prof.noticePeriodDays,
          noticePeriodDays: prof.noticePeriodDays,
          workMode: prof.workMode,
          github: prof.github || null,
          linkedin: prof.linkedin || null,
          portfolio: prof.portfolio || null,
          website: prof.website || null,
          leetcode: prof.leetcode || null,
          codeforces: prof.codeforces || null,
          workAuthorization: prof.workAuthorization || null,
          sponsorshipRequired: prof.sponsorshipRequired ?? null,
          visaStatus: prof.visaStatus || null,
          is18OrOlder: prof.is18OrOlder ?? null,
          previousEmployee: prof.previousEmployee ?? null,
          nonCompeteAgreement: prof.nonCompeteAgreement ?? null,
          willingToRelocate: prof.willingToRelocate ?? null,
          willingToTravel: prof.willingToTravel ?? null,
          veteran: prof.veteran ?? null,
          disability: prof.disability ?? null,
          skills: prof.skills.map((name) => ({ name })),
          educations: eduPayload,
          experiences: expPayload,
        }),
      });
      if (res.ok) {
        const json = await res.json();
        if (json?.data) setProfile(toCandidateProfile(json.data));
        showToast("Profile saved.");
      } else {
        const errJson = await res.json().catch(() => null);
        showToast(`Could not save profile: ${errJson?.message || "Server error"}`, "error");
      }
    } catch {
      showToast("Network error saving profile.", "error");
    } finally {
      setIsSavingProfile(false);
    }
  };

  const fetchResumes = async () => {
    try {
      const res = await fetch("/api/v1/resumes");
      if (res.ok) {
        const json = await res.json();
        const items = Array.isArray(json) ? json : (Array.isArray(json?.data) ? json.data : []);
        // Applications attach the file itself, so entries without one are left out.
        setResumes(items.filter((item: any) => item.hasFile).map((item: any, index: number) => ({
          id: item.id,
          name: item.originalName || item.title,
          updatedAt: item.updatedAt || item.createdAt,
          isDefault: index === 0,
        })));
      }
    } catch {
      // Fallback
    }
  };

  // Initialize and load backend state with real-time polling
  useEffect(() => {
    fetchLiveJobs();
    fetchOpeningTotal();
    fetchCandidateProfile();
    fetchPipelineStats();
    fetchBackendApplications();
    fetchNotifications();
    fetchResumes();

    if (typeof window !== "undefined") {
      const params = new URLSearchParams(window.location.search);
      const tabParam = params.get("tab");
      const checkpointParam = params.get("checkpointId");
      if (tabParam === "pipeline") {
        setCurrentTab("pipeline");
      } else if (tabParam === "reviews" || tabParam === "interventions") {
        setCurrentTab("interventions");
      }
      if (checkpointParam) {
        router.push(`/checkpoint/${checkpointParam}`);
      }
    }

    let refreshedAt = Date.now();
    const refresh = () => {
      const wait = liveUpdates.current ? REFRESH_MS : REFRESH_OFFLINE_MS;
      if (document.hidden || Date.now() - refreshedAt < wait) return;
      refreshedAt = Date.now();
      fetchNotifications();
      fetchBackendApplications();
      fetchPipelineStats();
    };
    const interval = setInterval(refresh, 5000);
    document.addEventListener("visibilitychange", refresh);

    return () => {
      clearInterval(interval);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, []);

  // When directed to a paused step (via email intervention link), automatically open the Checkpoint Modal
  useEffect(() => {
    if (!directCheckpointId) return;

    const found = applications.find((a) => a.id === directCheckpointId);
    if (found) {
      router.push(`/checkpoint/${directCheckpointId}`);
      return;
    }

    // Fallback: fetch directly from API if not yet in state
    fetch(`/api/v1/applications/${directCheckpointId}`)
      .then((res) => res.json())
      .then((json) => {
        if (json?.data) {
          router.push(`/checkpoint/${directCheckpointId}`);
        }
      })
      .catch(() => {});
  }, [directCheckpointId, applications]);


  // SSE Real-time Subscription with Auto-Reconnection
  useEffect(() => {
    let eventSource: EventSource | null = null;
    let reconnectTimeout: NodeJS.Timeout | null = null;
    let backoffDelay = 1000;
    let isMounted = true;

    const setupSSE = () => {
      if (!isMounted) return;
      try {
        eventSource = new EventSource("/api/v1/events");

        eventSource.onopen = () => {
          backoffDelay = 1000;
          liveUpdates.current = true;
          // Events sent while the connection was down are lost, so the state is read again.
          fetchPipelineStats();
          fetchBackendApplications();
          setLoopNews((count) => count + 1);
        };

        eventSource.onmessage = (e) => {
          if (!e.data) return;
          try {
            const ev = JSON.parse(e.data);
            if (!ev || !ev.type) return;

            switch (ev.type) {
              case "application.status_changed": {
                const { applicationId, reason } = ev;
                const nextStatus = ev.status || ev.toStatus || "QUEUED";
                const mappedStatus = toTrackerStatus(nextStatus);

                setApplications((prev) =>
                  prev.map((app) =>
                    app.id === applicationId
                      ? {
                          ...app,
                          status: mappedStatus,
                          step: reason || `Status changed to ${nextStatus}`,
                          reason: reason || app.reason,
                        }
                      : app
                  )
                );
                fetchPipelineStats();
                if (mappedStatus === "SUBMITTED" || mappedStatus === "FAILED" || needsCandidate(mappedStatus)) {
                  fetchBackendApplications();
                  fetchNotifications();
                }
                break;
              }

              case "human_action.required": {
                const { applicationId, actionType, description, metadata, questions, questionCount } = ev;
                const effectiveQuestions = questions || metadata?.questions;
                const effectiveReason =
                  description ||
                  (Array.isArray(effectiveQuestions) && effectiveQuestions[0]?.label) ||
                  `Action required (${questionCount || 1} field/verification step).`;

                setApplications((prev) =>
                  prev.map((app) =>
                    app.id === applicationId
                      ? {
                          ...app,
                          status: toTrackerStatus("WAITING_FOR_USER", effectiveQuestions),
                          step: effectiveReason,
                          reason: effectiveReason,
                        }
                      : app
                  )
                );
                showToast(`Action Required: ${effectiveReason}`);
                fetchPipelineStats();
                fetchBackendApplications();
                fetchNotifications();
                break;
              }

              case "human_action.resolved": {
                const { applicationId } = ev;
                setApplications((prev) =>
                  prev.map((app) =>
                    app.id === applicationId
                      ? {
                          ...app,
                          status: "RUNNING",
                          step: "Verification accepted (RESUMED). Submitting to employer portal...",
                          reason: undefined,
                        }
                      : app
                  )
                );
                fetchPipelineStats();
                fetchBackendApplications();
                break;
              }

              case "queue.job_completed":
              case "queue.job_failed":
              case "loop.started":
              case "loop.completed":
              case "loop.failed":
              case "dashboard.stats_updated": {
                setLoopNews((count) => count + 1);
                fetchPipelineStats();
                fetchBackendApplications();
                fetchNotifications();
                break;
              }

              default:
                break;
            }
          } catch {
            // Ignore parse errors
          }
        };

        eventSource.onerror = () => {
          liveUpdates.current = false;
          if (eventSource) {
            eventSource.close();
            eventSource = null;
          }
          if (isMounted) {
            backoffDelay = Math.min(backoffDelay * 1.5, 30000);
            reconnectTimeout = setTimeout(setupSSE, backoffDelay);
          }
        };
      } catch {
        // Fallback
      }
    };

    setupSSE();

    return () => {
      isMounted = false;
      if (reconnectTimeout) clearTimeout(reconnectTimeout);
      if (eventSource) eventSource.close();
    };
  }, []);

  /** The server has already merged the resume into the profile; this shows the stored result. */
  const showSavedResume = async (savedProfile: any, sourceName: string) => {
    if (savedProfile) setProfile(toCandidateProfile(savedProfile));
    else await fetchCandidateProfile();
    setSearchQuery("");
    void fetchLiveJobs("");
    showToast(savedProfile
      ? `${sourceName} was read and your profile is updated. Check it in Profile Vault.`
      : `${sourceName} was read, but no name was found in it. Enter your name in Profile Vault.`);
  };

  // Upload a resume file (.pdf, .docx, .txt)
  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const input = e.target;
    const uploadedFile = input.files?.[0];
    if (!uploadedFile) return;

    setIsParsing(true);
    showToast(`Reading ${uploadedFile.name}...`);
    try {
      const form = new FormData();
      form.append("resume", uploadedFile);
      const res = await fetch("/api/v1/resumes", { method: "POST", body: form });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.data) throw new Error(json.message || "The resume could not be read. Please try again.");
      await Promise.all([fetchResumes(), showSavedResume(json.data.profile, uploadedFile.name)]);
    } catch (error) {
      showToast(error instanceof Error ? error.message : "The resume could not be uploaded.", "error");
    } finally {
      // The same file can be chosen again.
      input.value = "";
      setIsParsing(false);
    }
  };

  // Read pasted resume text. It fills the profile, but applications still need an uploaded file.
  const handleParsePastedText = async () => {
    if (!pasteText.trim()) {
      showToast("Please paste your resume text first.");
      return;
    }

    setIsParsing(true);
    try {
      const res = await fetch("/api/v1/resumes/parse-text", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: pasteText, saveToProfile: true }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.data) throw new Error(json.message || "The text could not be read. Please try again.");
      await showSavedResume(json.profile, "Your resume text");
      setPasteModalOpen(false);
      setPasteText("");
    } catch (error) {
      showToast(error instanceof Error ? error.message : "The text could not be read.", "error");
    } finally {
      setIsParsing(false);
    }
  };

  // Polish / Tailor Resume with AI for a specific Job
  const handleTailorResumeForJob = async (job: JobOpening) => {
    setTailorModal({
      job,
      isGenerating: true,
    });

    try {
      const resumeContent = `${profile.firstName} ${profile.lastName}
${profile.currentTitle} with ${profile.yearsOfExperience} years of experience in ${profile.city}.
Current Company: ${profile.currentCompany}
Skills: ${profile.skills.join(", ")}
Portfolio: ${profile.portfolio} | GitHub: ${profile.github}`;

      const res = await fetch("/api/v1/ai/tailor", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          resumeText: resumeContent,
          jobDescription: `${job.title} at ${job.company}. ${job.description || ""}`,
        }),
      });

      const data = await res.json();
      if (data?.data?.tailoredResume) {
        setTailorModal({
          job,
          isGenerating: false,
          tailoredResumeText: data.data.tailoredResume,
        });
        showToast(`✨ Resume polished and tailored for ${job.company}!`);
      } else {
        throw new Error(data.message || "Failed to generate tailored resume");
      }
    } catch (err: any) {
      setTailorModal((prev) => (prev ? { ...prev, isGenerating: false } : null));
      showToast(`Tailoring notice: ${err.message || "Error tailoring resume"}`, "error");
    }
  };

  // Helper to check if candidate profile is completely configured before applying
  const isProfileIncomplete = (prof: CandidateProfile) => {
    if (!prof) return true;
    if (!prof.firstName?.trim() || !prof.lastName?.trim()) return true;
    if (!prof.email?.trim() || !prof.phone?.trim()) return true;
    const hasEdu =
      (prof.educations && prof.educations.length > 0 && Boolean(prof.educations[0]?.institution)) ||
      Boolean(prof.institution?.trim() && prof.highestDegree?.trim());
    const hasExp =
      (prof.experiences && prof.experiences.length > 0 && Boolean(prof.experiences[0]?.company)) ||
      Boolean(prof.currentCompany?.trim() && prof.currentTitle?.trim());
    return !hasEdu || !hasExp;
  };

  // Pre-Apply Gate: Ensures all candidate details (education, experience, contact)
  // are collected upfront BEFORE applying, so no checkpoint loops occur!
  const handleApply = async (job: JobOpening) => {
    if (isProfileIncomplete(profile)) {
      setPreApplyTargetJob(job);
      setPreApplyModalOpen(true);
      return;
    }
    await executeApply(job);
  };

  // Apply Action via Real Persistent Auto-Apply Queue
  const executeApply = async (job: JobOpening, customProfileData?: any) => {
    setIsApplying(true);
    const tempId = job.id;
    const initialApp: ApplicationTrackerItem = {
      id: tempId,
      title: job.title,
      company: job.company,
      status: "RUNNING",
      time: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
      atsProvider: job.atsProvider,
      salaryINR: job.salaryINR,
      location: job.location,
      canonicalUrl: job.canonicalUrl || job.url,
      step: `Connecting to ${job.company} official portal...`,
    };

    setApplications((prev) => [initialApp, ...prev.filter((a) => a.id !== tempId)]);

    try {
      const res = await fetch("/api/v1/applications/auto-apply", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jobId: job.id,
          profileData: customProfileData,
          discoveredJob: {
            id: job.id,
            title: job.title,
            company: job.company,
            location: job.location,
            url: job.canonicalUrl || job.url,
            atsProvider: job.atsProvider,
            salaryINR: job.salaryINR,
            department: job.department,
          },
        }),
      });

      const data = await res.json().catch(() => ({}));
      if (res.status === 422) {
        // The job is closed, does not fit, or today's limit is reached. Nothing was created.
        setApplications((prev) => prev.filter((a) => a.id !== tempId));
        if (data.code === "JOB_CLOSED") {
          setJobs((prev) => prev.filter((item) => item.id !== job.id));
          setJobTotal((count) => Math.max(0, count - 1));
        }
        showToast(`Not queued: ${data.message}`);
        return;
      }
      if (!res.ok && !data.success) {
        throw new Error(data.message || "Failed to queue application");
      }

      const serverApp = data.data;
      const appId = serverApp?.applicationId || tempId;
      const backendStatus = serverApp?.status || "QUEUED";

      if (backendStatus === "WAITING_FOR_USER" || serverApp?.requiresHumanVerification) {
        setApplications((prev) =>
          prev.map((a) =>
            a.id === tempId || a.id === appId
              ? {
                  ...a,
                  id: appId,
                  status: "NEEDS_INTERVENTION",
                  step: serverApp?.reason || "Human verification or security challenge required",
                  reason: serverApp?.reason || "Verification required",
                }
              : a
          )
        );
        router.push(`/checkpoint/${appId}`);
        showToast(`⚠️ Verification required for ${job.company}`);
      } else {
        setApplications((prev) =>
          prev.map((a) =>
            a.id === tempId || a.id === appId
              ? {
                  ...a,
                  id: appId,
                  status: backendStatus === "QUEUED" ? "QUEUED" : "RUNNING",
                  step: `Application queued for ${job.company} official portal`,
                }
              : a
          )
        );
        fetchPipelineStats();
        fetchBackendApplications();
        setQueuedJobAlert({ title: job.title, company: job.company, id: appId });
        showToast(`🚀 Added to Queue: ${job.title} at ${job.company}. Playwright form filling active!`);
      }
    } catch (err: any) {
      setApplications((prev) =>
        prev.map((a) =>
          a.id === tempId ? { ...a, status: "FAILED", step: err.message || "Failed to apply" } : a
        )
      );
      showToast(`Submission notice: ${err.message || "Error submitting application"}`, "error");
    } finally {
      setIsApplying(false);
    }
  };

  /** Asks every employer whether the job is still open, and archives what is closed or does not fit. */
  const cleanUpApplications = async () => {
    setIsCleaning(true);
    try {
      const res = await fetch("/api/v1/applications/cleanup", { method: "POST" });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.message || "The applications could not be checked. Please try again.");
      const { closed, unsuitable, stalled } = json.data;
      showToast(closed + unsuitable + stalled === 0
        ? "Every job is still open and fits your profile."
        : `Removed ${closed} closed, ${unsuitable} unsuitable and ${stalled} stalled.`);
      await Promise.all([fetchBackendApplications(), fetchPipelineStats()]);
    } catch (error) {
      showToast(error instanceof Error ? error.message : "The applications could not be checked. Please try again.", "error");
    } finally {
      setIsCleaning(false);
    }
  };

  const toggleAllJobs = () => {
    setShowAllJobs(!showAllJobs);
    fetchLiveJobs(searchQuery, locationQuery, !showAllJobs);
  };

  const countOf = (status: TrackerStatus) => applications.filter((app) => app.status === status).length;

  const queueSize = applications.filter((app) => isInQueue(app.status)).length;

  // Filtered applications for Pipeline tab
  const filteredApplications = applications.filter((app) => {
    if (pipelineFilter === "IN_QUEUE") return isInQueue(app.status);
    return app.status === pipelineFilter;
  });

  return (
    <div className="min-h-screen bg-[#F5F5F7] text-[#1D1D1F] flex flex-row selection:bg-[#0071E3]/20 selection:text-[#0071E3] font-sans antialiased">
      {/* Toast Notification */}
      {toastMessage && (
        <div className="fixed bottom-6 left-1/2 -translate-x-1/2 z-50 w-max max-w-[min(28rem,calc(100vw-2rem))] bg-white border border-[#E5E7EB] text-[#1D1D1F] px-4 py-3 rounded-2xl shadow-xl flex items-center gap-2.5 text-xs animate-in slide-in-from-bottom duration-200">
          {toastTone === "error" || toastMessage.startsWith("Not queued")
            ? <ShieldAlert className="w-4 h-4 text-[#FF9500] shrink-0" />
            : <CheckCircle2 className="w-4 h-4 text-[#34C759] shrink-0" />}
          <span className="font-medium">{toastMessage}</span>
        </div>
      )}

      {/* Hidden File Input */}
      <input
        type="file"
        ref={fileInputRef}
        onChange={handleFileUpload}
        accept=".pdf,.docx,.txt,.png,.jpg,.jpeg,.webp"
        className="hidden"
      />

      {/* LEFT SIDEBAR */}
      <aside className="w-64 bg-white border-r border-[#E5E7EB] flex flex-col justify-between p-4 select-none shrink-0 min-h-screen z-20">
        <div className="space-y-6">
          {/* Logo */}
          <div className="flex items-center gap-3 px-2 py-1">
            <div className="w-9 h-9 rounded-full bg-[#0071E3]/10 text-[#0071E3] flex items-center justify-center font-bold">
              <Briefcase className="w-4 h-4" />
            </div>
            <div>
              <div className="flex items-center gap-1.5">
                <span className="text-sm font-bold text-[#1D1D1F] tracking-tight leading-none">
                  JobPilot
                </span>
                <span className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-[#F5F5F7] text-[#6E6E73] border border-[#E5E7EB]">
                  v1.0
                </span>
              </div>
              <span className="text-[11px] text-[#6E6E73] font-normal block mt-1">
                Application Automation
              </span>
            </div>
          </div>

          {/* Navigation Links */}
          <nav className="space-y-1 text-[13px] font-medium">
            <button
              onClick={() => setCurrentTab("dashboard")}
              className={`w-full flex items-center gap-3 px-3.5 py-2.5 rounded-full transition cursor-pointer text-left ${
                currentTab === "dashboard"
                  ? "bg-[#0071E3]/10 text-[#0071E3] font-semibold"
                  : "text-[#1D1D1F] hover:bg-[#F5F5F7]"
              }`}
            >
              <BarChart3 className={`w-4 h-4 ${currentTab === "dashboard" ? "text-[#0071E3]" : "text-[#6E6E73]"}`} />
              <span>Dashboard</span>
            </button>

            <button
              onClick={() => setCurrentTab("jobs")}
              className={`w-full flex items-center justify-between px-3.5 py-2.5 rounded-full transition cursor-pointer text-left ${
                currentTab === "jobs"
                  ? "bg-[#0071E3]/10 text-[#0071E3] font-semibold"
                  : "text-[#1D1D1F] hover:bg-[#F5F5F7]"
              }`}
            >
              <div className="flex items-center gap-3">
                <Target className={`w-4 h-4 ${currentTab === "jobs" ? "text-[#0071E3]" : "text-[#6E6E73]"}`} />
                <span>Job Openings</span>
              </div>
              {jobTotal > 0 && (
                <span className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-[#F5F5F7] text-[#6E6E73] border border-[#E5E7EB] font-medium">
                  {jobTotal.toLocaleString()}
                </span>
              )}
            </button>

            <button
              onClick={() => setCurrentTab("loops")}
              className={`w-full flex items-center justify-between px-3.5 py-2.5 rounded-full transition cursor-pointer text-left ${
                currentTab === "loops"
                  ? "bg-[#0071E3]/10 text-[#0071E3] font-semibold"
                  : "text-[#1D1D1F] hover:bg-[#F5F5F7]"
              }`}
            >
              <div className="flex items-center gap-3">
                <Activity className={`w-4 h-4 ${currentTab === "loops" ? "text-[#0071E3]" : "text-[#6E6E73]"}`} />
                <span>Search Loops</span>
              </div>
              <span className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-[#F5F5F7] text-[#6E6E73] border border-[#E5E7EB]">
                Campaigns
              </span>
            </button>

            <button
              onClick={() => setCurrentTab("pipeline")}
              className={`w-full flex items-center justify-between px-3.5 py-2.5 rounded-full transition cursor-pointer text-left ${
                currentTab === "pipeline"
                  ? "bg-[#0071E3]/10 text-[#0071E3] font-semibold"
                  : "text-[#1D1D1F] hover:bg-[#F5F5F7]"
              }`}
            >
              <div className="flex items-center gap-3">
                <Layers className={`w-4 h-4 ${currentTab === "pipeline" ? "text-[#0071E3]" : "text-[#6E6E73]"}`} />
                <span>Application Queue</span>
              </div>
              <div className="flex items-center gap-1.5">
                {queueSize > 0 && (
                  <span className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-[#F5F5F7] text-[#1D1D1F] border border-[#E5E7EB] font-semibold">
                    {queueSize}
                  </span>
                )}
                {applications.some((a) => a.status === "RUNNING") && (
                  <span className="w-2 h-2 rounded-full bg-[#0071E3] animate-pulse" />
                )}
              </div>
            </button>

            <button
              onClick={() => setCurrentTab("interventions")}
              className={`w-full flex items-center justify-between px-3.5 py-2.5 rounded-full transition cursor-pointer text-left ${
                currentTab === "interventions" || currentTab === "reviews"
                  ? "bg-[#FF9500]/15 text-[#C97700] font-semibold"
                  : "text-[#1D1D1F] hover:bg-[#F5F5F7]"
              }`}
            >
              <div className="flex items-center gap-3">
                <ShieldAlert className={`w-4 h-4 ${currentTab === "interventions" || currentTab === "reviews" ? "text-[#FF9500]" : "text-[#FF9500]/80"}`} />
                <span>Interventions</span>
              </div>
              {applications.filter((a) => needsCandidate(a.status)).length > 0 && (
                <span className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-[#FF9500]/15 text-[#C97700] border border-[#FF9500]/30 font-bold animate-pulse">
                  {applications.filter((a) => needsCandidate(a.status)).length} Action{applications.filter((a) => needsCandidate(a.status)).length > 1 ? "s" : ""}
                </span>
              )}
            </button>

            <button
              onClick={() => setCurrentTab("profile")}
              className={`w-full flex items-center gap-3 px-3.5 py-2.5 rounded-full transition cursor-pointer text-left ${
                currentTab === "profile"
                  ? "bg-[#0071E3]/10 text-[#0071E3] font-semibold"
                  : "text-[#1D1D1F] hover:bg-[#F5F5F7]"
              }`}
            >
              <User className={`w-4 h-4 ${currentTab === "profile" ? "text-[#0071E3]" : "text-[#6E6E73]"}`} />
              <span>Profile Vault</span>
            </button>
          </nav>
        </div>

        {/* Bottom Sidebar: Candidate CV Card */}
        <div className="space-y-3 pt-4 border-t border-[#E5E7EB]">
          <div className="p-3.5 bg-[#F5F5F7] rounded-xl border border-[#E5E7EB] text-xs space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-[11px] text-[#6E6E73] font-medium">Active Candidate CV</span>
              {isParsing ? (
                <span className="flex items-center gap-1 text-[10px] text-[#0071E3] font-mono">
                  <Loader2 className="w-3 h-3 animate-spin" />
                  Parsing
                </span>
              ) : (
                <span className="text-[10px] text-[#248A3D] font-mono font-medium">Ready</span>
              )}
            </div>
            <div className="flex items-center gap-2">
              <FileText className="w-4 h-4 text-[#0071E3] shrink-0" />
              <div className="truncate">
                <span className="font-semibold text-[#1D1D1F] block truncate text-[11px]">
                  {resumes[0]?.name || "No resume uploaded"}
                </span>
                <span className="text-[10px] text-[#6E6E73] block">
                  {profile.currentTitle || "Add your current title"}
                </span>
              </div>
            </div>

            <div className="flex items-center gap-1.5 pt-1">
              <button
                onClick={() => fileInputRef.current?.click()}
                disabled={isParsing}
                className="flex-1 bg-white hover:bg-[#E5E7EB] text-[#1D1D1F] py-1 rounded-full text-[10px] font-semibold border border-[#E5E7EB] transition cursor-pointer text-center"
              >
                Upload File
              </button>
            </div>
          </div>
        </div>
      </aside>

      {/* MAIN CONTENT AREA */}
      <div className="flex-1 flex flex-col min-w-0 min-h-screen">
        <ServerStatus
          onRecovered={() => {
            void fetchLiveJobs();
            void fetchOpeningTotal();
            void fetchCandidateProfile();
            void fetchPipelineStats();
            void fetchBackendApplications();
            void fetchNotifications();
            void fetchResumes();
            setLoopNews((count) => count + 1);
          }}
        />
        {/* TOP HEADER */}
        <header className="sticky top-0 z-30 flex h-16 w-full items-center justify-between border-b border-[#E5E7EB] bg-white/80 px-6 backdrop-blur-xl">
          <div className="flex items-center gap-3">
            <div className="flex items-center gap-2">
              <span className="text-xs text-[#6E6E73] font-medium">ATS Feed:</span>
              <div className="flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-mono text-[#248A3D] bg-[#34C759]/10 border border-[#34C759]/25 font-semibold">
                <span className="w-1.5 h-1.5 rounded-full bg-[#34C759] animate-pulse" />
                <span>{(openingTotal ?? jobTotal).toLocaleString()} open jobs</span>
              </div>
            </div>

            <div className="hidden md:flex items-center gap-2 pl-3 border-l border-[#E5E7EB] text-xs text-[#6E6E73]">
              <span>Candidate:</span>
              <span className="font-semibold text-[#1D1D1F]">
                {profile.firstName ? `${profile.firstName} ${profile.lastName} (${profile.currentTitle || "Candidate"})` : "Upload CV to Begin"}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-3">
            <button
              onClick={() => fileInputRef.current?.click()}
              disabled={isParsing}
              className="flex items-center gap-1.5 bg-[#0071E3] hover:bg-[#2997FF] text-white px-4 py-2 rounded-full text-xs font-semibold shadow-none transition cursor-pointer disabled:opacity-50"
            >
              {isParsing ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>Parsing CV...</span>
                </>
              ) : (
                <>
                  <Upload className="w-3.5 h-3.5" />
                  <span>Upload & Parse CV</span>
                </>
              )}
            </button>

            <button
              onClick={() => setPasteModalOpen(true)}
              className="hidden sm:flex items-center gap-1.5 bg-white hover:bg-[#F5F5F7] text-[#1D1D1F] border border-[#E5E7EB] px-3.5 py-2 rounded-full text-xs font-semibold shadow-sm transition cursor-pointer"
            >
              <FileText className="w-3.5 h-3.5 text-[#6E6E73]" />
              <span>Paste Text</span>
            </button>

            {/* Notifications */}
            <div className="relative">
              <button
                onClick={() => setIsNotificationsOpen(!isNotificationsOpen)}
                className="relative p-2.5 rounded-full bg-white hover:bg-[#F5F5F7] text-[#1D1D1F] border border-[#E5E7EB] shadow-sm transition cursor-pointer"
                title="Notifications"
              >
                <Bell className="w-4 h-4 text-[#6E6E73]" />
                {unreadCount > 0 && (
                  <span className="absolute -top-1 -right-1 w-4 h-4 rounded-full bg-[#D93025] text-white font-mono text-[9px] flex items-center justify-center font-bold">
                    {unreadCount}
                  </span>
                )}
              </button>

              {isNotificationsOpen && (
                <div className="absolute right-0 mt-2 w-80 bg-white border border-[#E5E7EB] rounded-2xl shadow-2xl p-4 z-50 text-xs space-y-2 text-[#1D1D1F]">
                  <div className="flex items-center justify-between pb-2 border-b border-[#E5E7EB]">
                    <span className="font-semibold text-[#1D1D1F]">Notifications</span>
                    <button
                      onClick={markAllNotificationsRead}
                      className="text-[10px] text-[#0071E3] hover:underline cursor-pointer font-medium"
                    >
                      Mark all read
                    </button>
                  </div>
                  <div className="max-h-72 overflow-y-auto space-y-2">
                    {notifications.length === 0 ? (
                      <p className="text-[11px] text-[#6E6E73] text-center py-4">No notifications yet.</p>
                    ) : (
                      notifications.map((n) => (
                        <div
                          key={n.id}
                          onClick={() => {
                            if (!n.readAt) {
                              fetch(`/api/v1/notifications/${n.id}/read`, { method: "PATCH" }).catch(() => {});
                              setNotifications((prev) =>
                                prev.map((item) => (item.id === n.id ? { ...item, readAt: new Date().toISOString() } : item))
                              );
                              setUnreadCount((prev) => Math.max(0, prev - 1));
                            }
                            setIsNotificationsOpen(false);
                            if (n.applicationId) {
                              router.push(`/checkpoint/${n.applicationId}`);
                            }
                          }}
                          className={`p-3 rounded-xl transition cursor-pointer hover:bg-[#F5F5F7] ${
                            n.readAt
                              ? "bg-transparent text-[#6E6E73]"
                              : "bg-[#0071E3]/5 text-[#1D1D1F] border border-[#0071E3]/20 shadow-none"
                          }`}
                        >
                          <div className="flex items-center justify-between">
                            <span className="font-semibold text-xs text-[#1D1D1F]">{n.title}</span>
                            {!n.readAt && (
                              <span className="w-1.5 h-1.5 rounded-full bg-[#0071E3] shrink-0" />
                            )}
                          </div>
                          <div className="text-xs text-[#6E6E73] mt-1 line-clamp-2 leading-relaxed">
                            {n.message}
                          </div>
                          {n.applicationId && (
                            <div className="mt-2 text-xs text-[#0071E3] font-semibold flex items-center gap-1">
                              <span>Open Checkpoint & Resume Pipeline ↗</span>
                            </div>
                          )}
                        </div>
                      ))
                    )}
                  </div>
                </div>
              )}
            </div>

            <button
              onClick={() => setCurrentTab("pipeline")}
              className="flex items-center gap-2 px-4 py-2 rounded-full bg-[#F5F5F7] hover:bg-[#E5E7EB] border border-[#E5E7EB] text-xs font-mono text-[#1D1D1F] transition cursor-pointer shadow-sm"
              title="Open Application Queue"
            >
              <Layers className="w-3.5 h-3.5 text-[#0071E3]" />
              <span className="font-semibold">{queueSize} in Queue</span>
              {applications.some((a) => a.status === "RUNNING") && (
                <span className="flex items-center gap-1 text-[10px] text-[#248A3D] font-bold">
                  <span className="w-1.5 h-1.5 rounded-full bg-[#34C759] animate-pulse" />
                  {applications.filter((a) => a.status === "RUNNING").length} Active
                </span>
              )}
            </button>
          </div>
        </header>

        {/* BODY CONTENT */}
        <main className="flex-1 p-6 pb-28 space-y-6 max-w-7xl w-full mx-auto">
          {/* APPLICATION QUEUED BANNER */}
          {queuedJobAlert && (
            <div className="bg-white border border-[#34C759]/30 rounded-2xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs shadow-[0_2px_8px_rgba(0,0,0,0.04)] animate-in fade-in duration-200">
              <div className="flex items-start sm:items-center gap-3">
                <div className="w-9 h-9 rounded-full bg-[#34C759]/10 text-[#248A3D] flex items-center justify-center shrink-0">
                  <Layers className="w-4 h-4" />
                </div>
                <div>
                  <p className="font-bold text-[#1D1D1F] text-sm">
                    Added to Application Queue: <span className="text-[#0071E3]">{queuedJobAlert.title}</span> at <span className="text-[#0071E3]">{queuedJobAlert.company}</span>
                  </p>
                  <p className="text-[#6E6E73] text-xs mt-0.5">
                    Automated Playwright form filling active • Rate-limit pacing: 4s delay per company
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  onClick={() => {
                    setCurrentTab("pipeline");
                    setQueuedJobAlert(null);
                  }}
                  className="bg-[#0071E3] hover:bg-[#2997FF] text-white font-medium px-4 py-2 rounded-full text-xs transition cursor-pointer flex items-center gap-1.5 shadow-none"
                >
                  <span>View in Queue</span>
                  <ChevronRight className="w-3.5 h-3.5" />
                </button>
                <button
                  onClick={() => setQueuedJobAlert(null)}
                  className="text-[#6E6E73] hover:text-[#1D1D1F] p-1.5 rounded-full hover:bg-[#F5F5F7] cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>
          )}
          {/* CANDIDATE MATCH ALERT BANNER */}
          {aiMatchBanner?.visible && (
            <div className="bg-white border border-[#0071E3]/25 rounded-2xl p-5 shadow-[0_1px_3px_rgba(0,0,0,0.03)] flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 animate-in fade-in duration-200">
              <div className="flex items-start gap-3">
                <div className="w-10 h-10 rounded-full bg-[#0071E3]/10 border border-[#0071E3]/20 flex items-center justify-center shrink-0 mt-0.5 text-[#0071E3]">
                  <Target className="w-5 h-5 text-[#0071E3]" />
                </div>
                <div>
                  <div className="flex items-center gap-2">
                    <span className="font-semibold text-[#1D1D1F] text-sm">
                      Candidate Profile Matched to Verified Openings
                    </span>
                    <span className="text-[11px] font-mono px-2.5 py-0.5 rounded-full bg-[#0071E3]/10 text-[#0071E3] border border-[#0071E3]/20 font-semibold">
                      {aiMatchBanner.skillsCount} Skills Aligned
                    </span>
                  </div>
                  <p className="text-xs text-[#6E6E73] mt-1 leading-relaxed">
                    Matched <strong className="text-[#1D1D1F]">{aiMatchBanner.matchesCount} relevant openings</strong> for{" "}
                    <span className="text-[#0071E3] font-semibold">{aiMatchBanner.title}</span>.
                    {aiMatchBanner.topJob && (
                      <span className="block sm:inline sm:ml-1 text-[#6E6E73]">
                        Top match: <span className="text-[#0071E3] font-medium">{aiMatchBanner.topJob}</span>
                      </span>
                    )}
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <button
                  onClick={() => setCurrentTab("jobs")}
                  className="bg-[#0071E3] hover:bg-[#2997FF] text-white text-xs font-semibold px-4 py-2 rounded-full transition cursor-pointer flex items-center gap-1.5 shadow-none"
                >
                  <span>Browse Matched Openings</span>
                  <ChevronRight className="w-3.5 h-3.5" />
                </button>
                <button
                  onClick={() => setAiMatchBanner(null)}
                  className="text-[#6E6E73] hover:text-[#1D1D1F] p-1.5 rounded-full hover:bg-[#F5F5F7] cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>
          )}

          {/* TAB 1: DASHBOARD */}
          {currentTab === "dashboard" && (
            <div className="space-y-6">
              {/* INTERVENTIONS REQUIRED BANNER */}
              {applications.some((a) => needsCandidate(a.status)) && (
                <div className="rounded-2xl border border-[#FF9500]/30 bg-white p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4 shadow-[0_1px_3px_rgba(0,0,0,0.03)]">
                  <div className="flex items-center gap-3.5">
                    <div className="w-10 h-10 rounded-full bg-[#FF9500]/10 text-[#C97700] border border-[#FF9500]/25 flex items-center justify-center shrink-0">
                      <ShieldAlert className="w-5 h-5" />
                    </div>
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="text-sm font-semibold text-[#1D1D1F]">Action Required: Applications Paused at Checkpoints</span>
                        <span className="px-2.5 py-0.5 rounded-full text-[10px] font-mono font-bold bg-[#FF9500]/15 text-[#C97700] border border-[#FF9500]/30 animate-pulse">
                          {applications.filter((a) => needsCandidate(a.status)).length} Pending
                        </span>
                      </div>
                      <p className="text-xs text-[#6E6E73] mt-0.5 leading-relaxed">
                        Playwright automation requires your confirmation for security challenges, CAPTCHAs, or screening answers to continue the pipeline.
                      </p>
                    </div>
                  </div>
                  <button
                    onClick={() => setCurrentTab("interventions")}
                    className="px-5 py-2.5 rounded-full text-xs font-semibold text-white bg-[#0071E3] hover:bg-[#2997FF] transition cursor-pointer flex items-center gap-2 shrink-0 self-start sm:self-auto shadow-none"
                  >
                    <span>Review & Fix Checkpoints</span>
                    <ArrowUpRight className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}

              {/* Executive Metrics Overview */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
                <div className="bg-white p-5 rounded-2xl border border-[#E5E7EB] shadow-[0_1px_3px_rgba(0,0,0,0.03)] space-y-1">
                  <span className="text-[12px] text-[#6E6E73] font-medium block">Open jobs collected</span>
                  <span className="text-3xl font-semibold text-[#1D1D1F] tracking-tight block font-mono">{(openingTotal ?? jobTotal).toLocaleString()}</span>
                </div>

                <div className="bg-white p-5 rounded-2xl border border-[#E5E7EB] shadow-[0_1px_3px_rgba(0,0,0,0.03)] space-y-1">
                  <span className="text-[12px] text-[#6E6E73] font-medium block">Applications Submitted</span>
                  <span className="text-3xl font-semibold text-[#0071E3] tracking-tight block font-mono">
                    {applications.filter((a) => a.status === "SUBMITTED").length}
                  </span>
                </div>

                <div className="bg-white p-5 rounded-2xl border border-[#E5E7EB] shadow-[0_1px_3px_rgba(0,0,0,0.03)] space-y-1">
                  <span className="text-[12px] text-[#6E6E73] font-medium block">In Pipeline (Active)</span>
                  <span className="text-3xl font-semibold text-[#FF9500] tracking-tight block font-mono">
                    {queueSize}
                  </span>
                </div>

                <div className="bg-white p-5 rounded-2xl border border-[#E5E7EB] shadow-[0_1px_3px_rgba(0,0,0,0.03)] space-y-1">
                  <span className="text-[12px] text-[#6E6E73] font-medium block">Extracted Skills</span>
                  <span className="text-3xl font-semibold text-[#1D1D1F] tracking-tight block font-mono">{profile.skills.length}</span>
                </div>
              </div>

              {/* RESUME PARSER & ATS MATCHING STUDIO */}
              <div className="bg-white rounded-2xl border border-[#E5E7EB] p-8 shadow-[0_1px_3px_rgba(0,0,0,0.03)] relative overflow-hidden">
                <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-center">
                  <div className="lg:col-span-7 space-y-4">
                    <div className="flex items-center gap-2">
                      <span className="text-[11px] font-mono px-3 py-1 rounded-full bg-[#0071E3]/10 text-[#0071E3] border border-[#0071E3]/20 font-semibold uppercase tracking-wider">
                        Resume & Profile Intelligence
                      </span>
                    </div>

                    <h2 className="text-2xl sm:text-3xl font-semibold text-[#1D1D1F] tracking-tight">
                      Candidate Sourcing & Automatic ATS Pipeline
                    </h2>
                    <p className="text-sm text-[#6E6E73] leading-relaxed max-w-xl">
                      Upload your resume in PDF, DOCX, or TXT. Automatically extracts candidate skills, experience, and education, synchronizing with your profile vault for automated ATS application submission across Greenhouse, Lever, Ashby, and Workday.
                    </p>

                    <div className="flex flex-wrap items-center gap-3 pt-2">
                      <button
                        onClick={() => fileInputRef.current?.click()}
                        disabled={isParsing}
                        className="bg-[#0071E3] hover:bg-[#2997FF] text-white text-xs font-semibold px-5 py-2.5 rounded-full transition cursor-pointer flex items-center gap-2 shadow-none disabled:opacity-50"
                      >
                        {isParsing ? (
                          <>
                            <Loader2 className="w-4 h-4 animate-spin" />
                            <span>Parsing Resume...</span>
                          </>
                        ) : (
                          <>
                            <Upload className="w-4 h-4" />
                            <span>Upload Resume (.pdf, .docx, .txt)</span>
                          </>
                        )}
                      </button>

                      <button
                        onClick={() => setPasteModalOpen(true)}
                        className="bg-transparent hover:bg-[#F5F5F7] text-[#0066CC] hover:text-[#0071E3] text-xs font-medium px-4 py-2.5 rounded-full border border-transparent hover:border-[#E5E7EB] transition cursor-pointer"
                      >
                        Paste Text
                      </button>
                    </div>
                  </div>

                  {/* Parsed Candidate Summary Card */}
                  <div className="lg:col-span-5 bg-[#F5F5F7] border border-[#E5E7EB] rounded-2xl p-5 space-y-3.5">
                    <div className="flex items-center justify-between pb-2 border-b border-[#E5E7EB]">
                      <span className="text-xs font-semibold text-[#1D1D1F]">Candidate Profile Vault</span>
                    </div>

                    {profile.firstName ? (
                      <div className="space-y-1">
                        <div className="font-semibold text-[#1D1D1F] text-base">
                          {profile.firstName} {profile.lastName}
                        </div>
                        <div className="text-xs text-[#0071E3] font-medium">
                          {profile.currentTitle || "Add your current title"}
                        </div>
                        <div className="text-xs text-[#6E6E73]">
                          {[profile.yearsOfExperience != null && `${profile.yearsOfExperience} yrs exp`, profile.city, profile.noticePeriodDays != null && `Notice: ${profile.noticePeriodDays} days`].filter(Boolean).join(" • ")}
                        </div>
                      </div>
                    ) : (
                      <div className="py-2 text-center text-[#6E6E73] text-xs">
                        No candidate profile parsed yet. Upload or paste your CV above to extract your skills and experience.
                      </div>
                    )}

                    {/* Skill chips */}
                    <div className="space-y-1.5 pt-1">
                      <span className="text-[10px] text-[#6E6E73] uppercase font-mono font-medium block">
                        Extracted Skills ({profile.skills.length}):
                      </span>
                      <div className="flex flex-wrap gap-1.5 max-h-24 overflow-y-auto">
                        {profile.skills.slice(0, 10).map((skill) => (
                          <span
                            key={skill}
                            className="text-[11px] px-2.5 py-0.5 rounded-full bg-white text-[#1D1D1F] border border-[#E5E7EB] font-mono font-medium"
                          >
                            {skill}
                          </span>
                        ))}
                      </div>
                    </div>

                    <div className="pt-2 border-t border-[#E5E7EB] flex items-center justify-between text-xs">
                      <span className="text-[#6E6E73] text-[11px]">Match Score on Live Jobs:</span>
                      <span className="font-mono font-semibold text-[#0071E3]">
                        {jobs.some((j: JobOpening) => typeof j.matchScore === "number")
                          ? `${Math.round(
                              jobs.filter((j: JobOpening) => typeof j.matchScore === "number").reduce((acc: number, j: JobOpening) => acc + (j.matchScore || 0), 0) /
                                jobs.filter((j: JobOpening) => typeof j.matchScore === "number").length
                            )}% Avg`
                          : "Needs your profile"}
                      </span>
                    </div>
                  </div>
                </div>
              </div>

              {/* Priority Tier Breakdown & Live Matches Preview */}
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
                <div className="lg:col-span-5 bg-white p-6 rounded-2xl border border-[#E5E7EB] shadow-[0_1px_3px_rgba(0,0,0,0.03)] space-y-5">
                  <div className="flex items-center justify-between pb-3 border-b border-[#E5E7EB]">
                    <div className="flex items-center gap-2">
                      <Target className="w-4 h-4 text-[#0071E3]" />
                      <span className="text-sm font-semibold text-[#1D1D1F]">Tier Breakdown</span>
                    </div>
                    <span className="text-[11px] text-[#6E6E73] font-mono">Openings in the current search</span>
                  </div>

                  {(() => {
                    const { TIER_1_MNC: t1, TIER_2_UNICORN: t2, REMOTE: t3 } = jobCategories;
                    const totalTiers = t1 + t2 + t3 || 1;

                    const p1 = Math.round((t1 / totalTiers) * 100);
                    const p2 = Math.min(100, p1 + Math.round((t2 / totalTiers) * 100));

                    const donutBackground = `conic-gradient(#0071E3 0% ${p1}%, #2997FF ${p1}% ${p2}%, #34C759 ${p2}% 100%)`;

                    return (
                      <>
                        <div className="relative flex flex-col items-center justify-center py-4">
                          <div
                            className="relative w-44 h-44 rounded-full flex items-center justify-center shadow-sm"
                            style={{ background: donutBackground }}
                          >
                            <div className="w-28 h-28 rounded-full bg-white flex flex-col items-center justify-center shadow-inner text-center border border-[#E5E7EB]">
                              <span className="text-[10px] text-[#6E6E73] font-medium uppercase font-mono">Shown</span>
                              <span className="text-xl font-bold text-[#1D1D1F] font-mono mt-0.5">
                                {(t1 + t2 + t3).toLocaleString()}
                              </span>
                            </div>
                          </div>
                        </div>

                        <div className="space-y-2 pt-2 border-t border-[#E5E7EB] text-xs">
                          <div className="flex items-center justify-between text-[#1D1D1F]">
                            <div className="flex items-center gap-2">
                              <div className="w-2.5 h-2.5 rounded-full bg-[#0071E3]" />
                              <span>MNCs</span>
                            </div>
                            <span className="font-mono font-semibold text-[#1D1D1F]">{t1}</span>
                          </div>

                          <div className="flex items-center justify-between text-[#1D1D1F]">
                            <div className="flex items-center gap-2">
                              <div className="w-2.5 h-2.5 rounded-full bg-[#2997FF]" />
                              <span>Semi-MNCs</span>
                            </div>
                            <span className="font-mono font-semibold text-[#1D1D1F]">{t2}</span>
                          </div>

                          <div className="flex items-center justify-between text-[#1D1D1F]">
                            <div className="flex items-center gap-2">
                              <div className="w-2.5 h-2.5 rounded-full bg-[#34C759]" />
                              <span>Remote</span>
                            </div>
                            <span className="font-mono font-semibold text-[#1D1D1F]">{t3}</span>
                          </div>
                        </div>
                      </>
                    );
                  })()}
                </div>

                {/* Right Card: Live Matched Openings Table */}
                <div className="lg:col-span-7 bg-white p-6 rounded-2xl border border-[#E5E7EB] shadow-[0_1px_3px_rgba(0,0,0,0.03)] space-y-4">
                  <div className="flex items-center justify-between pb-3 border-b border-[#E5E7EB]">
                    <div>
                      <h3 className="text-sm font-semibold text-[#1D1D1F]">Top Matched Openings</h3>
                      <p className="text-[11px] text-[#6E6E73]">Ranked by skills and seniority alignment</p>
                    </div>

                    <button
                      onClick={() => setCurrentTab("jobs")}
                      className="bg-[#F5F5F7] hover:bg-[#E5E7EB] text-[#1D1D1F] border border-[#E5E7EB] text-xs font-medium px-3.5 py-1.5 rounded-full transition cursor-pointer flex items-center gap-1"
                    >
                      <span>View All ({jobTotal.toLocaleString()})</span>
                      <ChevronRight className="w-3.5 h-3.5" />
                    </button>
                  </div>

                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead>
                        <tr className="border-b border-[#E5E7EB] text-[#6E6E73] font-mono text-[10px] uppercase">
                          <th className="py-2.5 font-medium">Job Title & Score</th>
                          <th className="py-2.5 font-medium">Company</th>
                          <th className="py-2.5 font-medium">Location</th>
                          <th className="py-2.5 font-medium text-right">Actions</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#E5E7EB]">
                        {jobs.slice(0, 6).map((job) => (
                          <tr
                            key={job.id}
                            onClick={() => setSelectedJobForDetails(job)}
                            className="hover:bg-[#F5F5F7]/80 transition cursor-pointer group"
                            title="Click to view full role requirements, tech stack, and job details"
                          >
                            <td className="py-3 font-semibold text-[#1D1D1F] pr-2">
                              <div className="flex items-center gap-2">
                                <span className="truncate max-w-[180px] group-hover:text-[#0071E3] transition-colors">{job.title}</span>
                                {typeof job.matchScore === "number" ? (
                                  <span className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-[#0071E3]/10 text-[#0071E3] border border-[#0071E3]/20 font-semibold">
                                    {job.matchScore}%
                                  </span>
                                ) : (
                                  <span className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-[#F5F5F7] text-[#6E6E73] border border-[#E5E7EB]">
                                    Live
                                  </span>
                                )}
                              </div>
                              {job.salaryINR && job.salaryINR !== "Undisclosed by Employer" && (
                                <span className="text-[10px] text-[#6E6E73] block font-normal mt-0.5">
                                  {job.salaryINR}
                                </span>
                              )}
                            </td>
                            <td className="py-3 text-[#1D1D1F]">
                              <div className="font-medium text-[#1D1D1F]">{job.company}</div>
                              <span className="text-[9px] font-mono px-2 py-0.5 rounded-full bg-[#F5F5F7] text-[#6E6E73] border border-[#E5E7EB] inline-block mt-0.5">
                                {job.categoryLabel}
                              </span>
                            </td>
                            <td className="py-3 text-[#6E6E73] text-[11px] truncate max-w-[110px]">
                              {job.location}
                            </td>
                            <td className="py-3 text-right" onClick={(e) => e.stopPropagation()}>
                              <div className="flex items-center justify-end gap-1.5">
                                <button
                                  onClick={() => setSelectedJobForDetails(job)}
                                  className="bg-white hover:bg-[#F5F5F7] text-[#1D1D1F] border border-[#E5E7EB] font-medium px-2.5 py-1 rounded-full text-[11px] transition cursor-pointer flex items-center gap-1"
                                  title="View full job details"
                                >
                                  <Eye className="w-3 h-3 text-[#6E6E73]" />
                                  <span>Details</span>
                                </button>
                                <button
                                  onClick={() => handleTailorResumeForJob(job)}
                                  className="bg-white hover:bg-[#0071E3]/5 text-[#0071E3] border border-[#0071E3]/30 font-medium px-2.5 py-1 rounded-full text-[11px] transition cursor-pointer flex items-center gap-1"
                                  title="Tailor resume for this job"
                                >
                                  <FileText className="w-3 h-3 text-[#0071E3]" />
                                  <span>Tailor</span>
                                </button>
                                {job.autoApply !== false ? (
<button
                                  onClick={() => handleApply(job)}
                                  className="bg-[#0071E3] hover:bg-[#2997FF] text-white font-semibold px-3 py-1 rounded-full text-[11px] transition cursor-pointer shadow-none"
                                >
                                  Auto-Apply
                                </button>) : (
<a href={job.canonicalUrl || job.url} target="_blank" rel="noreferrer" title="Auto-apply is not available for this job" className="text-white font-semibold rounded-full bg-[#1D1D1F] hover:bg-[#424245] transition inline-flex items-center gap-1.5 whitespace-nowrap px-3 py-1 text-[11px]"><span>Apply on site</span></a>
)}
                              </div>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* TAB 2: VERIFIED JOBS */}
          {currentTab === "jobs" && (
            <div className="space-y-6">
              {/* Filter Toolbar */}
              <div className="bg-white rounded-2xl border border-[#E5E7EB] p-6 shadow-[0_1px_3px_rgba(0,0,0,0.03)] space-y-4">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div>
                    <h2 className="text-base font-semibold text-[#1D1D1F] flex items-center gap-2">
                      <Target className="w-5 h-5 text-[#0071E3]" />
                      <span>Job Openings</span>
                    </h2>
                    <p className="text-xs text-[#6E6E73] mt-0.5">
                      {showAllJobs ? "Every opening collected from employers' own career sites, including ones that don't fit your profile." : "Open jobs from employers' own career sites that fit your profile. Without a location, results are for India and remote work open to India."}
                    </p>
                  </div>

                  <div className="flex items-center gap-2">
                    <div className="relative">
                      <Search className="w-3.5 h-3.5 absolute left-3.5 top-1/2 -translate-y-1/2 text-[#6E6E73]" />
                      <input
                        type="text"
                        placeholder="Search roles or skills (e.g. Full Stack)..."
                        value={searchQuery}
                        onChange={(e) => setSearchQuery(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            fetchLiveJobs();
                          }
                        }}
                        className="pl-9 pr-3.5 py-2 text-xs bg-white border border-[#E5E7EB] rounded-full text-[#1D1D1F] placeholder-[#6E6E73] w-60 sm:w-72 focus:outline-none focus:border-[#0071E3] focus:ring-2 focus:ring-[#0071E3]/15 transition"
                      />
                    </div>
                    <div className="relative">
                      <MapPin className="w-3.5 h-3.5 absolute left-3.5 top-1/2 -translate-y-1/2 text-[#6E6E73]" />
                      <input
                        type="text"
                        aria-label="Location"
                        placeholder="City, country, Remote or Anywhere"
                        value={locationQuery}
                        onChange={(e) => setLocationQuery(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") fetchLiveJobs();
                        }}
                        className="pl-9 pr-3.5 py-2 text-xs bg-white border border-[#E5E7EB] rounded-full text-[#1D1D1F] placeholder-[#6E6E73] w-44 sm:w-52 focus:outline-none focus:border-[#0071E3] focus:ring-2 focus:ring-[#0071E3]/15 transition"
                      />
                    </div>
                    <button
                      onClick={() => fetchLiveJobs()}
                      disabled={loadingJobs}
                      className="px-4 py-2 text-xs font-semibold bg-[#0071E3] hover:bg-[#2997FF] text-white rounded-full transition flex items-center gap-1.5 cursor-pointer shadow-none disabled:opacity-50"
                      title="Search all openings"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${loadingJobs ? "animate-spin" : ""}`} />
                      <span>Search</span>
                    </button>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-[#E5E7EB] text-xs">
                  <span className="text-[#6E6E73] font-medium">Filter:</span>
                  {[
                    { id: "ALL", label: "All Openings" },
                    { id: "TIER_1_MNC", label: "MNCs" },
                    { id: "TIER_2_UNICORN", label: "Semi-MNCs" },
                    { id: "REMOTE", label: "Remote" },
                  ].map((tab) => (
                    <button
                      key={tab.id}
                      aria-pressed={categoryFilter === tab.id}
                      onClick={() => { setCategoryFilter(tab.id); fetchLiveJobs(undefined, undefined, undefined, tab.id); }}
                      className={`px-3.5 py-1.5 rounded-full font-medium transition cursor-pointer text-xs ${
                        categoryFilter === tab.id
                          ? "bg-[#0071E3] text-white shadow-none"
                          : "bg-[#F5F5F7] text-[#1D1D1F] hover:bg-[#E5E7EB] border border-[#E5E7EB]"
                      }`}
                    >
                      {tab.label}
                    </button>
                  ))}

                  <div className="ml-auto flex items-center gap-3 text-[11px] text-[#6E6E73]">
                    <span>
                      Showing <strong className="text-[#1D1D1F]">{jobs.length.toLocaleString()}</strong> of {jobTotal.toLocaleString()}
                      {!showAllJobs && hiddenJobs > 0 && `, ${hiddenJobs.toLocaleString()} unsuitable hidden`}
                    </span>
                    <button onClick={toggleAllJobs} disabled={loadingJobs} className="cursor-pointer font-semibold text-[#0066CC] hover:underline disabled:opacity-50">
                      {showAllJobs ? "Show only jobs that fit" : "Show all"}
                    </button>
                  </div>
                </div>
              </div>

              {/* Jobs List */}
              <div className="space-y-3">
                {loadingJobs ? (
                  <div className="bg-white rounded-2xl border border-[#E5E7EB] p-12 text-center space-y-3 shadow-[0_1px_3px_rgba(0,0,0,0.03)]">
                    <Loader2 className="w-8 h-8 text-[#0071E3] animate-spin mx-auto" />
                    <p className="text-sm font-semibold text-[#1D1D1F]">Searching openings...</p>
                    <p className="text-xs text-[#6E6E73]">Google, Microsoft, Amazon, Apple, Workday employers, Greenhouse, Lever, Ashby and more</p>
                  </div>
                ) : jobsError ? (
                  <div role="alert" className="bg-white rounded-2xl border border-[#D93025]/25 p-8 text-center space-y-3">
                    <p className="text-sm font-semibold text-[#1D1D1F]">{jobsError}</p>
                    <button onClick={() => fetchLiveJobs()} className="text-xs font-semibold bg-[#0071E3] hover:bg-[#2997FF] text-white px-4 py-2 rounded-full transition cursor-pointer">Try again</button>
                  </div>
                ) : jobs.length === 0 ? (
                  <div className="bg-white rounded-2xl border border-[#E5E7EB] p-12 text-center space-y-3 shadow-[0_1px_3px_rgba(0,0,0,0.03)]">
                    <Target className="w-8 h-8 text-[#6E6E73] mx-auto" />
                    <p className="text-sm font-semibold text-[#1D1D1F]">No openings match your current search criteria</p>
                    <p className="text-xs text-[#6E6E73] max-w-sm mx-auto">Try clearing your keyword filter or search across all verified openings.</p>
                    <button
                      onClick={() => { setSearchQuery(""); setLocationQuery(""); setCategoryFilter("ALL"); setShowAllJobs(false); fetchLiveJobs("", "", false, "ALL"); }}
                      className="text-xs font-semibold bg-[#0071E3] hover:bg-[#2997FF] text-white px-4 py-2 rounded-full transition cursor-pointer inline-flex items-center gap-1.5"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                      <span>Reset Filters & Reload</span>
                    </button>
                  </div>
                ) : (
                  jobs.map((job) => (
                  <div
                    key={job.id}
                    className="bg-white rounded-2xl border border-[#E5E7EB] hover:border-[#0071E3]/40 p-5 shadow-[0_1px_3px_rgba(0,0,0,0.03)] hover:shadow-[0_4px_12px_rgba(0,0,0,0.04)] transition flex flex-col md:flex-row md:items-center justify-between gap-4 group"
                  >
                    <div
                      className="space-y-2 max-w-2xl cursor-pointer"
                      onClick={() => setSelectedJobForDetails(job)}
                      title="Click to view full role details & requirements"
                    >
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-semibold text-[#1D1D1F] text-base group-hover:text-[#0071E3] transition-colors">{job.title}</span>

                        <span className="text-[10px] font-mono px-2.5 py-0.5 rounded-full font-medium bg-[#F5F5F7] text-[#6E6E73] border border-[#E5E7EB]">
                          {job.categoryLabel}
                        </span>

                        {typeof job.matchScore === "number" ? (
                          <span className="text-[10px] font-mono px-2.5 py-0.5 rounded-full bg-[#34C759]/10 text-[#248A3D] border border-[#34C759]/25 flex items-center gap-1 font-semibold">
                            <Check className="w-3 h-3 text-[#248A3D]" />
                            {job.matchScore}% Match
                          </span>
                        ) : (
                          <span className="text-[10px] font-mono px-2.5 py-0.5 rounded-full bg-[#F5F5F7] text-[#6E6E73] border border-[#E5E7EB] flex items-center gap-1">
                            Verified ATS
                          </span>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-3 text-xs text-[#6E6E73]">
                        <span className="font-semibold text-[#1D1D1F] flex items-center gap-1">
                          <Building2 className="w-3.5 h-3.5 text-[#0071E3]" />
                          {job.company}
                        </span>
                        <span>•</span>
                        <span>{job.location}</span>
                        {job.salaryINR && job.salaryINR !== "Undisclosed by Employer" && (
                          <>
                            <span>•</span>
                            <span className="font-mono text-[#1D1D1F] font-semibold">{job.salaryINR}</span>
                          </>
                        )}
                        <span>•</span>
                        <span className="text-[10px] font-mono uppercase text-[#6E6E73]">{job.atsProvider}</span>
                      </div>

                      {job.unsuitableReason && <p className="text-xs text-[#A15C00]">{job.unsuitableReason}</p>}

                      <div className="flex flex-wrap gap-1.5 pt-1">
                        {job.tags.slice(0, 6).map((tag) => (
                          <span
                            key={tag}
                            className="text-[11px] bg-[#F5F5F7] text-[#1D1D1F] px-2.5 py-0.5 rounded-full border border-[#E5E7EB] font-mono"
                          >
                            {tag}
                          </span>
                        ))}
                      </div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        onClick={() => setSelectedJobForDetails(job)}
                        className="text-xs bg-white hover:bg-[#F5F5F7] text-[#1D1D1F] font-medium px-3.5 py-2 rounded-full border border-[#E5E7EB] transition flex items-center gap-1.5 cursor-pointer"
                        title="View role description, requirements & matched skills"
                      >
                        <Eye className="w-3.5 h-3.5 text-[#6E6E73]" />
                        <span>Details</span>
                      </button>

                      {job.canonicalUrl && (
                        <a
                          href={job.canonicalUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="text-xs bg-white hover:bg-[#F5F5F7] text-[#6E6E73] hover:text-[#1D1D1F] font-medium px-3.5 py-2 rounded-full border border-[#E5E7EB] transition flex items-center gap-1"
                          title="Open official ATS career board"
                        >
                          <span>ATS Portal</span>
                          <ExternalLink className="w-3 h-3 text-[#6E6E73]" />
                        </a>
                      )}

                      <button
                        onClick={() => handleTailorResumeForJob(job)}
                        className="text-xs bg-white hover:bg-[#0071E3]/5 text-[#0071E3] border border-[#0071E3]/30 font-medium px-3.5 py-2 rounded-full transition cursor-pointer flex items-center gap-1.5"
                      >
                        <FileText className="w-3.5 h-3.5" />
                        <span>Tailor Resume</span>
                      </button>

                      {job.autoApply !== false ? (
<button
                        onClick={() => handleApply(job)}
                        disabled={isApplying}
                        className="text-xs bg-[#0071E3] hover:bg-[#2997FF] text-white font-semibold px-4 py-2 rounded-full transition cursor-pointer flex items-center gap-1.5 shadow-none disabled:opacity-50"
                      >
                        <Zap className="w-3.5 h-3.5" />
                        <span>Auto-Apply</span>
                      </button>) : (
<a href={job.canonicalUrl || job.url} target="_blank" rel="noreferrer" title="Auto-apply is not available for this job" className="text-white font-semibold rounded-full bg-[#1D1D1F] hover:bg-[#424245] transition inline-flex items-center gap-1.5 px-4 py-2 text-xs"><span>Apply on site</span><ExternalLink className="w-3.5 h-3.5" /></a>
)}
                    </div>
                  </div>
                ))
              )}
                {!loadingJobs && !jobsError && jobs.length < jobTotal && (
                  <button onClick={() => fetchLiveJobs(undefined, undefined, undefined, undefined, jobPage + 1)} disabled={loadingMore} className="mx-auto block rounded-full border border-[#D2D2D7] bg-white px-5 py-2 text-xs font-medium text-[#1D1D1F] transition hover:bg-[#F5F5F7] disabled:opacity-50">
                    {loadingMore ? "Loading..." : "Show more"}
                  </button>
                )}
              </div>
            </div>
          )}

          {/* TAB 3: APPLICATION QUEUE */}
          {currentTab === "pipeline" && (
            <div className="space-y-6">
              <div className="bg-white rounded-2xl border border-[#E5E7EB] p-6 shadow-[0_1px_3px_rgba(0,0,0,0.03)] space-y-4">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div>
                    <h2 className="text-base font-semibold text-[#1D1D1F] flex items-center gap-2">
                      <Layers className="w-5 h-5 text-[#0071E3]" />
                      <span>Application Queue & Automation Status</span>
                    </h2>
                    <p className="text-xs text-[#6E6E73] mt-0.5">
                      Tracks real submissions, Playwright automated ATS form filling, and human verification checkpoints.
                    </p>
                  </div>

                  <div className="flex items-center gap-2.5">
                    <div className="flex items-center gap-1.5 px-3 py-1 rounded-full bg-[#F5F5F7] border border-[#E5E7EB] text-[#1D1D1F] text-xs font-mono">
                      <Zap className="w-3.5 h-3.5 text-[#0071E3]" />
                      <span>{pipelineStats ? `${pipelineStats.appliedTodayCount} of ${pipelineStats.maxDailyQueue} queued today` : "Loading limit"}</span>
                    </div>
                    <button
                      onClick={cleanUpApplications}
                      disabled={isCleaning}
                      title="Check every saved and queued job with its employer, and remove closed or unsuitable ones"
                      className="text-xs text-[#1D1D1F] hover:bg-[#F5F5F7] flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-white border border-[#E5E7EB] cursor-pointer transition disabled:opacity-50"
                    >
                      {isCleaning ? <Loader2 className="w-3.5 h-3.5 animate-spin text-[#6E6E73]" /> : <ShieldCheck className="w-3.5 h-3.5 text-[#6E6E73]" />}
                      <span>{isCleaning ? "Checking jobs..." : "Remove closed jobs"}</span>
                    </button>
                    <button
                      onClick={fetchBackendApplications}
                      className="text-xs text-[#1D1D1F] hover:bg-[#F5F5F7] flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-white border border-[#E5E7EB] cursor-pointer transition"
                    >
                      <RefreshCw className="w-3.5 h-3.5 text-[#6E6E73]" />
                      <span>Sync Queue</span>
                    </button>
                  </div>
                </div>

                {/* Queue Status Filter Pills */}
                <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-[#E5E7EB] text-xs">
                  <span className="text-[#6E6E73] font-medium">Stage:</span>
                  {[
                    { id: "IN_QUEUE", label: `In Queue (${queueSize})` },
                    { id: "QUEUED", label: `Queued (${countOf("QUEUED")})` },
                    { id: "RUNNING", label: `Form Filling (${countOf("RUNNING")})` },
                    { id: "NEEDS_SIGN_IN", label: `Sign In First (${countOf("NEEDS_SIGN_IN")})` },
                    { id: "NEEDS_INTERVENTION", label: `Needs Review (${countOf("NEEDS_INTERVENTION")})` },
                    { id: "SUBMITTED", label: `Submitted (${countOf("SUBMITTED")})` },
                    { id: "SAVED", label: `Saved (${countOf("SAVED")})` },
                    { id: "FAILED", label: `Failed (${countOf("FAILED")})` },
                    { id: "ARCHIVED", label: `Removed (${countOf("ARCHIVED")})` },
                  ].map((tab) => (
                    <button
                      key={tab.id}
                      onClick={() => setPipelineFilter(tab.id)}
                      className={`px-3.5 py-1.5 rounded-full font-medium transition cursor-pointer text-xs ${
                        pipelineFilter === tab.id
                          ? "bg-[#0071E3] text-white shadow-none"
                          : "bg-[#F5F5F7] text-[#1D1D1F] hover:bg-[#E5E7EB] border border-[#E5E7EB]"
                      }`}
                    >
                      {tab.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Applications List */}
              <div className="bg-white rounded-2xl border border-[#E5E7EB] p-6 shadow-[0_1px_3px_rgba(0,0,0,0.03)] space-y-4">
                <div className="divide-y divide-[#E5E7EB]">
                  {filteredApplications.length === 0 ? (
                    <div className="text-center py-14 space-y-3">
                      <div className="w-12 h-12 rounded-full bg-[#F5F5F7] border border-[#E5E7EB] flex items-center justify-center mx-auto text-[#6E6E73]">
                        <Layers className="w-6 h-6" />
                      </div>
                      <p className="text-sm font-semibold text-[#1D1D1F]">No applications in this queue stage</p>
                      <p className="text-xs text-[#6E6E73] max-w-sm mx-auto">
Only open jobs that fit your profile can be queued. Choose one in Job Openings and press &quot;Auto-Apply&quot;.
                      </p>
                      <button
                        onClick={() => setCurrentTab("jobs")}
                        className="mt-2 bg-[#0071E3] hover:bg-[#2997FF] text-white text-xs font-semibold px-4 py-2 rounded-full transition cursor-pointer inline-flex items-center gap-1.5 shadow-none"
                      >
                        <span>Browse Verified Openings</span>
                        <ChevronRight className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ) : (
                    filteredApplications.map((app) => (
                      <div
                        key={app.id}
                        className="py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4 text-xs"
                      >
                        <div className="space-y-1.5 max-w-xl">
                          <div className="flex items-center gap-2">
                            <span className="font-semibold text-[#1D1D1F] text-sm">{app.title}</span>
                            <span className="font-normal text-[#6E6E73]">• {app.company}</span>
                            <span className={`text-[10px] font-mono font-semibold px-2.5 py-0.5 rounded-full ${
                              app.unconfirmed
                                ? "bg-[#FF9500]/15 text-[#C97700] border border-[#FF9500]/30"
                                : app.status === "SUBMITTED"
                                ? "bg-[#34C759]/10 text-[#248A3D] border border-[#34C759]/25"
                                : needsCandidate(app.status)
                                ? "bg-[#FF9500]/15 text-[#C97700] border border-[#FF9500]/30 animate-pulse"
                                : app.status === "RUNNING"
                                ? "bg-[#0071E3]/10 text-[#0071E3] border border-[#0071E3]/20"
                                : app.status === "QUEUED"
                                ? "bg-[#F5F5F7] text-[#6E6E73] border border-[#E5E7EB]"
                                : "bg-[#F5F5F7] text-[#1D1D1F]"
                            }`}>
                              {app.unconfirmed ? "Not confirmed" : TRACKER_LABELS[app.status]}
                            </span>
                          </div>

                          <div className="text-[11px] text-[#6E6E73] flex flex-wrap items-center gap-2">
                            <span className={app.status === "RUNNING" ? "text-[#0071E3] font-medium" : app.unconfirmed ? "text-[#C97700] font-medium" : app.status === "SUBMITTED" ? "text-[#248A3D] font-medium" : ""}>
                              {app.step || (app.status === "QUEUED" ? "Waiting for its turn" : "Application in queue")}
                            </span>
                            <span>•</span>
                            <span className="font-mono text-[#6E6E73]">{app.time}</span>
                            <span>•</span>
                            <span className="uppercase font-mono text-[10px] text-[#6E6E73] bg-[#F5F5F7] px-2 py-0.5 rounded-full border border-[#E5E7EB]">{app.atsProvider}</span>
                            {app.location && (
                              <>
                                <span>•</span>
                                <span className="text-[#6E6E73]">{app.location}</span>
                              </>
                            )}
                          </div>
                        </div>

                        <div className="flex items-center gap-2">
                          {needsCandidate(app.status) && (
                            <button
                              onClick={() => router.push(`/checkpoint/${app.id}`)}
                              className="bg-[#0071E3] hover:bg-[#2997FF] text-white font-semibold px-4 py-2 rounded-full text-xs transition cursor-pointer flex items-center gap-1.5 shadow-none"
                            >
                              <ShieldAlert className="w-3.5 h-3.5" />
                              <span>{app.status === "NEEDS_SIGN_IN" ? "Sign In" : "Verify & Resume"}</span>
                            </button>
                          )}

                          {app.status === "SUBMITTED" && !app.unconfirmed && (
                            <button onClick={() => router.push(`/checkpoint/${app.id}`)} className="rounded-full border border-[#E5E7EB] bg-white px-4 py-2 text-xs font-semibold text-[#0071E3] transition hover:bg-[#F5F5F7] cursor-pointer">
                              View proof
                            </button>
                          )}

                          {app.canonicalUrl && (
                            <a
                              href={app.canonicalUrl}
                              target="_blank"
                              rel="noreferrer"
                              className="text-[#6E6E73] hover:text-[#1D1D1F] p-2 rounded-full bg-white hover:bg-[#F5F5F7] border border-[#E5E7EB] transition"
                              title="Open Employer Portal"
                            >
                              <ExternalLink className="w-3.5 h-3.5" />
                            </a>
                          )}
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </div>
            </div>
          )}

          {/* TAB 4: SEARCH LOOPS VIEW */}
          {currentTab === "loops" && (
            <JobSearchLoopsView
              resumes={resumes}
              news={loopNews}
              profile={{
                fullName: `${profile.firstName} ${profile.lastName}`.trim(),
                email: profile.email,
                phone: profile.phone,
                institution: profile.institution,
                highestDegree: profile.highestDegree,
                currentCompany: profile.currentCompany,
                currentTitle: profile.currentTitle,
                educations: profile.educations,
                experiences: profile.experiences,
              }}
              onOpenPreApplyModal={() => setPreApplyModalOpen(true)}
              onSelectLoop={() => {
                setCurrentTab("jobs");
              }}
            />
          )}

          {/* TAB 5: CANDIDATE PROFILE */}
          {currentTab === "profile" && (
            <div className="space-y-6 max-w-5xl">
              <div className="bg-white rounded-2xl border border-[#E5E7EB] p-8 shadow-[0_1px_3px_rgba(0,0,0,0.03)] space-y-8">
                {/* Vault Header */}
                <div className="flex flex-wrap items-center justify-between pb-6 border-b border-[#E5E7EB] gap-4">
                  <div className="flex items-center gap-3">
                    <div className="w-10 h-10 rounded-full bg-[#0071E3]/10 text-[#0071E3] flex items-center justify-center shrink-0">
                      <User className="w-5 h-5" />
                    </div>
                    <div>
                      <h2 className="text-lg font-semibold text-[#1D1D1F] tracking-tight">
                        Candidate Profile & Autofill Vault
                      </h2>
                      <p className="text-xs text-[#6E6E73] mt-0.5">
                        Permanent credentials vault synced to PostgreSQL. Directly mapped to Greenhouse, Lever, Ashby, Workday, and custom ATS portals.
                      </p>
                    </div>
                  </div>

                  <button
                    onClick={() => saveCandidateProfile()}
                    disabled={isSavingProfile}
                    className="bg-[#0071E3] hover:bg-[#2997FF] disabled:opacity-50 text-white text-xs font-semibold px-5 py-2.5 rounded-full shadow-none transition cursor-pointer flex items-center gap-2"
                  >
                    {isSavingProfile ? (
                      <>
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        <span>Saving to Vault...</span>
                      </>
                    ) : (
                      <>
                        <Check className="w-3.5 h-3.5" />
                        <span>Save Profile Details</span>
                      </>
                    )}
                  </button>
                </div>

                {/* Section 1: Contact Details & Identity */}
                <div className="space-y-3">
                  <div className="flex items-center justify-between">
                    <h3 className="text-xs font-semibold text-[#6E6E73] uppercase tracking-wider font-mono flex items-center gap-2">
                      <FileText className="w-3.5 h-3.5 text-[#0071E3]" />
                      <span>1. Personal & Contact Information</span>
                    </h3>
                    <span className="text-[11px] text-[#6E6E73] font-mono">Mapped to ATS Applicant Identity</span>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-4 text-xs">
                    <div>
                      <label className="block text-[#1D1D1F] mb-1.5 font-medium">First Name *</label>
                      <input
                        type="text"
                        value={profile.firstName}
                        onChange={(e) => setProfile({ ...profile, firstName: e.target.value })}
                        className="w-full bg-white border border-[#E5E7EB] rounded-lg px-3.5 py-2 text-[#1D1D1F] placeholder:text-[#6E6E73]/50 focus:outline-none focus:border-[#0071E3] focus:ring-2 focus:ring-[#0071E3]/15 transition"
                      />
                    </div>

                    <div>
                      <label className="block text-[#1D1D1F] mb-1.5 font-medium">Middle Name</label>
                      <input
                        type="text"
                        value={profile.middleName || ""}
                        onChange={(e) => setProfile({ ...profile, middleName: e.target.value })}
                        placeholder="Optional"
                        className="w-full bg-white border border-[#E5E7EB] rounded-lg px-3.5 py-2 text-[#1D1D1F] placeholder:text-[#6E6E73]/50 focus:outline-none focus:border-[#0071E3] focus:ring-2 focus:ring-[#0071E3]/15 transition"
                      />
                    </div>

                    <div>
                      <label className="block text-[#1D1D1F] mb-1.5 font-medium">Last Name *</label>
                      <input
                        type="text"
                        value={profile.lastName}
                        onChange={(e) => setProfile({ ...profile, lastName: e.target.value })}
                        className="w-full bg-white border border-[#E5E7EB] rounded-lg px-3.5 py-2 text-[#1D1D1F] placeholder:text-[#6E6E73]/50 focus:outline-none focus:border-[#0071E3] focus:ring-2 focus:ring-[#0071E3]/15 transition"
                      />
                    </div>

                    <div>
                      <label className="block text-[#1D1D1F] mb-1.5 font-medium">Preferred Name</label>
                      <input
                        type="text"
                        value={profile.preferredName || ""}
                        onChange={(e) => setProfile({ ...profile, preferredName: e.target.value })}
                        placeholder={profile.firstName || "Nickname"}
                        className="w-full bg-white border border-[#E5E7EB] rounded-lg px-3.5 py-2 text-[#1D1D1F] placeholder:text-[#6E6E73]/50 focus:outline-none focus:border-[#0071E3] focus:ring-2 focus:ring-[#0071E3]/15 transition"
                      />
                    </div>

                    <div>
                      <label className="block text-[#1D1D1F] mb-1.5 font-medium">Email Address *</label>
                      <input
                        type="email"
                        value={profile.email}
                        onChange={(e) => setProfile({ ...profile, email: e.target.value })}
                        className="w-full bg-white border border-[#E5E7EB] rounded-lg px-3.5 py-2 text-[#1D1D1F] placeholder:text-[#6E6E73]/50 focus:outline-none focus:border-[#0071E3] focus:ring-2 focus:ring-[#0071E3]/15 transition"
                      />
                    </div>

                    <div>
                      <label className="block text-[#1D1D1F] mb-1.5 font-medium">Phone Number (with Country Code) *</label>
                      <input
                        type="tel"
                        value={profile.phone}
                        onChange={(e) => setProfile({ ...profile, phone: e.target.value })}
                        placeholder="+91 9876543210"
                        className="w-full bg-white border border-[#E5E7EB] rounded-lg px-3.5 py-2 text-[#1D1D1F] placeholder:text-[#6E6E73]/50 focus:outline-none focus:border-[#0071E3] focus:ring-2 focus:ring-[#0071E3]/15 font-mono transition"
                      />
                    </div>

                    <div>
                      <label className="block text-[#1D1D1F] mb-1.5 font-medium">Date of Birth</label>
                      <input
                        type="date"
                        value={profile.dateOfBirth || ""}
                        onChange={(e) => setProfile({ ...profile, dateOfBirth: e.target.value })}
                        className="w-full bg-white border border-[#E5E7EB] rounded-lg px-3.5 py-2 text-[#1D1D1F] focus:outline-none focus:border-[#0071E3] focus:ring-2 focus:ring-[#0071E3]/15 transition"
                      />
                    </div>

                    <div>
                      <label className="block text-[#1D1D1F] mb-1.5 font-medium">Gender Identity</label>
                      <select
                        value={profile.gender || ""}
                        onChange={(e) => setProfile({ ...profile, gender: e.target.value })}
                        className="w-full bg-white border border-[#E5E7EB] rounded-lg px-3.5 py-2 text-[#1D1D1F] focus:outline-none focus:border-[#0071E3] focus:ring-2 focus:ring-[#0071E3]/15 transition"
                      >
                        <option value="">Not answered</option>
                        <option value="Male">Male</option>
                        <option value="Female">Female</option>
                        <option value="Non-Binary">Non-Binary</option>
                        <option value="Decline to Self-Identify">Decline to Self-Identify</option>
                      </select>
                    </div>

                    <div>
                      <label className="block text-[#1D1D1F] mb-1.5 font-medium">Pronouns</label>
                      <select
                        value={profile.pronouns || ""}
                        onChange={(e) => setProfile({ ...profile, pronouns: e.target.value })}
                        className="w-full bg-white border border-[#E5E7EB] rounded-lg px-3.5 py-2 text-[#1D1D1F] focus:outline-none focus:border-[#0071E3] focus:ring-2 focus:ring-[#0071E3]/15 transition"
                      >
                        <option value="">Not answered</option>
                        <option value="He/Him">He / Him</option>
                        <option value="She/Her">She / Her</option>
                        <option value="They/Them">They / Them</option>
                        <option value="Prefer not to say">Prefer not to say</option>
                      </select>
                    </div>

                    <div>
                      <label className="block text-[#1D1D1F] mb-1.5 font-medium">Nationality / Citizenship</label>
                      <input
                        type="text"
                        value={profile.nationality || ""}
                        onChange={(e) => setProfile({ ...profile, nationality: e.target.value })}
                        placeholder="e.g. Indian, American"
                        className="w-full bg-white border border-[#E5E7EB] rounded-lg px-3.5 py-2 text-[#1D1D1F] placeholder:text-[#6E6E73]/50 focus:outline-none focus:border-[#0071E3] focus:ring-2 focus:ring-[#0071E3]/15 transition"
                      />
                    </div>
                  </div>
                </div>

                {/* Section 2: Residential Address & Geographic Location */}
                <div className="space-y-3 pt-6 border-t border-[#E5E7EB]">
                  <div className="flex items-center justify-between">
                    <h3 className="text-xs font-semibold text-[#6E6E73] uppercase tracking-wider font-mono flex items-center gap-2">
                      <MapPin className="w-3.5 h-3.5 text-[#0071E3]" />
                      <span>2. Residential Address & Location (Required by Workday & Greenhouse)</span>
                    </h3>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-4 text-xs">
                    <div className="md:col-span-2">
                      <label className="block text-[#1D1D1F] mb-1.5 font-medium">Street Address (Line 1) *</label>
                      <input
                        type="text"
                        value={profile.address || ""}
                        onChange={(e) => setProfile({ ...profile, address: e.target.value })}
                        placeholder="e.g. Sarkhej - Gandhinagar Highway"
                        className="w-full bg-white border border-[#E5E7EB] rounded-lg px-3.5 py-2 text-[#1D1D1F] placeholder:text-[#6E6E73]/50 focus:outline-none focus:border-[#0071E3] focus:ring-2 focus:ring-[#0071E3]/15 transition"
                      />
                    </div>
                    <div>
                      <label className="block text-[#1D1D1F] mb-1.5 font-medium">City / Municipality *</label>
                      <input
                        type="text"
                        value={profile.city}
                        onChange={(e) => setProfile({ ...profile, city: e.target.value })}
                        placeholder="e.g. Ahmedabad, Bengaluru"
                        className="w-full bg-white border border-[#E5E7EB] rounded-lg px-3.5 py-2 text-[#1D1D1F] placeholder:text-[#6E6E73]/50 focus:outline-none focus:border-[#0071E3] focus:ring-2 focus:ring-[#0071E3]/15 transition"
                      />
                    </div>

                    <div>
                      <label className="block text-[#1D1D1F] mb-1.5 font-medium">State / Province / Region *</label>
                      <input
                        type="text"
                        value={profile.state || ""}
                        onChange={(e) => setProfile({ ...profile, state: e.target.value })}
                        placeholder="e.g. Gujarat, Karnataka"
                        className="w-full bg-white border border-[#E5E7EB] rounded-lg px-3.5 py-2 text-[#1D1D1F] placeholder:text-[#6E6E73]/50 focus:outline-none focus:border-[#0071E3] focus:ring-2 focus:ring-[#0071E3]/15 transition"
                      />
                    </div>

                    <div>
                      <label className="block text-[#1D1D1F] mb-1.5 font-medium">Postal / ZIP / PIN Code *</label>
                      <input
                        type="text"
                        value={profile.zipCode || ""}
                        onChange={(e) => setProfile({ ...profile, zipCode: e.target.value })}
                        placeholder="e.g. 382421"
                        className="w-full bg-white border border-[#E5E7EB] rounded-lg px-3.5 py-2 text-[#1D1D1F] placeholder:text-[#6E6E73]/50 focus:outline-none focus:border-[#0071E3] focus:ring-2 focus:ring-[#0071E3]/15 font-mono transition"
                      />
                    </div>

                    <div>
                      <label className="block text-[#1D1D1F] mb-1.5 font-medium">Country *</label>
                      <input
                        type="text"
                        value={profile.country || ""}
                        onChange={(e) => setProfile({ ...profile, country: e.target.value })}
                        placeholder="e.g. India, United States"
                        className="w-full bg-white border border-[#E5E7EB] rounded-lg px-3.5 py-2 text-[#1D1D1F] placeholder:text-[#6E6E73]/50 focus:outline-none focus:border-[#0071E3] focus:ring-2 focus:ring-[#0071E3]/15 transition"
                      />
                    </div>
                  </div>
                </div>

                {/* Section 3: Professional Overview & Summary */}
                <div className="space-y-3 pt-6 border-t border-[#E5E7EB]">
                  <h3 className="text-xs font-semibold text-[#6E6E73] uppercase tracking-wider font-mono flex items-center gap-2">
                    <Briefcase className="w-3.5 h-3.5 text-[#0071E3]" />
                    <span>3. Professional Experience & Role Details</span>
                  </h3>

                  <div className="space-y-4 text-xs">
                    <div>
                      <label className="block text-[#1D1D1F] mb-1.5 font-medium">Professional Headline / Executive Summary</label>
                      <textarea
                        rows={2}
                        value={profile.summary || ""}
                        onChange={(e) => setProfile({ ...profile, summary: e.target.value })}
                        placeholder="Summary of experience, technical background, and primary domain..."
                        className="w-full bg-white border border-[#E5E7EB] rounded-lg px-3.5 py-2 text-[#1D1D1F] placeholder:text-[#6E6E73]/50 focus:outline-none focus:border-[#0071E3] focus:ring-2 focus:ring-[#0071E3]/15 transition"
                      />
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-4">
                      <div>
                        <label className="block text-[#1D1D1F] mb-1.5 font-medium">Current Job Title *</label>
                        <input
                          type="text"
                          value={profile.currentTitle}
                          onChange={(e) => setProfile({ ...profile, currentTitle: e.target.value })}
                          placeholder="e.g. Full Stack Engineer"
                          className="w-full bg-white border border-[#E5E7EB] rounded-lg px-3.5 py-2 text-[#1D1D1F] placeholder:text-[#6E6E73]/50 focus:outline-none focus:border-[#0071E3] focus:ring-2 focus:ring-[#0071E3]/15 transition"
                        />
                      </div>

                      <div>
                        <label className="block text-[#1D1D1F] mb-1.5 font-medium">Current Employer / Company *</label>
                        <input
                          type="text"
                          value={profile.currentCompany}
                          onChange={(e) => setProfile({ ...profile, currentCompany: e.target.value })}
                          placeholder="e.g. Tech Systems"
                          className="w-full bg-white border border-[#E5E7EB] rounded-lg px-3.5 py-2 text-[#1D1D1F] placeholder:text-[#6E6E73]/50 focus:outline-none focus:border-[#0071E3] focus:ring-2 focus:ring-[#0071E3]/15 transition"
                        />
                      </div>

                      <div>
                        <label className="block text-[#1D1D1F] mb-1.5 font-medium">Total Experience (Years) *</label>
                        <input
                          type="number"
                          min="0"
                          max="50"
                          step="0.5"
                          value={profile.yearsOfExperience ?? ""}
                          onChange={(e) => setProfile({ ...profile, yearsOfExperience: e.target.value === "" ? null : Number(e.target.value) })}
                          className="w-full bg-white border border-[#E5E7EB] rounded-lg px-3.5 py-2 text-[#1D1D1F] placeholder:text-[#6E6E73]/50 focus:outline-none focus:border-[#0071E3] focus:ring-2 focus:ring-[#0071E3]/15 font-mono transition"
                        />
                      </div>

                      <div>
                        <label className="block text-[#1D1D1F] mb-1.5 font-medium">Notice Period (Days) *</label>
                        <input
                          type="number"
                          min="0"
                          max="180"
                          value={profile.noticePeriodDays ?? ""}
                          onChange={(e) => setProfile({ ...profile, noticePeriodDays: e.target.value === "" ? null : Number(e.target.value) })}
                          className="w-full bg-white border border-[#E5E7EB] rounded-lg px-3.5 py-2 text-[#1D1D1F] placeholder:text-[#6E6E73]/50 focus:outline-none focus:border-[#0071E3] focus:ring-2 focus:ring-[#0071E3]/15 font-mono transition"
                        />
                      </div>

                      <div>
                        <label className="block text-[#1D1D1F] mb-1.5 font-medium">Earliest Available Start Date</label>
                        <input
                          type="text"
                          value={profile.availableStartDate || ""}
                          onChange={(e) => setProfile({ ...profile, availableStartDate: e.target.value })}
                          placeholder="e.g. Immediate / 15 days / 30 days"
                          className="w-full bg-white border border-[#E5E7EB] rounded-lg px-3.5 py-2 text-[#1D1D1F] placeholder:text-[#6E6E73]/50 focus:outline-none focus:border-[#0071E3] focus:ring-2 focus:ring-[#0071E3]/15 transition"
                        />
                      </div>

                      <div>
                        <label className="block text-[#1D1D1F] mb-1.5 font-medium">Work Mode Preference</label>
                        <select
                          value={profile.workMode ?? ""}
                          onChange={(e) => setProfile({ ...profile, workMode: (e.target.value || null) as CandidateProfile["workMode"] })}
                          className="w-full bg-white border border-[#E5E7EB] rounded-lg px-3.5 py-2 text-[#1D1D1F] focus:outline-none focus:border-[#0071E3] focus:ring-2 focus:ring-[#0071E3]/15 transition"
                        >
                          <option value="">Not answered</option>
                          <option value="HYBRID">Hybrid (Office + Remote)</option>
                          <option value="REMOTE">Remote Only</option>
                          <option value="ONSITE">Onsite Office</option>
                        </select>
                      </div>
                    </div>
                  </div>
                </div>

                {/* Section 4: Compensation Details */}
                <div className="space-y-3 pt-6 border-t border-[#E5E7EB]">
                  <h3 className="text-xs font-semibold text-[#6E6E73] uppercase tracking-wider font-mono flex items-center gap-2">
                    <Target className="w-3.5 h-3.5 text-[#0071E3]" />
                    <span>4. Compensation & Salary Expectations</span>
                  </h3>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 text-xs">
                    <div>
                      <label className="block text-[#1D1D1F] mb-1.5 font-medium">Current salary (₹ lakh per year)</label>
                      <input
                        type="number"
                        min="0"
                        value={profile.currentSalaryLPA ?? ""}
                        onChange={(e) => setProfile({ ...profile, currentSalaryLPA: e.target.value === "" ? null : Number(e.target.value) })}
                        placeholder="e.g. 18"
                        className="w-full bg-white border border-[#E5E7EB] rounded-lg px-3.5 py-2 text-[#1D1D1F] placeholder:text-[#6E6E73]/50 focus:outline-none focus:border-[#0071E3] focus:ring-2 focus:ring-[#0071E3]/15 font-mono transition"
                      />
                    </div>

                    <div>
                      <label className="block text-[#1D1D1F] mb-1.5 font-medium">Expected salary (₹ lakh per year)</label>
                      <input
                        type="number"
                        min="0"
                        value={profile.expectedSalaryLPA ?? ""}
                        onChange={(e) => setProfile({ ...profile, expectedSalaryLPA: e.target.value === "" ? null : Number(e.target.value) })}
                        placeholder="e.g. 28"
                        className="w-full bg-white border border-[#E5E7EB] rounded-lg px-3.5 py-2 text-[#1D1D1F] placeholder:text-[#6E6E73]/50 focus:outline-none focus:border-[#0071E3] focus:ring-2 focus:ring-[#0071E3]/15 font-mono transition"
                      />
                    </div>
                  </div>
                </div>

                {/* Section 5: Work Authorization, Visa & Screening Declarations */}
                <div className="space-y-3 pt-6 border-t border-[#E5E7EB]">
                  <div className="flex items-center justify-between">
                    <h3 className="text-xs font-semibold text-[#6E6E73] uppercase tracking-wider font-mono flex items-center gap-2">
                      <ShieldCheck className="w-3.5 h-3.5 text-[#0071E3]" />
                      <span>5. Work Authorization & Screening Declarations (ATS Autofill)</span>
                    </h3>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-4 text-xs">
                    <div>
                      <label className="block text-[#1D1D1F] mb-1.5 font-medium">Work Authorization Status</label>
                      <input
                        type="text"
                        value={profile.workAuthorization || ""}
                        onChange={(e) => setProfile({ ...profile, workAuthorization: e.target.value })}
                        placeholder="e.g. Authorized to work without sponsorship"
                        className="w-full bg-white border border-[#E5E7EB] rounded-lg px-3.5 py-2 text-[#1D1D1F] placeholder:text-[#6E6E73]/50 focus:outline-none focus:border-[#0071E3] focus:ring-2 focus:ring-[#0071E3]/15 transition"
                      />
                    </div>

                    <DeclarationSelect label="Visa Sponsorship Required?" value={profile.sponsorshipRequired} onChange={(value) => setProfile({ ...profile, sponsorshipRequired: value })} yes="Yes (Require visa sponsorship)" no="No (Do not require sponsorship)" />

                    <div>
                      <label className="block text-[#1D1D1F] mb-1.5 font-medium">Current Visa / Legal Status</label>
                      <input
                        type="text"
                        value={profile.visaStatus || ""}
                        onChange={(e) => setProfile({ ...profile, visaStatus: e.target.value })}
                        placeholder="e.g. Citizen, Permanent Resident, H-1B, OPT"
                        className="w-full bg-white border border-[#E5E7EB] rounded-lg px-3.5 py-2 text-[#1D1D1F] placeholder:text-[#6E6E73]/50 focus:outline-none focus:border-[#0071E3] focus:ring-2 focus:ring-[#0071E3]/15 transition"
                      />
                    </div>

                    <DeclarationSelect label="Are you at least 18 years old?" value={profile.is18OrOlder} onChange={(value) => setProfile({ ...profile, is18OrOlder: value })} yes="Yes (18 or older)" no="No" />

                    <DeclarationSelect label="Previously employed by company?" value={profile.previousEmployee} onChange={(value) => setProfile({ ...profile, previousEmployee: value })} />

                    <DeclarationSelect label="Subject to non-compete agreement?" value={profile.nonCompeteAgreement} onChange={(value) => setProfile({ ...profile, nonCompeteAgreement: value })} />

                    <DeclarationSelect label="Willing to Relocate?" value={profile.willingToRelocate} onChange={(value) => setProfile({ ...profile, willingToRelocate: value })} yes="Yes (Open to relocating)" no="No (Remote / current city only)" />

                    <DeclarationSelect label="Willing to Travel for Work?" value={profile.willingToTravel} onChange={(value) => setProfile({ ...profile, willingToTravel: value })} />
                  </div>
                </div>

                {/* Section 6: Voluntary Self-Identification & Compliance (EEO) */}
                <div className="space-y-3 pt-6 border-t border-[#E5E7EB]">
                  <div className="flex items-center justify-between">
                    <h3 className="text-xs font-semibold text-[#6E6E73] uppercase tracking-wider font-mono flex items-center gap-2">
                      <ShieldCheck className="w-3.5 h-3.5 text-[#0071E3]" />
                      <span>6. Equal Opportunity & Self-Identification (EEO / Workday)</span>
                    </h3>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs">
                    <DeclarationSelect label="Protected Veteran Status" value={profile.veteran} onChange={(value) => setProfile({ ...profile, veteran: value })} yes="Yes, I am a protected veteran" no="No, I am not a protected veteran" />

                    <DeclarationSelect label="Disability Status" value={profile.disability} onChange={(value) => setProfile({ ...profile, disability: value })} yes="Yes, I have a disability (or have had one in the past)" no="No, I do not have a disability" />
                  </div>
                </div>

                {/* Section 7: Education History */}
                <div className="space-y-3 pt-6 border-t border-[#E5E7EB]">
                  <div className="flex items-center justify-between">
                    <h3 className="text-xs font-semibold text-[#6E6E73] uppercase tracking-wider font-mono flex items-center gap-2">
                      <GraduationCap className="w-3.5 h-3.5 text-[#0071E3]" />
                      <span>7. Education Credentials (ATS Required)</span>
                    </h3>
                    <span className="text-[11px] text-[#248A3D] font-mono font-medium">Autofills Greenhouse & Lever Degrees</span>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-4 text-xs">
                    <div className="md:col-span-2">
                      <label className="block text-[#1D1D1F] mb-1.5 font-medium">Institution / University *</label>
                      <input
                        type="text"
                        value={profile.institution || ""}
                        onChange={(e) => setProfile({ ...profile, institution: e.target.value })}
                        placeholder="e.g. Your university"
                        className="w-full bg-white border border-[#E5E7EB] rounded-lg px-3.5 py-2 text-[#1D1D1F] placeholder:text-[#6E6E73]/50 focus:outline-none focus:border-[#0071E3] focus:ring-2 focus:ring-[#0071E3]/15 transition"
                      />
                    </div>

                    <div>
                      <label className="block text-[#1D1D1F] mb-1.5 font-medium">Degree Program *</label>
                      <input
                        type="text"
                        value={profile.highestDegree || ""}
                        onChange={(e) => setProfile({ ...profile, highestDegree: e.target.value })}
                        placeholder="e.g. B.Tech Computer Science & Engineering"
                        className="w-full bg-white border border-[#E5E7EB] rounded-lg px-3.5 py-2 text-[#1D1D1F] placeholder:text-[#6E6E73]/50 focus:outline-none focus:border-[#0071E3] focus:ring-2 focus:ring-[#0071E3]/15 transition"
                      />
                    </div>

                    <div>
                      <label className="block text-[#1D1D1F] mb-1.5 font-medium">Field of Study</label>
                      <input
                        type="text"
                        value={profile.fieldOfStudy || ""}
                        onChange={(e) => setProfile({ ...profile, fieldOfStudy: e.target.value })}
                        placeholder="e.g. Computer Science"
                        className="w-full bg-white border border-[#E5E7EB] rounded-lg px-3.5 py-2 text-[#1D1D1F] placeholder:text-[#6E6E73]/50 focus:outline-none focus:border-[#0071E3] focus:ring-2 focus:ring-[#0071E3]/15 transition"
                      />
                    </div>

                    <div>
                      <label className="block text-[#1D1D1F] mb-1.5 font-medium">Graduation Year</label>
                      <input
                        type="text"
                        value={profile.graduationYear || ""}
                        onChange={(e) => setProfile({ ...profile, graduationYear: e.target.value })}
                        placeholder="e.g. 2024"
                        className="w-full bg-white border border-[#E5E7EB] rounded-lg px-3.5 py-2 text-[#1D1D1F] placeholder:text-[#6E6E73]/50 focus:outline-none focus:border-[#0071E3] focus:ring-2 focus:ring-[#0071E3]/15 font-mono transition"
                      />
                    </div>

                    <div>
                      <label className="block text-[#1D1D1F] mb-1.5 font-medium">Grade / CGPA</label>
                      <input
                        type="text"
                        value={profile.grade || ""}
                        onChange={(e) => setProfile({ ...profile, grade: e.target.value })}
                        placeholder="e.g. 8.8 CGPA"
                        className="w-full bg-white border border-[#E5E7EB] rounded-lg px-3.5 py-2 text-[#1D1D1F] placeholder:text-[#6E6E73]/50 focus:outline-none focus:border-[#0071E3] focus:ring-2 focus:ring-[#0071E3]/15 transition"
                      />
                    </div>
                  </div>
                </div>

                {((profile.educations?.length ?? 0) > 0 || (profile.experiences?.length ?? 0) > 0 || (profile.projects?.length ?? 0) > 0) && (
                  <div className="space-y-3 pt-6 border-t border-[#E5E7EB]" data-testid="saved-history">
                    <h3 className="text-xs font-semibold text-[#6E6E73] uppercase tracking-wider font-mono flex items-center gap-2">
                      <Briefcase className="w-3.5 h-3.5 text-[#0071E3]" />
                      <span>Saved history</span>
                    </h3>
                    <ul className="space-y-2 text-xs">
                      {(profile.experiences ?? []).map((job, index) => (
                        <li key={job.id ?? `job-${index}`} className="bg-[#F5F5F7] border border-[#E5E7EB] rounded-xl p-3.5">
                          <div className="flex flex-wrap justify-between gap-x-4 gap-y-1">
                            <span className="font-semibold text-[#1D1D1F]">{job.title} at {job.company}</span>
                            <span className="text-[#6E6E73]">{[formatPeriod(job.startDate, job.endDate, job.currentlyWorking), job.location].filter(Boolean).join(" · ")}</span>
                          </div>
                          {job.description && <p className="mt-1.5 text-[#6E6E73] whitespace-pre-line line-clamp-6">{job.description}</p>}
                        </li>
                      ))}
                      {(profile.educations ?? []).map((course, index) => (
                        <li key={course.id ?? `course-${index}`} className="bg-[#F5F5F7] border border-[#E5E7EB] rounded-xl p-3.5 flex flex-wrap justify-between gap-x-4 gap-y-1">
                          <span className="font-semibold text-[#1D1D1F]">{[course.degree, course.fieldOfStudy].filter(Boolean).join(", ")} at {course.institution}</span>
                          <span className="text-[#6E6E73]">{[formatPeriod(course.startDate, course.endDate, course.currentlyStudying), course.grade].filter(Boolean).join(" · ")}</span>
                        </li>
                      ))}
                      {(profile.projects ?? []).map((project, index) => (
                        <li key={project.id ?? `project-${index}`} className="bg-[#F5F5F7] border border-[#E5E7EB] rounded-xl p-3.5">
                          <div className="flex flex-wrap justify-between gap-x-4 gap-y-1">
                            <span className="font-semibold text-[#1D1D1F]">{project.title}</span>
                            {(project.githubUrl || project.liveUrl) && (
                              <a href={project.githubUrl || project.liveUrl || undefined} target="_blank" rel="noreferrer" className="text-[#0071E3] hover:underline">Open project</a>
                            )}
                          </div>
                          {project.technologies && <p className="mt-1 text-[#6E6E73]">{project.technologies}</p>}
                          {project.description && <p className="mt-1.5 text-[#6E6E73] whitespace-pre-line line-clamp-6">{project.description}</p>}
                        </li>
                      ))}
                      {(profile.certifications ?? []).map((certification, index) => (
                        <li key={certification.id ?? `certification-${index}`} className="bg-[#F5F5F7] border border-[#E5E7EB] rounded-xl p-3.5 flex flex-wrap justify-between gap-x-4 gap-y-1">
                          <span className="font-semibold text-[#1D1D1F]">{certification.name}</span>
                          <span className="text-[#6E6E73]">{certification.issuer}</span>
                        </li>
                      ))}
                      {(profile.languages?.length ?? 0) > 0 && (
                        <li className="bg-[#F5F5F7] border border-[#E5E7EB] rounded-xl p-3.5 text-[#6E6E73]">
                          <span className="font-semibold text-[#1D1D1F]">Languages: </span>
                          {profile.languages!.map(({ name, proficiency }) => (proficiency ? `${name} (${proficiency})` : name)).join(", ")}
                        </li>
                      )}
                    </ul>
                  </div>
                )}

                {/* Section 8: Portfolios & Professional Links */}
                <div className="space-y-3 pt-6 border-t border-[#E5E7EB]">
                  <h3 className="text-xs font-semibold text-[#6E6E73] uppercase tracking-wider font-mono flex items-center gap-2">
                    <Globe className="w-3.5 h-3.5 text-[#0071E3]" />
                    <span>8. Portfolios & Public Profiles</span>
                  </h3>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 text-xs">
                    <div>
                      <label className="block text-[#1D1D1F] mb-1.5 font-medium">LinkedIn Profile URL</label>
                      <input
                        type="url"
                        value={profile.linkedin}
                        onChange={(e) => setProfile({ ...profile, linkedin: e.target.value })}
                        className="w-full bg-white border border-[#E5E7EB] rounded-lg px-3.5 py-2 text-[#1D1D1F] placeholder:text-[#6E6E73]/50 focus:outline-none focus:border-[#0071E3] focus:ring-2 focus:ring-[#0071E3]/15 transition"
                        placeholder="https://linkedin.com/in/..."
                      />
                    </div>

                    <div>
                      <label className="block text-[#1D1D1F] mb-1.5 font-medium">GitHub Profile URL</label>
                      <input
                        type="url"
                        value={profile.github}
                        onChange={(e) => setProfile({ ...profile, github: e.target.value })}
                        className="w-full bg-white border border-[#E5E7EB] rounded-lg px-3.5 py-2 text-[#1D1D1F] placeholder:text-[#6E6E73]/50 focus:outline-none focus:border-[#0071E3] focus:ring-2 focus:ring-[#0071E3]/15 transition"
                        placeholder="https://github.com/..."
                      />
                    </div>

                    <div>
                      <label className="block text-[#1D1D1F] mb-1.5 font-medium">Portfolio / Personal Website</label>
                      <input
                        type="url"
                        value={profile.portfolio}
                        onChange={(e) => setProfile({ ...profile, portfolio: e.target.value })}
                        className="w-full bg-white border border-[#E5E7EB] rounded-lg px-3.5 py-2 text-[#1D1D1F] placeholder:text-[#6E6E73]/50 focus:outline-none focus:border-[#0071E3] focus:ring-2 focus:ring-[#0071E3]/15 transition"
                        placeholder="https://example.com"
                      />
                    </div>

                    <div>
                      <label className="block text-[#1D1D1F] mb-1.5 font-medium">LeetCode Profile URL</label>
                      <input
                        type="url"
                        value={profile.leetcode || ""}
                        onChange={(e) => setProfile({ ...profile, leetcode: e.target.value })}
                        className="w-full bg-white border border-[#E5E7EB] rounded-lg px-3.5 py-2 text-[#1D1D1F] placeholder:text-[#6E6E73]/50 focus:outline-none focus:border-[#0071E3] focus:ring-2 focus:ring-[#0071E3]/15 transition"
                        placeholder="https://leetcode.com/u/..."
                      />
                    </div>

                    <div>
                      <label className="block text-[#1D1D1F] mb-1.5 font-medium">Codeforces Profile URL</label>
                      <input
                        type="url"
                        value={profile.codeforces || ""}
                        onChange={(e) => setProfile({ ...profile, codeforces: e.target.value })}
                        className="w-full bg-white border border-[#E5E7EB] rounded-lg px-3.5 py-2 text-[#1D1D1F] placeholder:text-[#6E6E73]/50 focus:outline-none focus:border-[#0071E3] focus:ring-2 focus:ring-[#0071E3]/15 transition"
                        placeholder="https://codeforces.com/profile/..."
                      />
                    </div>
                  </div>
                </div>

                {/* Section 9: Technical Skills & Competencies */}
                <div className="space-y-3 pt-6 border-t border-[#E5E7EB]">
                  <div className="flex items-center justify-between">
                    <h3 className="text-xs font-semibold text-[#6E6E73] uppercase tracking-wider font-mono flex items-center gap-2">
                      <Code2 className="w-3.5 h-3.5 text-[#0071E3]" />
                      <span>9. Technical Skills & Keywords ({profile.skills.length})</span>
                    </h3>
                  </div>

                  <div className="flex gap-2">
                    <input
                      type="text"
                      placeholder="Add a new skill (e.g. Docker, Kafka, Go, PostgreSQL)..."
                      value={newSkillInput}
                      onChange={(e) => setNewSkillInput(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" && newSkillInput.trim()) {
                          e.preventDefault();
                          const trimmed = newSkillInput.trim();
                          if (!profile.skills.includes(trimmed)) {
                            setProfile({ ...profile, skills: [...profile.skills, trimmed] });
                          }
                          setNewSkillInput("");
                        }
                      }}
                      className="flex-1 bg-white border border-[#E5E7EB] rounded-full px-4 py-2 text-[#1D1D1F] text-xs placeholder:text-[#6E6E73]/50 focus:outline-none focus:border-[#0071E3] focus:ring-2 focus:ring-[#0071E3]/15 transition"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        const trimmed = newSkillInput.trim();
                        if (trimmed && !profile.skills.includes(trimmed)) {
                          setProfile({ ...profile, skills: [...profile.skills, trimmed] });
                        }
                        setNewSkillInput("");
                      }}
                      className="bg-[#0071E3] hover:bg-[#2997FF] text-white px-4 py-2 rounded-full text-xs font-semibold transition cursor-pointer"
                    >
                      + Add Skill
                    </button>
                  </div>

                  <div className="flex flex-wrap gap-1.5 pt-1">
                    {profile.skills.map((s) => (
                      <span
                        key={s}
                        className="text-[11px] px-3 py-1 rounded-full bg-[#F5F5F7] text-[#1D1D1F] border border-[#E5E7EB] font-mono flex items-center gap-1.5 font-medium group"
                      >
                        <span>{s}</span>
                        <button
                          type="button"
                          onClick={() => setProfile({ ...profile, skills: profile.skills.filter((item) => item !== s) })}
                          className="text-[#6E6E73] hover:text-[#D93025] transition cursor-pointer"
                          title={`Remove ${s}`}
                        >
                          <X className="w-3 h-3" />
                        </button>
                      </span>
                    ))}
                  </div>
                </div>

                <EmailUpdates />
                <AccountSettings />

                {/* Footer Save Button */}
                <div className="pt-6 border-t border-[#E5E7EB] flex items-center justify-between">
                  <span className="text-[11px] text-[#6E6E73]">
                    JobPilot uses these details to fill in application forms.
                  </span>
                  <button
                    onClick={() => saveCandidateProfile()}
                    disabled={isSavingProfile}
                    className="bg-[#0071E3] hover:bg-[#2997FF] disabled:opacity-50 text-white text-xs font-semibold px-5 py-2.5 rounded-full shadow-none transition cursor-pointer flex items-center gap-2"
                  >
                    {isSavingProfile ? (
                      <>
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        <span>Saving...</span>
                      </>
                    ) : (
                      <>
                        <Check className="w-3.5 h-3.5" />
                        <span>Save Profile Details</span>
                      </>
                    )}
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* TAB 6: HUMAN INTERVENTIONS HUB */}
          {(currentTab === "reviews" || currentTab === "interventions") && (
            <InterventionsHub
              applications={applications}
              onRefresh={fetchBackendApplications}
              onOpenDirectCheckpoint={(appId) => router.push(`/checkpoint/${appId}`)}
            />
          )}
        </main>
      </div>

      {/* MODAL: RESUME TAILOR / POLISH */}
      {tailorModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 backdrop-blur-md p-4 animate-in fade-in duration-150">
          <div className="w-full max-w-2xl bg-white border border-[#E5E7EB] rounded-2xl shadow-2xl p-6 space-y-4 text-xs animate-in zoom-in-95 duration-150 text-[#1D1D1F]">
            <div className="flex items-center justify-between pb-3 border-b border-[#E5E7EB]">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-full bg-[#0071E3]/10 text-[#0071E3] flex items-center justify-center shrink-0">
                  <FileText className="w-4 h-4" />
                </div>
                <div>
                  <h3 className="text-sm font-semibold text-[#1D1D1F]">
                    Targeted Resume Tailoring for {tailorModal.job.company}
                  </h3>
                  <p className="text-[11px] text-[#6E6E73]">
                    Role: {tailorModal.job.title}
                  </p>
                </div>
              </div>
              <button
                onClick={() => setTailorModal(null)}
                className="text-[#6E6E73] hover:text-[#1D1D1F] p-1.5 rounded-full hover:bg-[#F5F5F7] transition cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {tailorModal.isGenerating ? (
              <div className="py-16 flex flex-col items-center justify-center space-y-3">
                <Loader2 className="w-8 h-8 text-[#0071E3] animate-spin" />
                <span className="text-xs text-[#1D1D1F] font-medium">
                  Tailoring candidate resume highlights for {tailorModal.job.company}...
                </span>
                <span className="text-[11px] text-[#6E6E73]">
                  Highlighting relevant technical skills and impact without fabrication.
                </span>
              </div>
            ) : (
              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-[#1D1D1F]">Tailored Resume Highlights:</span>
                  <button
                    onClick={() => {
                      if (tailorModal.tailoredResumeText) {
                        navigator.clipboard.writeText(tailorModal.tailoredResumeText);
                        showToast("Copied tailored resume to clipboard!");
                      }
                    }}
                    className="text-[11px] text-[#0071E3] hover:text-[#0066CC] flex items-center gap-1 cursor-pointer font-medium"
                  >
                    <Copy className="w-3.5 h-3.5" />
                    <span>Copy Text</span>
                  </button>
                </div>

                <pre className="w-full max-h-80 overflow-y-auto bg-[#F5F5F7] border border-[#E5E7EB] rounded-xl p-4 text-[#1D1D1F] font-mono text-[11px] whitespace-pre-wrap leading-relaxed">
                  {tailorModal.tailoredResumeText}
                </pre>
              </div>
            )}

            <div className="flex justify-end gap-2 pt-3 border-t border-[#E5E7EB]">
              <button
                onClick={() => setTailorModal(null)}
                className="px-4 py-2 text-[#6E6E73] hover:text-[#1D1D1F] text-xs font-medium rounded-full hover:bg-[#F5F5F7] transition cursor-pointer"
              >
                Close
              </button>
              <button
                onClick={() => {
                  handleApply(tailorModal.job);
                  setTailorModal(null);
                }}
                disabled={tailorModal.isGenerating}
                className="bg-[#0071E3] hover:bg-[#2997FF] text-white font-semibold px-5 py-2.5 rounded-full flex items-center gap-1.5 transition cursor-pointer shadow-none disabled:opacity-50"
              >
                <Zap className="w-3.5 h-3.5" />
                <span>Apply with Tailored Resume</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MODAL: PASTE RESUME TEXT */}
      {pasteModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 backdrop-blur-md p-4 animate-in fade-in duration-150">
          <div className="w-full max-w-xl bg-white border border-[#E5E7EB] rounded-2xl shadow-2xl p-6 space-y-4 text-xs animate-in zoom-in-95 duration-150 text-[#1D1D1F]">
            <div className="flex items-center justify-between pb-3 border-b border-[#E5E7EB]">
              <div>
                <h3 className="text-sm font-semibold text-[#1D1D1F] flex items-center gap-2">
                  <FileText className="w-4 h-4 text-[#0071E3]" />
                  <span>Paste Resume Text for Candidate Profile Vault</span>
                </h3>
                <p className="text-[11px] text-[#6E6E73] mt-0.5">
                  Parses candidate details and synchronizes with your profile vault.
                </p>
              </div>
              <button
                onClick={() => setPasteModalOpen(false)}
                className="text-[#6E6E73] hover:text-[#1D1D1F] p-1.5 rounded-full hover:bg-[#F5F5F7] transition cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <textarea
              rows={12}
              value={pasteText}
              onChange={(e) => setPasteText(e.target.value)}
              placeholder="Paste complete resume text here (experience, skills, contact info, education)..."
              className="w-full bg-[#F5F5F7] border border-[#E5E7EB] rounded-xl p-3.5 text-[#1D1D1F] placeholder-[#6E6E73]/50 focus:outline-none focus:border-[#0071E3] focus:ring-2 focus:ring-[#0071E3]/15 font-mono text-[11px] transition"
            />

            <div className="flex justify-end gap-2 pt-2 border-t border-[#E5E7EB]">
              <button
                onClick={() => setPasteModalOpen(false)}
                className="px-4 py-2 text-[#6E6E73] hover:text-[#1D1D1F] text-xs font-medium rounded-full hover:bg-[#F5F5F7] transition cursor-pointer"
              >
                Cancel
              </button>
              <button
                onClick={handleParsePastedText}
                disabled={isParsing || !pasteText.trim()}
                className="bg-[#0071E3] hover:bg-[#2997FF] text-white font-semibold px-5 py-2.5 rounded-full text-xs flex items-center gap-1.5 transition cursor-pointer shadow-none disabled:opacity-50"
              >
                {isParsing ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>Parsing text...</span>
                  </>
                ) : (
                  <>
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    <span>Extract & Save to Vault</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MODAL: JOB DETAILS DRAWER / MODAL */}
      {selectedJobForDetails && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 backdrop-blur-md p-4 animate-in fade-in duration-150">
          <div className="w-full max-w-2xl max-h-[88vh] bg-white border border-[#E5E7EB] rounded-2xl shadow-2xl flex flex-col overflow-hidden text-xs animate-in zoom-in-95 duration-150 text-[#1D1D1F]">
            {/* Header */}
            <div className="p-6 pb-4 border-b border-[#E5E7EB] bg-white space-y-3">
              <div className="flex items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-[10px] font-mono px-2.5 py-0.5 rounded-full font-medium bg-[#F5F5F7] text-[#6E6E73] border border-[#E5E7EB]">
                    {selectedJobForDetails.categoryLabel}
                  </span>
                  <span className="text-[10px] font-mono px-2.5 py-0.5 rounded-full bg-[#F5F5F7] text-[#6E6E73] border border-[#E5E7EB] uppercase">
                    {selectedJobForDetails.atsProvider}
                  </span>
                  {typeof selectedJobForDetails.matchScore === "number" ? (
                    <span className="text-[10px] font-mono px-2.5 py-0.5 rounded-full bg-[#34C759]/10 text-[#248A3D] border border-[#34C759]/25 flex items-center gap-1 font-semibold">
                      <Check className="w-3 h-3 text-[#248A3D]" />
                      {selectedJobForDetails.matchScore}% Match Score
                    </span>
                  ) : (
                    <span className="text-[10px] font-mono px-2.5 py-0.5 rounded-full bg-[#F5F5F7] text-[#6E6E73] border border-[#E5E7EB]">
                      Verified Opening
                    </span>
                  )}
                </div>

                <button
                  onClick={() => setSelectedJobForDetails(null)}
                  className="text-[#6E6E73] hover:text-[#1D1D1F] p-1.5 rounded-full hover:bg-[#F5F5F7] transition cursor-pointer"
                  title="Close"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div>
                <h2 className="text-xl font-semibold text-[#1D1D1F] tracking-tight">
                  {selectedJobForDetails.title}
                </h2>
                <div className="flex flex-wrap items-center gap-3 text-xs text-[#6E6E73] mt-1.5">
                  <span className="font-semibold text-[#0071E3] flex items-center gap-1.5">
                    <Building2 className="w-4 h-4" />
                    {selectedJobForDetails.company}
                  </span>
                  <span>•</span>
                  <span className="flex items-center gap-1 text-[#6E6E73]">
                    <MapPin className="w-3.5 h-3.5 text-[#6E6E73]" />
                    {selectedJobForDetails.location}
                  </span>
                  {selectedJobForDetails.salaryINR && selectedJobForDetails.salaryINR !== "Undisclosed by Employer" && (
                    <>
                      <span>•</span>
                      <span className="font-mono text-[#1D1D1F] font-semibold text-xs">
                        {selectedJobForDetails.salaryINR}
                      </span>
                    </>
                  )}
                  {selectedJobForDetails.experienceLevel && selectedJobForDetails.experienceLevel !== "Not Specified" && (
                    <>
                      <span>•</span>
                      <span className="flex items-center gap-1 text-[#6E6E73]">
                        <Briefcase className="w-3.5 h-3.5 text-[#6E6E73]" />
                        {selectedJobForDetails.experienceLevel}
                      </span>
                    </>
                  )}
                </div>
              </div>
            </div>

            {/* Scrollable Content Body */}
            <div className="p-6 space-y-5 overflow-y-auto flex-1 text-[#1D1D1F] leading-relaxed">
              {/* Matched Skills & Fit Breakdown */}
              <div className="bg-[#F5F5F7] border border-[#E5E7EB] rounded-xl p-4 space-y-3">
                <div className="flex items-center justify-between">
                  <h4 className="text-xs font-semibold text-[#1D1D1F] uppercase tracking-wider flex items-center gap-1.5 font-mono">
                    <CheckCircle2 className="w-4 h-4 text-[#248A3D]" />
                    <span>Candidate Fit & Matched Skills</span>
                  </h4>
                  <span className="text-[10px] text-[#248A3D] font-mono font-semibold">
                    {(selectedJobForDetails.matchedSkills || []).length} Skills Aligned
                  </span>
                </div>

                {(selectedJobForDetails.matchedSkills && selectedJobForDetails.matchedSkills.length > 0) ? (
                  <div className="flex flex-wrap gap-1.5">
                    {selectedJobForDetails.matchedSkills.map((skill, idx) => (
                      <span
                        key={idx}
                        className="text-[11px] bg-white text-[#1D1D1F] border border-[#E5E7EB] px-2.5 py-0.5 rounded-full font-mono flex items-center gap-1 font-medium"
                      >
                        <Check className="w-3 h-3 text-[#248A3D]" />
                        {skill}
                      </span>
                    ))}
                  </div>
                ) : (
                  <div className="flex flex-wrap gap-1.5">
                    {selectedJobForDetails.tags.map((tag, idx) => (
                      <span
                        key={idx}
                        className="text-[11px] bg-white text-[#1D1D1F] border border-[#E5E7EB] px-2.5 py-0.5 rounded-full font-mono font-medium"
                      >
                        {tag}
                      </span>
                    ))}
                  </div>
                )}

                <div className="pt-2 border-t border-[#E5E7EB] flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#6E6E73]">
                  <span>Work Mode: <strong className="text-[#1D1D1F]">{selectedJobForDetails.workMode}</strong></span>
                  <span>ATS Engine: <strong className="text-[#1D1D1F] capitalize">{selectedJobForDetails.atsProvider}</strong></span>
                  <span>Department: <strong className="text-[#1D1D1F]">{selectedJobForDetails.department || "Engineering"}</strong></span>
                </div>
              </div>

              {/* Full Job Description & Role Context */}
              <div className="space-y-2">
                <h4 className="text-xs font-semibold text-[#1D1D1F] uppercase tracking-wider flex items-center gap-2 font-mono">
                  <FileText className="w-4 h-4 text-[#6E6E73]" />
                  <span>Role Description & Responsibilities</span>
                </h4>
                <div className="bg-[#F5F5F7] border border-[#E5E7EB] rounded-xl p-4 text-xs text-[#1D1D1F] leading-relaxed font-sans whitespace-pre-line max-h-72 overflow-y-auto">
                  {cleanJobDescription(selectedJobForDetails.description)}
                </div>
              </div>

              {/* Automation & Safety Guarantee */}
              <div className="p-3.5 rounded-xl bg-[#F5F5F7] border border-[#E5E7EB] flex items-center gap-3 text-[11px] text-[#6E6E73]">
                <ShieldCheck className="w-5 h-5 text-[#248A3D] shrink-0" />
                <span>
                  Anti-bot adaptive automation with Playwright DOM filling. If any security challenge, CAPTCHA, or employer 2FA is triggered, you will receive an instant email alert and checkpoint resolution prompt.
                </span>
              </div>
            </div>

            {/* Action Bar Footer */}
            <div className="p-4 px-6 border-t border-[#E5E7EB] bg-white flex flex-wrap items-center justify-between gap-3">
              <button
                onClick={() => setSelectedJobForDetails(null)}
                className="px-4 py-2 text-[#6E6E73] hover:text-[#1D1D1F] text-xs font-medium rounded-full hover:bg-[#F5F5F7] transition cursor-pointer"
              >
                Close
              </button>

              <div className="flex items-center gap-2">
                {selectedJobForDetails.canonicalUrl && (
                  <a
                    href={selectedJobForDetails.canonicalUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="text-xs bg-white hover:bg-[#F5F5F7] text-[#1D1D1F] font-medium px-4 py-2 rounded-full border border-[#E5E7EB] transition flex items-center gap-1.5"
                    title="Open official ATS career board"
                  >
                    <span>Open Career Portal</span>
                    <ExternalLink className="w-3.5 h-3.5 text-[#6E6E73]" />
                  </a>
                )}

                <button
                  onClick={() => {
                    handleTailorResumeForJob(selectedJobForDetails);
                    setSelectedJobForDetails(null);
                  }}
                  className="text-xs bg-white hover:bg-[#0071E3]/5 text-[#0071E3] border border-[#0071E3]/30 font-medium px-4 py-2 rounded-full transition cursor-pointer flex items-center gap-1.5"
                >
                  <FileText className="w-3.5 h-3.5" />
                  <span>Tailor Resume</span>
                </button>

                {selectedJobForDetails.autoApply !== false ? (
<button
                  onClick={() => {
                    handleApply(selectedJobForDetails);
                    setSelectedJobForDetails(null);
                  }}
                  disabled={isApplying}
                  className="text-xs bg-[#0071E3] hover:bg-[#2997FF] text-white font-semibold px-5 py-2.5 rounded-full transition cursor-pointer flex items-center gap-1.5 shadow-none disabled:opacity-50"
                >
                  <Zap className="w-3.5 h-3.5" />
                  <span>Auto-Apply & Add to Queue</span>
                </button>) : (
<a href={selectedJobForDetails.canonicalUrl || selectedJobForDetails.url} target="_blank" rel="noreferrer" title="Auto-apply is not available for this job" className="text-white font-semibold rounded-full bg-[#1D1D1F] hover:bg-[#424245] transition inline-flex items-center gap-1.5 px-5 py-2.5 text-xs"><span>Apply on site</span><ExternalLink className="w-3.5 h-3.5" /></a>
)}
              </div>
            </div>
          </div>
        </div>
      )}
      <Mascot
        ready={applicationsLoaded && profileLoaded}
        facts={{
          profileReady: Boolean(profile.currentTitle && profile.yearsOfExperience != null && profile.skills.length > 0),
          hasResume: resumes.length > 0,
          jobsShown: jobTotal,
          jobsHidden: showAllJobs ? 0 : hiddenJobs,
          loadingJobs,
          queued: countOf("QUEUED") + countOf("RUNNING"),
          saved: countOf("SAVED"),
          needsReview: countOf("NEEDS_INTERVENTION") + countOf("NEEDS_SIGN_IN"),
          removed: countOf("ARCHIVED"),
          queuedToday: pipelineStats?.appliedTodayCount ?? 0,
          maxDailyQueue: pipelineStats?.maxDailyQueue ?? 10,
          minMatchScore: pipelineStats?.minMatchScore ?? 70,
        }}
        onNavigate={setCurrentTab}
        onCleanUp={() => { setCurrentTab("pipeline"); void cleanUpApplications(); }}
      />

      {/* MODAL: PRE-APPLY CANDIDATE PROFILE SETUP */}
      <PreApplyProfileModal
        isOpen={preApplyModalOpen}
        onClose={() => setPreApplyModalOpen(false)}
        profile={profile}
        targetJob={preApplyTargetJob}
        onConfirmApply={async (updatedData) => {
          // The modal has saved the profile; show the stored version with its full history.
          await fetchCandidateProfile();

          if (preApplyTargetJob) {
            await executeApply(preApplyTargetJob, updatedData);
          }
        }}
      />
    </div>
  );
}
