import type { StorePublishDraft, StorePublisherListing } from "@matrix-os/contracts/store";

export type TimelineState = "done" | "current" | "pending" | "failed" | "skipped";
export interface TimelineStep { label: string; state: TimelineState; detail: string }

const VISIBILITY = { public: "Public", org: "Your org only", link: "Anyone with the link" } as const;

/**
 * R-RV-3 timeline. A step that has not run is pending, never passed; checks pass only with at least
 * one passed check and no failure; human review shows as not needed when the platform says so.
 */
export function timelineSteps(draft: Pick<StorePublishDraft, "submission" | "visibility">, listing: StorePublisherListing | null): TimelineStep[] {
  const latest = listing?.latest ?? null;
  const checks = latest?.checks ?? [];
  const failed = checks.filter(c => c.status === "failed");
  const passed = checks.filter(c => c.status === "passed");
  // Same rule as the platform and StorePublish.tla: every check ran and passed.
  const allPassed = checks.length > 0 && passed.length === checks.length;
  const checkState: TimelineState = !latest || latest.state === "checks" ? "current" : failed.length || (latest.state === "rejected" && !allPassed) ? "failed" : allPassed ? "done" : "pending";
  const reviewState: TimelineState = !latest || checkState !== "done" ? "pending" : !latest.reviewRequired ? "skipped" : latest.state === "in_review" ? "current" : latest.state === "rejected" ? "failed" : "done";
  const liveState: TimelineState = latest?.state === "live" ? "done" : latest?.state === "rejected" ? "failed" : "pending";
  const submitted = draft.submission ? `${new Date(draft.submission.submittedAt).toLocaleString()} · version ${draft.submission.version} · ` : "";
  const reviewDetail: Record<TimelineState, string> = { skipped: "Not needed for this listing", current: "Usually within 1 business day", failed: latest?.review?.message || "Not approved", done: "Approved", pending: "After the checks" };
  return [
    { label: "Submitted", state: "done", detail: `${submitted}${VISIBILITY[draft.visibility]}` },
    { label: checkState === "done" ? "Automatic checks passed" : checkState === "failed" ? "Automatic checks failed" : "Automatic checks", state: checkState,
      detail: checkState === "done" ? `${passed.length} checks passed` : checkState === "failed" ? failed.map(c => c.checkId.replace(/_/g, " ")).join(", ") : "Running" },
    { label: "Human review", state: reviewState, detail: reviewDetail[reviewState] },
    { label: "Live", state: liveState, detail: liveState === "done" ? "Live in the Matrix Store" : "" },
  ];
}

export function shouldPollTimeline(listing: StorePublisherListing | null): boolean {
  return !listing?.latest || listing.latest.state === "checks" || listing.latest.state === "in_review";
}
