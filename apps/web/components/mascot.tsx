"use client";

import React, { useEffect, useRef, useState } from "react";
import { ChevronRight, X } from "lucide-react";

export type MascotTab = "dashboard" | "jobs" | "loops" | "pipeline" | "interventions" | "profile";

export interface MascotFacts {
  profileReady: boolean;
  hasResume: boolean;
  jobsShown: number;
  jobsHidden: number;
  loadingJobs: boolean;
  queued: number;
  saved: number;
  needsReview: number;
  removed: number;
  queuedToday: number;
  maxDailyQueue: number;
  minMatchScore: number;
}

type Mood = "calm" | "alert" | "happy";

interface Advice {
  id: string;
  mood: Mood;
  text: string;
  action?: { label: string; run: () => void };
}

const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`;

/** The most useful next step, worked out from the candidate's own numbers. */
function adviseOn(facts: MascotFacts, go: (tab: MascotTab) => void, cleanUp: () => void): Advice {
  if (!facts.hasResume && !facts.profileReady) {
    return { id: "resume", mood: "alert", text: "Upload your resume first. I use your skills and experience to find jobs you could really get.", action: { label: "Go to dashboard", run: () => go("dashboard") } };
  }
  if (!facts.profileReady) {
    return { id: "profile", mood: "alert", text: "Your profile needs a current title, years of experience and some skills. Without them I can't score jobs.", action: { label: "Complete profile", run: () => go("profile") } };
  }
  if (facts.needsReview > 0) {
    return { id: `review-${facts.needsReview}`, mood: "alert", text: `${plural(facts.needsReview, "application")} ${facts.needsReview === 1 ? "is" : "are"} waiting for you. Nothing is sent until you answer.`, action: { label: "Review now", run: () => go("interventions") } };
  }
  if (facts.queued > 0) {
    return { id: "queued", mood: "happy", text: `${plural(facts.queued, "application")} in progress. I'll tell you if one needs your help.`, action: { label: "See the queue", run: () => go("pipeline") } };
  }
  if (facts.saved > 0) {
    return { id: "saved", mood: "calm", text: `You have ${plural(facts.saved, "saved job")}. I can check which are still open and remove the rest.`, action: { label: "Check them now", run: cleanUp } };
  }
  if (facts.jobsShown > 0) {
    return { id: "jobs", mood: "happy", text: `I found ${plural(facts.jobsShown, "opening")} that fit your profile. The best matches are at the top.`, action: { label: "See openings", run: () => go("jobs") } };
  }
  return { id: "none", mood: "calm", text: facts.loadingJobs ? "I'm looking through the openings for you." : "Nothing fits right now. Try searching for another role or place.", action: { label: "Search openings", run: () => go("jobs") } };
}

function answersFor(facts: MascotFacts): Array<{ question: string; answer: string }> {
  return [
    {
      question: "Why am I seeing fewer jobs?",
      answer: `I hide jobs that are closed, too senior, in another field, or in a place you can't work.${facts.jobsHidden > 0 ? ` ${facts.jobsHidden.toLocaleString()} are hidden right now.` : ""} Choose "Show all" in Job Openings to see them.`,
    },
    {
      question: "Why wasn't a job queued?",
      answer: `A job is queued only if it is on Greenhouse, Lever, Ashby or Workday, matches your profile at least ${facts.minMatchScore}%, and the employer's board confirms that it is still open.`,
    },
    {
      question: "How many can I queue a day?",
      answer: `Up to ${facts.maxDailyQueue}. You have queued ${facts.queuedToday} today.`,
    },
    {
      question: "Where did my old jobs go?",
      answer: `When a job closes or doesn't fit you, I move it to Removed in the Application Queue, with the reason. Nothing is deleted.${facts.removed > 0 ? ` There ${facts.removed === 1 ? "is" : "are"} ${facts.removed} there now.` : ""}`,
    },
    {
      question: "How do I get better matches?",
      answer: "Keep your current title, years of experience and skills up to date in your profile. The scores come from those.",
    },
  ];
}

/** Pip, a small bird in flying goggles. */
export function Pip({ mood, size = 56 }: { mood: Mood; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" aria-hidden="true" className={mood === "alert" ? "pip-hop" : "pip-float"}>
      <path d="M30 9c-1-4 2-6 4-7 0 3 3 3 4 1 0 4-2 6-5 7z" fill="#0066CC" />
      <ellipse cx="32" cy="36" rx="22" ry="23" fill="#2997FF" />
      <ellipse cx="32" cy="45" rx="14" ry="13" fill="#E8F3FF" />
      <path d="M11 34c-6 3-8 10-5 15 4 0 9-3 10-8z" fill="#0071E3" />
      <path className={mood === "happy" ? "pip-wave" : undefined} d="M53 34c6 3 8 10 5 15-4 0-9-3-10-8z" fill="#0071E3" />
      <path d="M10 26h44" stroke="#1D1D1F" strokeWidth="4" />
      <circle cx="23" cy="27" r="9.5" fill="#fff" stroke="#FF9500" strokeWidth="3" />
      <circle cx="41" cy="27" r="9.5" fill="#fff" stroke="#FF9500" strokeWidth="3" />
      <g className="pip-blink" fill="#1D1D1F">
        <circle cx="24.5" cy="27.5" r="4" />
        <circle cx="39.5" cy="27.5" r="4" />
        <circle cx="26" cy="26" r="1.3" fill="#fff" />
        <circle cx="41" cy="26" r="1.3" fill="#fff" />
      </g>
      <path d="M27.5 36h9L32 42.5z" fill="#FF9500" />
      <path d="M25 58v4m-3 0h6M39 58v4m-3 0h6" stroke="#FF9500" strokeWidth="2.5" strokeLinecap="round" />
    </svg>
  );
}

export function Mascot({ facts, ready, onNavigate, onCleanUp }: {
  facts: MascotFacts;
  /** False until the first data has arrived, so that Pip never comments on missing data. */
  ready: boolean;
  onNavigate: (tab: MascotTab) => void;
  onCleanUp: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [openQuestion, setOpenQuestion] = useState<number | null>(null);
  const [dismissed, setDismissed] = useState<string | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const advice = adviseOn(facts, onNavigate, onCleanUp);

  useEffect(() => {
    if (!open) return;
    const close = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setOpen(false);
      button.current?.focus();
    };
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [open]);

  const act = () => {
    advice.action?.run();
    setOpen(false);
  };
  // Pip speaks up unasked only when something is waiting for the candidate.
  const speaking = ready && !open && advice.mood === "alert" && dismissed !== advice.id;

  return (
    <div className="fixed bottom-20 right-3 lg:bottom-5 lg:right-5 z-40 flex flex-col items-end gap-2">
      {open && (
        <section id="pip-panel" aria-label="Help from Pip" className="flex max-h-[calc(100vh-8rem)] w-80 max-w-[calc(100vw-2.5rem)] flex-col overflow-hidden rounded-2xl border border-[#E5E7EB] bg-white text-xs shadow-xl">
          <div className="flex items-center justify-between border-b border-[#E5E7EB] px-4 py-3">
            <h2 className="text-sm font-semibold text-[#1D1D1F]">Pip, your co-pilot</h2>
            <button onClick={() => setOpen(false)} aria-label="Close help" className="cursor-pointer rounded-full p-1 text-[#6E6E73] transition hover:bg-[#F5F5F7]">
              <X className="h-4 w-4" />
            </button>
          </div>
          <div className="space-y-4 overflow-y-auto p-4">
            <div className="space-y-2.5 rounded-xl bg-[#0071E3]/5 p-3">
              <p className="leading-relaxed text-[#1D1D1F]">{ready ? advice.text : "One moment, I'm loading your data."}</p>
              {ready && advice.action && (
                <button onClick={act} className="cursor-pointer rounded-full bg-[#0071E3] px-3.5 py-1.5 font-semibold text-white transition hover:bg-[#0066CC]">{advice.action.label}</button>
              )}
            </div>
            <ul className="divide-y divide-[#E5E7EB]">
              {answersFor(facts).map(({ question, answer }, index) => (
                <li key={question}>
                  <button
                    onClick={() => setOpenQuestion(openQuestion === index ? null : index)}
                    aria-expanded={openQuestion === index}
                    className="flex w-full cursor-pointer items-center justify-between gap-2 py-2.5 text-left font-medium text-[#1D1D1F] hover:text-[#0071E3]"
                  >
                    <span>{question}</span>
                    <ChevronRight className={`h-3.5 w-3.5 shrink-0 text-[#6E6E73] transition-transform ${openQuestion === index ? "rotate-90" : ""}`} />
                  </button>
                  {openQuestion === index && <p className="pb-3 leading-relaxed text-[#6E6E73]">{answer}</p>}
                </li>
              ))}
            </ul>
          </div>
        </section>
      )}

      {speaking && (
        <div role="status" className="w-64 space-y-2 rounded-2xl border border-[#E5E7EB] bg-white p-3.5 text-xs shadow-lg">
          <div className="flex items-start gap-2">
            <p className="flex-1 leading-relaxed text-[#1D1D1F]">{advice.text}</p>
            <button onClick={() => setDismissed(advice.id)} aria-label="Dismiss" className="cursor-pointer rounded-full p-0.5 text-[#6E6E73] hover:bg-[#F5F5F7]">
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          {advice.action && <button onClick={act} className="cursor-pointer font-semibold text-[#0066CC] hover:underline">{advice.action.label}</button>}
        </div>
      )}

      <button
        ref={button}
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        aria-controls={open ? "pip-panel" : undefined}
        aria-label={open ? "Close help from Pip" : "Get help from Pip"}
        className="cursor-pointer rounded-full border border-[#E5E7EB] bg-white p-1.5 shadow-lg transition hover:shadow-xl focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0071E3]"
      >
        <Pip mood={ready ? advice.mood : "calm"} />
      </button>
    </div>
  );
}
