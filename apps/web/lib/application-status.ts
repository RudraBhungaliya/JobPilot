export type TrackerStatus = "SAVED" | "QUEUED" | "RUNNING" | "NEEDS_INTERVENTION" | "SUBMITTED" | "FAILED" | "ARCHIVED";

const GROUPS: Record<TrackerStatus, string[]> = {
  SAVED: ["DISCOVERED", "SAVED", "MATCHED", "PENDING"],
  QUEUED: ["QUEUED", "RETRYING"],
  RUNNING: ["RUNNING", "SUBMITTING", "TAILORING", "RESUMED", "READY_TO_SUBMIT"],
  NEEDS_INTERVENTION: ["WAITING_FOR_USER", "REVIEW_REQUIRED", "VERIFICATION_PENDING"],
  SUBMITTED: ["SUBMITTED", "APPLIED", "INTERVIEW", "OFFER"],
  FAILED: ["FAILED", "REJECTED"],
  ARCHIVED: ["ARCHIVED", "WITHDRAWN", "SKIPPED"],
};

/** Only applications that really are in the queue may be shown as queued. */
export function toTrackerStatus(status: string | undefined): TrackerStatus {
  const group = (Object.keys(GROUPS) as TrackerStatus[]).find((key) => GROUPS[key].includes(status ?? ""));
  return group ?? "SAVED";
}

/** In the queue: waiting, being filled in, or waiting for the candidate. */
export const isInQueue = (status: TrackerStatus): boolean =>
  status === "QUEUED" || status === "RUNNING" || status === "NEEDS_INTERVENTION";

export const TRACKER_LABELS: Record<TrackerStatus, string> = {
  SAVED: "SAVED",
  QUEUED: "QUEUED",
  RUNNING: "FORM-FILLING",
  NEEDS_INTERVENTION: "NEEDS REVIEW",
  SUBMITTED: "SUBMITTED",
  FAILED: "FAILED",
  ARCHIVED: "REMOVED",
};
