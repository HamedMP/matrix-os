// @vitest-environment jsdom
// Outcome (Codex r8 P1-6): a publisher's "Where installs came from" reflects where people pressed Get
// (search, a category, Made for you, a shared link, their org's store), and an install still works on
// a computer whose older gateway does not know the field.
// Faults detected: every install reported as "Other"; installs refused outright by an older gateway.
import { describe, expect, it, vi } from "vitest";
import type { StoreInstallJob, StoreInstallSource, StoreInstallStart } from "../../../packages/contracts/src/store/index.js";
import { StoreInstallJobSchema } from "../../../packages/contracts/src/store/index.js";
import { createStoreClient, StoreRequestError, type StorePort } from "../../../packages/ui/src/store/store-port.js";
import { storeInstallSource } from "../../../packages/ui/src/store/store-install-source.js";

const job: StoreInstallJob = StoreInstallJobSchema.parse({
  id: "33333333-3333-4333-8333-333333333333", listingId: "pub1:notes", name: "Notes", version: "1.0.0", firstParty: false, state: "downloading", stepsDone: 0, errorCode: null,
  failedStep: null, launchPath: null, limitedBy: [], revision: 1, updatedAt: "2026-12-08T00:00:00.000Z",
});
const start = (source?: StoreInstallSource): StoreInstallStart =>
  ({ type: "start", planId: "44444444-4444-4444-8444-444444444444", planRevision: 1, skipped: [], shareWithOrg: false, ...(source ? { source } : {}) });

describe("where an install started", () => {
  it("names the page Get was pressed on, and a shared link opened at a listing", () => {
    expect(storeInstallSource({ kind: "search", q: "notes" })).toBe("search");
    expect(storeInstallSource({ kind: "category", category: "work" })).toBe("category");
    expect(storeInstallSource({ kind: "section", section: "forYou" })).toBe("made_for_you");
    expect(storeInstallSource({ kind: "org", orgId: "org_acme" })).toBe("org");
    expect(storeInstallSource({ kind: "listing", id: "pub1:notes", from: { kind: "search", q: "notes" } })).toBe("search");
    // A listing keeps the source its opener gave it (a shared link, a Made for you tile), else its page.
    expect(storeInstallSource({ kind: "listing", id: "pub1:notes", from: { kind: "discover" }, source: "link" })).toBe("link");
    expect(storeInstallSource({ kind: "listing", id: "pub1:notes", from: { kind: "discover" }, source: "made_for_you" })).toBe("made_for_you");
    // The same listing opened again from Discover is not a link install.
    expect(storeInstallSource({ kind: "listing", id: "pub1:notes", from: { kind: "discover" } })).toBe("other");
    expect(storeInstallSource({ kind: "discover" })).toBe("other");
  });

  it("sends the source, and retries once without it when an older gateway refuses the field", async () => {
    const bodies: unknown[] = [];
    const installStart = vi.fn(async (body: StoreInstallStart) => {
      bodies.push(body);
      if ("source" in body) throw new StoreRequestError("invalid_request");
      return job;
    });
    const client = createStoreClient({ installStart } as unknown as StorePort);
    await expect(client.installStart(start("search"))).resolves.toMatchObject({ id: job.id });
    expect(bodies).toEqual([start("search"), start()]);
  });

  it("does not retry a refusal that is not about the field", async () => {
    const installStart = vi.fn(async () => { throw new StoreRequestError("invalid_request"); });
    const client = createStoreClient({ installStart } as unknown as StorePort);
    await expect(client.installStart(start())).rejects.toMatchObject({ code: "invalid_request" });
    expect(installStart).toHaveBeenCalledTimes(1);
  });
});
