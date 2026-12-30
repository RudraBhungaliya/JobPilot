export type TrackerStatus = "SAVED" | "QUEUED" | "RUNNING" | "NEEDS_SIGN_IN" | "NEEDS_INTERVENTION" | "SUBMITTED" | "FAILED" | "ARCHIVED";

const GROUPS: Record<TrackerStatus, string[]> = {
  SAVED: ["DISCOVERED", "SAVED", "MATCHED", "PENDING"],
  QUEUED: ["QUEUED", "RETRYING"],
  RUNNING: ["RUNNING", "SUBMITTING", "TAILORING", "RESUMED", "READY_TO_SUBMIT"],
  // The server says WAITING_FOR_USER for this too. The open question tells them apart.
  NEEDS_SIGN_IN: [],
  NEEDS_INTERVENTION: ["WAITING_FOR_USER", "REVIEW_REQUIRED", "VERIFICATION_PENDING"],
  SUBMITTED: ["SUBMITTED", "APPLIED", "INTERVIEW", "OFFER"],
  FAILED: ["FAILED", "REJECTED"],
  ARCHIVED: ["ARCHIVED", "WITHDRAWN", "SKIPPED"],
};

/** Only applications that really are in the queue may be shown as queued. */
export function toTrackerStatus(status: string | undefined, questions?: Array<{ type?: string }> | null): TrackerStatus {
  if (status === "WAITING_FOR_USER" && questions?.some((question) => question.type === "sign_in")) return "NEEDS_SIGN_IN";
  const group = (Object.keys(GROUPS) as TrackerStatus[]).find((key) => GROUPS[key].includes(status ?? ""));
  return group ?? "SAVED";
}

/** Nothing happens until the candidate does something. */
export const needsCandidate = (status: TrackerStatus): boolean => status === "NEEDS_SIGN_IN" || status === "NEEDS_INTERVENTION";

/** In the queue: waiting, being filled in, or waiting for the candidate. */
export const isInQueue = (status: TrackerStatus): boolean =>
  status === "QUEUED" || status === "RUNNING" || needsCandidate(status);

export const TRACKER_LABELS: Record<TrackerStatus, string> = {
  SAVED: "SAVED",
  QUEUED: "QUEUED",
  RUNNING: "FORM-FILLING",
  NEEDS_SIGN_IN: "SIGN IN FIRST",
  NEEDS_INTERVENTION: "NEEDS REVIEW",
  SUBMITTED: "SUBMITTED",
  FAILED: "FAILED",
  ARCHIVED: "REMOVED",
};
