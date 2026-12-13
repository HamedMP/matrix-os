import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StoreInstallPlanSchema, type StoreListing } from "../../../packages/contracts/src/store/index.js";
import type { AppGalleryService } from "../../../packages/gateway/src/app-gallery/service.js";
import { markAuthContextReady, setPlatformVerifiedPrincipal } from "../../../packages/gateway/src/request-principal.js";
import { createStorePlatformClient } from "../../../packages/gateway/src/store/platform-client.js";
import { registerStoreRoutes, type StoreRuntime } from "../../../packages/gateway/src/store/routes.js";
import { storeScopesDigest } from "../../../packages/gateway/src/store/scope-digest.js";

/**
 * ENG-764 Codex r10 (round-9 P2-2, community half). Outcome: when an org member asks their admin
 * for an app, the access the install dialog showed them is the access of the release the request
 * names.
 * Fault: the plan read its permissions from the public listing and then asked the org's gate,
 * which judges whatever release is live. A listing read that was behind (a cache, or a release
 * going live between the two reads) gave a plan that showed release 1's access and carried
 * release 2's id. The gateway now names the scope set it is about to show, the platform refuses
 * when the release it judges declares another, and such a plan is not made (`conflict`: plan again).
 */
const LISTING_ID = "abc123:garden";
const V1 = "11111111-2222-4333-8444-555555555555";
const V2 = "22222222-2222-4333-8444-555555555555";
const READS = { id: "gmail", name: "Gmail", optional: false, actions: ["list_messages"] };
const SENDS = { id: "gmail", name: "Gmail", optional: false, actions: ["list_messages", "send_email"] };
const listing = (version: string, worksWith: StoreListing["worksWith"]): StoreListing => ({
  id: LISTING_ID, slug: "garden", kind: "app", name: "Garden", tagline: "Plan your garden", description: "Plan your garden.", category: "home-life",
  icon: { type: "system", slug: "app" }, creator: { kind: "person", name: "sam" }, firstParty: false, version, rating: { average: 0, count: 0 }, installCount: 0,
  worksWith, highlights: [], publishedAt: "2026-12-01T00:00:00.000Z", updatedAt: "2026-12-08T00:00:00.000Z",
});

let root: string, homePath: string;
let runtime: StoreRuntime | undefined;
/** What the public listing read answers, and the release the platform's gate judges (the live one). */
let shown: StoreListing;
let live: { versionId: string; worksWith: StoreListing["worksWith"] };
/** A platform from before computers could name a scope set ignores the digest and repeats none. */
let platformReadsDigests: boolean;
let inOrg: boolean;
let decision: "instant" | "approval_required";
let gateDigests: (string | null)[];
let artifactRequests: number;

beforeEach(async () => {
  root = await mkdtemp(join(await realpath(tmpdir()), "matrix-store-plan-release-"));
  homePath = join(root, "home");
  await mkdir(homePath);
  shown = listing("1.0.0", [READS]);
  live = { versionId: V1, worksWith: [READS] };
  platformReadsDigests = true;
  inOrg = true;
  decision = "approval_required";
  gateDigests = [];
  artifactRequests = 0;
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});
afterEach(async () => { vi.restoreAllMocks(); await runtime?.close(); runtime = undefined; await rm(root, { recursive: true, force: true }); });

function build(): Hono {
  const platform = createStorePlatformClient({
    url: "http://platform.test", machine: { token: "t", handle: "maya" },
    fetchImpl: async url => {
      const target = new URL(String(url));
      const path = decodeURIComponent(target.pathname);
      if (path.endsWith("/store/switches")) return Response.json({ install: true, publish: true });
      if (path === `/api/store/v2/listings/${LISTING_ID}`) return Response.json(shown);
      if (path.endsWith("/store/orgs")) return Response.json({ items: inOrg ? [{ id: "org_acme", name: "Acme Studio", role: "member" }] : [] });
      if (path.endsWith("/store/gate")) {
        // As the platform's gate answers (orgInstallGate): about the live release, refusing a
        // computer that named another scope set than that release declares.
        const named = target.searchParams.get("scopesDigest");
        gateDigests.push(named);
        const judged = storeScopesDigest(live.worksWith);
        if (platformReadsDigests && named && named !== judged) return Response.json({ error: "conflict" }, { status: 409 });
        return Response.json({ decision, risk: "broad", reasons: ["gmail"], versionId: live.versionId, ...(platformReadsDigests && named ? { scopesDigest: judged } : {}) });
      }
      if (path.endsWith("/artifact")) { artifactRequests += 1; return Response.json({ error: "unavailable" }, { status: 503 }); }
      return new Response(null, { status: 404 });
    },
  });
  const app = new Hono();
  app.use("*", async (c, next) => { markAuthContextReady(c); setPlatformVerifiedPrincipal(c, "owner"); await next(); });
  const gallery = { list: async () => [], install: async () => { throw new Error("unused"); } } as unknown as AppGalleryService;
  runtime = registerStoreRoutes(app, {
    homePath, ownerIds: ["owner"], env: { MATRIX_FLAGS: "all" } as NodeJS.ProcessEnv, platform, gallery,
    installJobTiming: { shutdownMs: 50 }, appRegistry: null, computer: { name: "Maya's Matrix", version: "2026.12.1" },
  });
  return app;
}
const post = (app: Hono, path: string, body: unknown) => app.request(path, { method: "POST", headers: { "content-type": "application/json", "x-matrix-store-client-shape": "2" }, body: JSON.stringify(body) });
const answer = async (response: Response) => ({ status: response.status, body: await response.json() as unknown });

describe("a community install plan and the release the org's gate judged", () => {
  it("shows the access of the release it names", async () => {
    const plan = StoreInstallPlanSchema.parse(await (await post(build(), "/api/store/installs/plan", { listingId: LISTING_ID })).json());
    expect(plan.permissions).toEqual([{ service: "gmail", serviceName: "Gmail", actions: ["list_messages"] }]);
    expect(plan.org).toEqual({ id: "org_acme", name: "Acme Studio", decision: "approval_required", reasons: ["gmail"], versionId: V1 });
    // The gate was asked about the scope set the plan shows.
    expect(gateDigests).toEqual([storeScopesDigest([READS])]);
  });

  it("makes no plan from a listing read that is behind the live release: the owner plans again", async () => {
    // Release 2 is live and asks for more; the public listing read still answers release 1.
    live = { versionId: V2, worksWith: [SENDS] };
    const app = build();
    expect(await answer(await post(app, "/api/store/installs/plan", { listingId: LISTING_ID }))).toEqual({ status: 409, body: { error: "conflict" } });

    // Once the listing read has caught up, the plan is the live release's.
    shown = listing("1.1.0", [SENDS]);
    const plan = StoreInstallPlanSchema.parse(await (await post(app, "/api/store/installs/plan", { listingId: LISTING_ID })).json());
    expect(plan.permissions).toEqual([{ service: "gmail", serviceName: "Gmail", actions: ["list_messages", "send_email"] }]);
    expect(plan.org?.versionId).toBe(V2);
  });

  it("does not take an answer that was not about the shown scope set (a platform from before it could be named)", async () => {
    platformReadsDigests = false;
    live = { versionId: V2, worksWith: [SENDS] };
    const plan = StoreInstallPlanSchema.parse(await (await post(build(), "/api/store/installs/plan", { listingId: LISTING_ID })).json());
    expect(plan).toMatchObject({ org: null, orgPolicy: "unavailable" });
  });

  it("starts nothing from a plan whose release was replaced since it was shown: the owner plans again", async () => {
    decision = "instant";
    const app = build();
    const plan = StoreInstallPlanSchema.parse(await (await post(app, "/api/store/installs/plan", { listingId: LISTING_ID })).json());
    expect(plan.org).toMatchObject({ decision: "instant" });

    live = { versionId: V2, worksWith: [SENDS] };
    const start = { type: "start", planId: plan.planId, planRevision: plan.planRevision, skipped: [] };
    expect(await answer(await post(app, "/api/store/installs", start))).toEqual({ status: 409, body: { error: "conflict" } });
    expect(artifactRequests).toBe(0);
  });

  it("outside an org there is no gate to disagree with: the plan is the listing's", async () => {
    inOrg = false;
    live = { versionId: V2, worksWith: [SENDS] };
    const plan = StoreInstallPlanSchema.parse(await (await post(build(), "/api/store/installs/plan", { listingId: LISTING_ID })).json());
    expect(plan).toMatchObject({ org: null, version: "1.0.0" });
    expect(plan.orgPolicy).toBeUndefined();
    expect(gateDigests).toEqual([]);
  });
});
