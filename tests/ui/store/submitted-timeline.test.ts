import { describe, expect, it } from "vitest";
import type { StorePublisherListing } from "../../../packages/contracts/src/store/index.js";
import { timelineSteps } from "../../../packages/ui/src/store/submitted-timeline-model.js";

const draft = { visibility: "public" as const, submission: { listingId: "l", versionId: "v", version: "1.0.0", submittedAt: "2026-12-08T03:00:00.000Z" } };
const listing = (latest: Partial<NonNullable<StorePublisherListing["latest"]>>): StorePublisherListing => ({
  listingId: "l", slug: "garden", name: "Garden", visibility: "public", status: "draft", installCount: 0, rating: { average: 0, count: 0 }, live: null,
  latest: { versionId: "v", version: "1.0.0", state: "checks", reviewRequired: true, submittedAt: "2026-12-08T03:00:00.000Z", decidedAt: null, checks: [], review: null, ...latest },
});

describe("Submitted timeline (R-RV-3, no vacuous success)", () => {
  it("zero check rows never read as 'Automatic checks passed', even past the checks state", () => {
    const steps = timelineSteps(draft, listing({ state: "in_review", checks: [] }));
    expect(steps[1]).toMatchObject({ label: "Automatic checks", state: "pending" });
    expect(steps[2]?.state).toBe("pending");
  });

  it("one failed check fails the step and names it; Live never shows done before the platform says live", () => {
    const steps = timelineSteps(draft, listing({ state: "rejected", checks: [{ checkId: "manifest", status: "passed", detail: "" }, { checkId: "secret_rescan", status: "failed", detail: "" }] }));
    expect(steps[1]).toMatchObject({ label: "Automatic checks failed", state: "failed", detail: "secret rescan" });
    expect(steps[3]?.state).toBe("failed");
  });

  it("review not required is shown as not needed, and live is done only when live", () => {
    const passed = [{ checkId: "manifest" as const, status: "passed" as const, detail: "" }];
    expect(timelineSteps(draft, listing({ state: "live", reviewRequired: false, checks: passed })).map(s => s.state)).toEqual(["done", "done", "skipped", "done"]);
    expect(timelineSteps(draft, null).map(s => s.state)).toEqual(["done", "current", "pending", "pending"]);
  });

  it("a skipped check is not a pass", () => {
    const steps = timelineSteps(draft, listing({ state: "rejected", checks: [{ checkId: "manifest", status: "passed", detail: "" }, { checkId: "size", status: "skipped", detail: "" }] }));
    expect(steps[1]?.state).toBe("failed");
  });

  it("a newer version submitted elsewhere is never shown as this draft's result (Codex P1)", () => {
    const passed = [{ checkId: "manifest" as const, status: "passed" as const, detail: "" }];
    const steps = timelineSteps(draft, listing({ versionId: "other", version: "1.1.0", state: "live", reviewRequired: false, checks: passed }));
    expect(steps[3]).toMatchObject({ label: "Live", state: "skipped", detail: "Replaced by version 1.1.0, submitted from another computer" });
    expect(steps.slice(1).every(s => s.state !== "done")).toBe(true);
  });

  it("a withdrawn version says so instead of waiting forever (Codex P1)", () => {
    const steps = timelineSteps(draft, listing({ state: "withdrawn" }));
    expect(steps[3]).toMatchObject({ label: "Live", state: "failed", detail: "Withdrawn" });
  });

  it.each(["org", "link"] as const)("a version published %s-only is never shown as Live: nobody else can install it yet (Codex P0-4)", visibility => {
    const passed = [{ checkId: "manifest" as const, status: "passed" as const, detail: "" }];
    const steps = timelineSteps({ ...draft, visibility }, { ...listing({ state: "live", reviewRequired: false, checks: passed }), visibility, status: "live" });
    expect(steps[3]).toEqual({ label: "Live", state: "skipped", detail: "Not available yet · sharing with your org or by link is coming soon. Publish a new version as Public to list it." });
    expect(steps.some(step => step.detail.includes("Live in the Matrix Store"))).toBe(false);
  });
});
