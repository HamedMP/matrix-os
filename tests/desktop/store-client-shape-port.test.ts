import { describe, expect, it } from "vitest";
import { createElectronStorePort } from "@desktop/renderer/src/features/store/electron-store-port";
import type { ApiClient } from "@desktop/renderer/src/lib/api";

// ENG-764 Codex r10 P1-2. Outcome: Electron Desktop gets the Store's newer answer fields (an
// unsettled app's mark, the release a blocked plan is about). Fault: the gateway adds them only
// for a client that says it reads them, and the Electron transport did not say so.
describe("Electron Store transport: the answer shape it asks for", () => {
  it("says it reads shape 2 on every Store request, whatever the verb, and not on the integration inventory", async () => {
    const seen: { path: string; shape: string | undefined }[] = [];
    const record = (path: string, options?: { headers?: Record<string, string> }) => { seen.push({ path, shape: options?.headers?.["x-matrix-store-client-shape"] }); return Promise.resolve({}); };
    const runtime = {
      get: (path: string, options?: { headers?: Record<string, string> }) => record(path, options),
      post: (path: string, _body: unknown, options?: { headers?: Record<string, string> }) => record(path, options),
      put: (path: string, _body: unknown, options?: { headers?: Record<string, string> }) => record(path, options),
      patch: (path: string, _body: unknown, options?: { headers?: Record<string, string> }) => record(path, options),
      delete: (path: string, _body: unknown, options?: { headers?: Record<string, string> }) => record(path, options),
    };
    const port = createElectronStorePort({ forRuntime: () => runtime } as unknown as ApiClient, "primary", "app.matrix-os.com", () => undefined);
    const signal = new AbortController().signal;
    const listing = "aaaaaaaaaaaa:garden-planner";
    await Promise.all([
      port.flags(signal), port.home(signal), port.catalog({}, signal), port.search({ q: "garden" }, signal), port.listing(listing, signal), port.reviews(listing, undefined, signal),
      port.installed(signal), port.updates(signal), port.installPlan(listing, signal), port.installJob("11111111-2222-4333-8444-555555555555", signal),
      port.installStart({ type: "start", planId: "11111111-2222-4333-8444-555555555555", planRevision: 1, skipped: [], shareWithOrg: false }),
      port.updateApp("garden-planner", false), port.uninstall("garden-planner"), port.restore("garden-planner", { trashPath: ".trash/x", entryId: "y" }),
      port.setRating(listing, { stars: 5 } as never), port.publishApps(signal), port.draftCreate("garden-planner"), port.draftGet("d1", signal),
      port.draftPatch("d1", {} as never), port.draftAction("d1", "discard"), port.draftAction("d1", "submit"), port.publisherListings(signal),
      port.listingAnalytics!(listing, signal), port.orgs(signal), port.orgStore("org_acme", signal),
      port.orgAction("org_acme", { type: "set_approval", listingId: listing, enabled: false, baseRevision: 2 }),
    ]);
    expect(seen).toHaveLength(26);
    expect(seen.filter(request => request.shape !== "2")).toEqual([]);

    seen.length = 0;
    await port.connections(signal);
    expect(seen).toEqual([{ path: "/api/integrations", shape: undefined }]);
  });
});
