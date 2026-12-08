import type { StorePublisherListing } from "@matrix-os/contracts/store";

const VISIBILITY = { public: "Public", org: "Org only", link: "Link only" } as const;

/** R-PS-1: one line per listing state, from the platform's view of this publisher. */
export function listingStateLine(listing: StorePublisherListing): { label: string; detail: string; tone: "live" | "pending" | "failed" } {
  const latest = listing.latest;
  if (!latest) return { label: "Draft", detail: "Not submitted", tone: "pending" };
  const rating = listing.rating.count > 0 ? ` · ★ ${listing.rating.average.toFixed(1)}` : "";
  switch (latest.state) {
    // Only a public listing can be installed by anyone else, so only it is called Live.
    case "live": return listing.visibility !== "public" ? { label: "Not available yet", detail: `v${latest.version} · ${VISIBILITY[listing.visibility]} · Coming soon`, tone: "pending" } : { label: "Live", detail: `v${latest.version} · ${VISIBILITY[listing.visibility]} · ${listing.installCount} install${listing.installCount === 1 ? "" : "s"}${rating}`, tone: "live" };
    case "checks": return listing.status === "live" ? { label: "New version pending", detail: `v${latest.version} · live users keep the current version until it passes`, tone: "pending" } : { label: "Automatic checks", detail: `v${latest.version} · running`, tone: "pending" };
    case "in_review": return { label: "In review", detail: `v${latest.version} · usually within 1 business day`, tone: "pending" };
    case "rejected": {
      const failed = latest.checks.filter(c => c.status === "failed").map(c => c.checkId.replace(/_/g, " "));
      const reason = latest.review ? `${latest.review.ruleId ? `Rule ${latest.review.ruleId} · ` : ""}${latest.review.message || "Not approved"}` : failed.length ? `Failed: ${failed.join(", ")}` : "Not approved";
      return { label: latest.review?.decision === "changes_requested" ? "Reviewer replied" : "Rejected", detail: reason, tone: "failed" };
    }
    case "withdrawn": return { label: "Withdrawn", detail: `v${latest.version}`, tone: "pending" };
    default: { const exhaustive: never = latest.state; return exhaustive; }
  }
}
