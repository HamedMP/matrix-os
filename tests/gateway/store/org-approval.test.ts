import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StoreError, StoreInstallJobSchema, StoreInstallPlanSchema, firstPartyListingFromGalleryApp, type StoreInstallJob } from "../../../packages/contracts/src/store/index.js";
import { starterRelease } from "../../../packages/gateway/src/store/scope-digest.js";
import { createAppGalleryService, type AppGalleryService } from "../../../packages/gateway/src/app-gallery/service.js";
import { withOwnerFileMutation } from "../../../packages/gateway/src/owner-file-mutations.js";
import { markAuthContextReady, setPlatformVerifiedPrincipal } from "../../../packages/gateway/src/request-principal.js";
import { createStoreInstallApproval } from "../../../packages/gateway/src/store/install-plan.js";
import { createStorePlatformClient } from "../../../packages/gateway/src/store/platform-client.js";
import { mapStoreError, registerStoreRoutes, type StoreRuntime } from "../../../packages/gateway/src/store/routes.js";

const PLACEHOLDER = "__MATRIX_APP_DEFINITION__";
const folio = { id: "folio", name: "Folio", collection: "personal", category: "Finance", description: "A ledger", tagline: "Your spending", icon: "wallet", accent: "forest", view: "finance", entity: "Expense", fields: [{ key: "amount", label: "Amount", kind: "money" }], services: [], importGoal: "Extract receipts", highlights: ["Currency totals"] };
const LISTING_ID = "matrix:folio";
type Decision = { decision: "instant" | "approval_required"; risk: "low" | "broad"; reasons: string[] };
/** The platform's answer: its decision and the release it judged. */
type Gate = Decision & { versionId: string | null; scopes: string[] };
const LIVE = "live-release";

let root: string, homePath: string;
let runtime: StoreRuntime | undefined;
beforeEach(async () => {
  root = await mkdtemp(join(await realpath(tmpdir()), "matrix-store-org-approval-"));
  homePath = join(root, "home");
  await mkdir(homePath);
  await mkdir(join(root, "starter/dist"), { recursive: true });
  await mkdir(join(root, "starter/src"));
  await writeFile(join(root, "catalog.json"), JSON.stringify({ version: 1, apps: [folio] }));
  await writeFile(join(root, "starter/dist/index.html"), `<script type="application/json" id="matrix-app-definition">${PLACEHOLDER}</script>`);
  await writeFile(join(root, "starter/index.html"), `<script>${PLACEHOLDER}</script>`);
  await writeFile(join(root, "starter/src/definition.json"), "{}");
  await writeFile(join(root, "starter/package.json"), '{"scripts":{"build":"vite build"}}');
});
afterEach(async () => { await runtime?.close(); runtime = undefined; await rm(root, { recursive: true, force: true }); });

/**
 * The real gateway routes, platform client and starter gallery; only the platform's HTTP answers
 * are scripted. `beforeInstall` runs when the Store hands the starter to the gallery, before the
 * gallery takes the owner-file lock. `gate` may answer with a promise (a platform that is slow).
 */
function build(answer: {
  gate: Decision; onGateCheck?(nth: number): void | Promise<void>; beforeInstall?(): void | Promise<void>; authorizeMs?: number; onAction?(action: unknown): Response;
  /**
   * The starter release the platform has stored, against the scope set the computer names:
   * the same set (the default), another one (it refuses, 409), or a platform from before the
   * computer could name one (it ignores the digest and does not repeat it).
   */
  stored?: "same" | "other" | "before-digests";
}) {
  let gateChecks = 0;
  const gateQueries: { versionId: string | null; scopesDigest: string | null }[] = [];
  const platform = createStorePlatformClient({
    url: "http://platform.test", machine: { token: "t", handle: "maya" },
    fetchImpl: async (url, init) => {
      const target = new URL(String(url));
      const path = decodeURIComponent(target.pathname);
      if (path.endsWith("/store/actions") && answer.onAction) return answer.onAction(JSON.parse(String(init?.body)));
      if (path.endsWith("/store/switches")) return Response.json({ install: true, publish: true });
      if (path.endsWith("/store/orgs")) return Response.json({ items: [{ id: "org_acme", name: "Acme Studio", role: "member" }] });
      if (path.endsWith("/store/gate")) {
        gateChecks += 1;
        const query = { versionId: target.searchParams.get("versionId"), scopesDigest: target.searchParams.get("scopesDigest") };
        gateQueries.push(query);
        await answer.onGateCheck?.(gateChecks);
        // As the platform's gate answers: about the release that was named, with the digest it compared.
        if (query.scopesDigest && answer.stored === "other") return Response.json({ error: "conflict" }, { status: 409 });
        return Response.json({ ...answer.gate, versionId: query.versionId ?? LIVE, scopes: [], ...(query.scopesDigest && answer.stored !== "before-digests" ? { scopesDigest: query.scopesDigest } : {}) });
      }
      return new Response(null, { status: 404 });
    },
  });
  const real = createAppGalleryService({ homePath, catalogPath: join(root, "catalog.json"), templatePath: join(root, "starter") });
  const gallery: AppGalleryService = { ...real, install: async (id, options) => { await answer.beforeInstall?.(); return real.install(id, options); } };
  const app = new Hono();
  app.use("*", async (c, next) => { markAuthContextReady(c); setPlatformVerifiedPrincipal(c, "owner"); await next(); });
  runtime = registerStoreRoutes(app, {
    homePath, ownerIds: ["owner"], env: { MATRIX_FLAGS: "all" } as NodeJS.ProcessEnv, platform, gallery,
    installJobTiming: { shutdownMs: 50, ...(answer.authorizeMs ? { authorizeMs: answer.authorizeMs } : {}) },
    appRegistry: { register: async () => undefined }, computer: { name: "Maya's Matrix", version: "2026.12.1" },
  });
  return { app, gateChecks: () => gateChecks, gateQueries };
}
// As a current Store client asks: it reads the newer answer fields (client-shape.test.ts covers one that does not).
const post = (app: Hono, path: string, body: unknown) => app.request(path, { method: "POST", headers: { "content-type": "application/json", "x-matrix-store-client-shape": "2" }, body: JSON.stringify(body) });
const installedApps = () => readdir(join(homePath, "apps")).catch((error: NodeJS.ErrnoException) => { if (error.code === "ENOENT") return [] as string[]; throw error; });
async function startStarter(app: Hono): Promise<string> {
  const plan = StoreInstallPlanSchema.parse(await (await post(app, "/api/store/installs/plan", { listingId: LISTING_ID })).json());
  expect(plan.org).toMatchObject({ id: "org_acme", decision: "instant" });
  const started = await post(app, "/api/store/installs", { type: "start", planId: plan.planId, planRevision: plan.planRevision, skipped: plan.integrations.map(s => s.id) });
  expect(started.status).toBe(202);
  return StoreInstallJobSchema.parse(await started.json()).id;
}

async function waitForTerminal(app: Hono, id: string): Promise<StoreInstallJob> {
  for (let i = 0; i < 200; i += 1) {
    const job = StoreInstallJobSchema.parse(await (await app.request(`/api/store/installs/${id}`)).json());
    if (job.state === "installed" || job.state === "failed") return job;
    await new Promise(r => setTimeout(r, 10));
  }
  throw new Error("install never finished");
}

// Codex r5 P0-2. Fault: a Made by Matrix install that was accepted (or resumed) publishing on the
// approval it had when it was queued, after the admin revoked it.
describe.skipIf(process.platform !== "linux")("org approval for Made by Matrix installs (R-OR-5)", () => {
  it("rechecks the org's approval right before the starter is published, and publishes nothing once it is revoked", async () => {
    const answer: Parameters<typeof build>[0] = { gate: { decision: "instant", risk: "low", reasons: [] } };
    // Checks 1 and 2 are the plan and the start; the third is the job, when it runs.
    answer.onGateCheck = nth => { if (nth === 3) answer.gate = { decision: "approval_required", risk: "low", reasons: [] }; };
    const { app, gateChecks } = build(answer);
    const job = await waitForTerminal(app, await startStarter(app));
    expect(job).toMatchObject({ state: "failed", launchPath: null });
    expect(gateChecks()).toBe(3);
    expect(await installedApps()).toEqual([]);
  });

  it("with the org's approval in place the starter installs", async () => {
    const { app } = build({ gate: { decision: "instant", risk: "low", reasons: [] } });
    expect(await waitForTerminal(app, await startStarter(app))).toMatchObject({ state: "installed", launchPath: "apps/folio" });
    expect(await installedApps()).toEqual(["folio"]);
  });

  // Codex r8 (r5 P0-2 remainder). Outcome: a starter is published only on an approval that is
  // still in force when the publication holds the owner-file lock.
  // Fault: the Store asked the org and then handed the starter to the gallery, which waits for
  // that lock. An approval the admin revoked during the wait was already read, so the starter
  // was published anyway.
  it("an approval revoked while the starter waited for the owner-file lock publishes nothing", async () => {
    const answer: Parameters<typeof build>[0] = { gate: { decision: "instant", risk: "low", reasons: [] } };
    const release = Promise.withResolvers<void>();
    let held = false;
    let holder: Promise<void> | undefined;
    // Another writer of the owner's files has the lock when the gallery asks for it.
    answer.beforeInstall = async () => {
      holder = withOwnerFileMutation(homePath, async () => { held = true; await release.promise; });
      await vi.waitFor(() => expect(held).toBe(true));
    };
    const { app } = build(answer);
    const id = await startStarter(app);
    await vi.waitFor(() => expect(held).toBe(true));
    // The admin revokes while the publication waits.
    answer.gate = { decision: "approval_required", risk: "low", reasons: [] };
    release.resolve();
    expect(await waitForTerminal(app, id)).toMatchObject({ state: "failed", launchPath: null });
    expect(await installedApps()).toEqual([]);
    await holder;
  });

  // Fault guarded: a check made with the lock held must not hold it for as long as the platform
  // takes. No answer in time publishes nothing, and the next writer of the owner's files runs.
  it("an org check that does not answer in time publishes nothing and frees the owner-file lock", async () => {
    const answer: Parameters<typeof build>[0] = { gate: { decision: "instant", risk: "low", reasons: [] }, authorizeMs: 40 };
    const never = new Promise<void>(() => undefined);
    // Checks 1 to 4 are the plan, the start, the job when it runs and the job before it waits for
    // the lock. The fifth is made with the lock held, and never gets an answer.
    answer.onGateCheck = nth => nth >= 5 ? never : undefined;
    const { app } = build(answer);
    expect(await waitForTerminal(app, await startStarter(app))).toMatchObject({ state: "failed", launchPath: null });
    expect(await installedApps()).toEqual([]);
    expect(await withOwnerFileMutation(homePath, async () => "next")).toBe("next");
  });

  // Codex r9 P1-1. Outcome: the org's answer for a starter is about the access this computer
  // grants (its bundled catalog's), or the starter is not installed.
  // Fault: the gate was asked about the listing id alone, so the platform judged the scope set it
  // had stored, which a newer host bundle can have added to.
  describe("the gate is asked about the bundled starter's own release and scope set", () => {
    const mail = { ...folio, services: [{ id: "gmail", name: "Gmail", actions: ["send_email"] }] };
    const bundledRelease = starterRelease(firstPartyListingFromGalleryApp(mail as never, "2026-12-01T00:00:00.000Z"));
    const noGrant = () => expect(readFile(join(homePath, "system/app-capabilities.json"), "utf8")).rejects.toMatchObject({ code: "ENOENT" });
    beforeEach(() => writeFile(join(root, "catalog.json"), JSON.stringify({ version: 1, apps: [mail] })));

    it("every question of an install names them, and a matching platform release installs the starter", async () => {
      const { app, gateQueries } = build({ gate: { decision: "instant", risk: "low", reasons: [] } });
      expect(await waitForTerminal(app, await startStarter(app))).toMatchObject({ state: "installed", launchPath: "apps/folio" });
      expect(gateQueries.length).toBeGreaterThanOrEqual(5);
      expect(new Set(gateQueries.map(query => JSON.stringify(query)))).toEqual(new Set([JSON.stringify(bundledRelease)]));
    });

    it.each([
      ["a platform release with another scope set", "other"],
      ["a platform that does not say it compared the scope set", "before-digests"],
    ] as const)("%s clears nothing: no plan to install from, no job, no grant", async (_case, stored) => {
      vi.spyOn(console, "warn").mockImplementation(() => undefined);
      const { app } = build({ gate: { decision: "instant", risk: "low", reasons: [] }, stored });
      const plan = StoreInstallPlanSchema.parse(await (await post(app, "/api/store/installs/plan", { listingId: LISTING_ID })).json());
      expect(plan).toMatchObject({ org: null, orgPolicy: "unavailable" });
      const started = await post(app, "/api/store/installs", { type: "start", planId: plan.planId, planRevision: plan.planRevision, skipped: [] });
      expect(started.status).toBe(503);
      expect(await installedApps()).toEqual([]);
      await noGrant();
      vi.restoreAllMocks();
    });

    it("a platform release that changes while the install runs stops it before any grant is written", async () => {
      vi.spyOn(console, "warn").mockImplementation(() => undefined);
      const answer: Parameters<typeof build>[0] = { gate: { decision: "instant", risk: "low", reasons: [] } };
      // Checks 1 and 2 are the plan and the start; from the third on (the job) the stored release differs.
      answer.onGateCheck = nth => { if (nth === 3) answer.stored = "other"; };
      const { app, gateChecks } = build(answer);
      expect(await waitForTerminal(app, await startStarter(app))).toMatchObject({ state: "failed", launchPath: null });
      expect(gateChecks()).toBe(3);
      expect(await installedApps()).toEqual([]);
      await noGrant();
      vi.restoreAllMocks();
    });
  });
});

// Codex r9 P1-2. Outcome: the platform can tell an admin's stale list from a current one.
// Fault: the computer's action had no revision, so nothing reached the platform to check.
describe("org approval toggle through the computer", () => {
  const instant: Decision = { decision: "instant", risk: "low", reasons: [] };
  it("passes on the revision the admin saw, and the platform's conflict comes back as conflict", async () => {
    const sent: unknown[] = [];
    const { app } = build({ gate: instant, onAction: action => { sent.push(action); return sent.length === 1 ? Response.json({ error: "conflict" }, { status: 409 }) : Response.json({ ok: true, revision: 5 }); } });
    const toggle = { type: "set_approval", listingId: "abc123:garden", enabled: true, baseRevision: 2 };
    const stale = await post(app, "/api/store/orgs/org_acme/actions", toggle);
    expect({ status: stale.status, body: await stale.json() }).toEqual({ status: 409, body: { error: "conflict" } });
    const current = await post(app, "/api/store/orgs/org_acme/actions", { ...toggle, baseRevision: 4 });
    expect(current.status).toBe(200);
    expect(sent).toEqual([toggle, { ...toggle, baseRevision: 4 }]);
  });
});

// Codex r9 P2-2. Outcome: a member's request is for the release whose access the dialog showed them.
// Fault: the plan did not say which release the org's gate had judged, so the request named none
// and the platform filed it under whatever release was live by then.
describe("an install plan an org must approve names the release the gate judged", () => {
  it("carries that release, for the request to name", async () => {
    const { app, gateQueries } = build({ gate: { decision: "approval_required", risk: "broad", reasons: ["gmail"] } });
    const plan = StoreInstallPlanSchema.parse(await (await post(app, "/api/store/installs/plan", { listingId: LISTING_ID })).json());
    // The release the gate judged is the one the gateway asked about (a starter names its bundled release).
    expect(gateQueries[0]!.versionId).toBeTruthy();
    expect(plan.org).toEqual({ id: "org_acme", name: "Acme Studio", decision: "approval_required", reasons: ["gmail"], versionId: gateQueries[0]!.versionId });
  });

  it("a plan that may install at once names none: there is nothing to ask for", async () => {
    const { app } = build({ gate: { decision: "instant", risk: "low", reasons: [] } });
    const plan = StoreInstallPlanSchema.parse(await (await post(app, "/api/store/installs/plan", { listingId: LISTING_ID })).json());
    expect(plan.org).toEqual({ id: "org_acme", name: "Acme Studio", decision: "instant", reasons: [] });
  });
});

describe("createStoreInstallApproval", () => {
  const instant: Gate = { decision: "instant", risk: "low", reasons: [], versionId: LIVE, scopes: [] };
  const member = async () => [{ id: "org_acme", name: "Acme Studio", role: "member" as const }];

  // Codex r5 P0-2 (round 6). Fault: an approval read per listing, so the answer for whatever
  // release is live cleared a different release this computer had already downloaded.
  it("names the release it holds, and only an answer about that release clears it", async () => {
    const asked: (string | undefined)[] = [];
    const approval = createStoreInstallApproval({ orgs: member, orgGate: async (_org, _listing, versionId) => { asked.push(versionId); return { ...instant, versionId: versionId ?? LIVE }; } });
    await approval.require("abc123:garden");
    await approval.require("abc123:garden", "release-2");
    expect(asked).toEqual([undefined, "release-2"]);
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    // The platform judged the live release, not the one about to be published: not an approval.
    const other = createStoreInstallApproval({ orgs: member, orgGate: async () => instant });
    expect(await other.decide("abc123:garden", "release-2")).toBe("unavailable");
    await expect(other.require("abc123:garden", "release-2")).rejects.toMatchObject({ code: "unavailable" });
    vi.restoreAllMocks();
  });

  it("an answer that does not say which release it judged is no answer", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    // A platform from before approvals were bound to a release.
    const platform = createStorePlatformClient({
      url: "http://platform.test", machine: { token: "t", handle: "maya" },
      fetchImpl: async url => new URL(String(url)).pathname.endsWith("/store/orgs")
        ? Response.json({ items: [{ id: "org_acme", name: "Acme Studio", role: "member" }] })
        : Response.json({ decision: "instant", risk: "low", reasons: [] }),
    });
    expect(await createStoreInstallApproval(platform).decide("abc123:garden")).toBe("unavailable");
    vi.restoreAllMocks();
  });

  it("has no gate without a platform or outside an org, and reports the org's decision inside one", async () => {
    expect(await createStoreInstallApproval(null).decide("matrix:folio")).toBeNull();
    expect(await createStoreInstallApproval({ orgs: async () => [], orgGate: async () => instant }).decide("matrix:folio")).toBeNull();
    const governed = createStoreInstallApproval({ orgs: async () => [{ id: "org_acme", name: "Acme Studio", role: "member" }], orgGate: async () => ({ decision: "approval_required", risk: "broad", reasons: ["gmail"], versionId: LIVE, scopes: ["gmail.send_email"] }) });
    expect(await governed.decide("matrix:folio")).toEqual({ id: "org_acme", name: "Acme Studio", decision: "approval_required", reasons: ["gmail"], versionId: LIVE });
    await expect(governed.require("matrix:folio")).rejects.toMatchObject({ code: "approval_required" });
  });

  // Codex r7 new P1-2. Outcome: a member who is refused can ask their org for that exact release.
  // Fault: the refusal reached the client as a bare code, or leaked more than org, listing and release.
  it("a refusal names the org, the listing and the release judged, and the route sends only a valid block", async () => {
    const governed = createStoreInstallApproval({ orgs: member, orgGate: async (_org, _listing, versionId) => ({ decision: "approval_required", risk: "broad", reasons: ["gmail"], versionId: versionId ?? LIVE, scopes: ["gmail.send_email"] }) });
    const block = (versionId: string) => ({ org: { id: "org_acme", name: "Acme Studio" }, listingId: "abc123:garden", versionId });
    await expect(governed.require("abc123:garden")).rejects.toMatchObject({ code: "approval_required", detail: { block: block(LIVE) } });
    await expect(governed.require("abc123:garden", "release-2", "org_approval_required")).rejects.toMatchObject({ code: "org_approval_required", detail: { block: block("release-2") } });

    const app = new Hono();
    const refusals: Record<string, StoreError> = {
      valid: new StoreError("org_approval_required", undefined, { block: block("release-2") }),
      // Anything beyond the contract's three fields, or an id that is not one, is not sent at all.
      extra: new StoreError("org_approval_required", undefined, { block: { ...block("release-2"), scopes: ["gmail.send_email"] } as never }),
      malformed: new StoreError("approval_required", undefined, { block: { ...block("release-2"), listingId: "../etc" } }),
      // A block belongs to the two approval refusals only.
      other: new StoreError("conflict", undefined, { block: block("release-2") }),
    };
    app.get("/:kind", c => mapStoreError(c, refusals[c.req.param("kind")]));
    const answer = async (kind: string) => { const res = await app.request(`/${kind}`); return { status: res.status, body: await res.json() }; };
    expect(await answer("valid")).toEqual({ status: 423, body: { error: "org_approval_required", block: block("release-2") } });
    expect(await answer("extra")).toEqual({ status: 423, body: { error: "org_approval_required" } });
    expect(await answer("malformed")).toEqual({ status: 423, body: { error: "approval_required" } });
    expect(await answer("other")).toEqual({ status: 409, body: { error: "conflict" } });
  });

  it("never reads a failed membership or gate lookup as no gate", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const noMembership = createStoreInstallApproval({ orgs: async () => { throw new StoreError("unavailable"); }, orgGate: async () => instant });
    expect(await noMembership.decide("matrix:folio")).toBe("unavailable");
    await expect(noMembership.require("matrix:folio")).rejects.toMatchObject({ code: "unavailable" });
    const noGate = createStoreInstallApproval({ orgs: async () => [{ id: "org_acme", name: "Acme Studio", role: "member" }], orgGate: async () => { throw new StoreError("forbidden"); } });
    expect(await noGate.decide("matrix:folio")).toBe("unavailable");
    // A platform that can list orgs but not answer the gate is misconfigured, not ungoverned.
    expect(await createStoreInstallApproval({ orgs: async () => [] }).decide("matrix:folio")).toBe("unavailable");
    vi.restoreAllMocks();
  });
});
