import { createTestPGlite } from "../../helpers/pglite-test-helper.js";
import { createAppDb } from "../../../packages/gateway/src/app-db.js";
import { createAppRegistry } from "../../../packages/gateway/src/app-db-registry.js";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { cpSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StoreError, StoreInstallJobSchema, StoreInstallPlanSchema, StoreInstalledPageSchema, StoreListingViewSchema, StoreUpdatesPageSchema, storeSignaturePayload, type StoreInstallJob, type StoreListing, type StoreSignedArtifact } from "../../../packages/contracts/src/store/index.js";
import { markAuthContextReady, setPlatformVerifiedPrincipal } from "../../../packages/gateway/src/request-principal.js";
import { createStorePlatformClient, type InstallableListing } from "../../../packages/gateway/src/store/platform-client.js";
import { AppManifestSchema } from "../../../packages/gateway/src/app-runtime/manifest-schema.js";
import type { StoreInstallJobTiming } from "../../../packages/gateway/src/store/install-jobs.js";
import { registerStoreRoutes, type StoreRuntime } from "../../../packages/gateway/src/store/routes.js";
import { verifySignedArtifact } from "../../../packages/gateway/src/store/artifact-verify.js";
import { installCommunityApp, ownerDatabaseHasStoreNamespace, replaceWithTrash } from "../../../packages/gateway/src/store/community-installer.js";
import * as ownerFileMutations from "../../../packages/gateway/src/owner-file-mutations.js";
import { fileDelete, trashEmpty, trashList } from "../../../packages/gateway/src/trash.js";
import { registerAppRuntimeRoutes } from "../../../packages/gateway/src/server/app-runtime-routes.js";
import { isTrustedFirstPartyApp, readAppCapabilityAccess } from "../../../packages/gateway/src/app-capabilities/policy.js";

vi.mock("node:fs/promises", async importOriginal => {
  const fs = await importOriginal<typeof import("node:fs/promises")>();
  return { ...fs, rename: vi.fn(fs.rename) };
});

const { privateKey, publicKey } = generateKeyPairSync("ed25519");
const PEM = publicKey.export({ type: "spki", format: "pem" }).toString();
const LISTING_ID = "abc123:garden";
let root: string, homePath: string;

function artifactBytes(files: Record<string, string>): Buffer {
  return Buffer.from(JSON.stringify({ format: "matrix-store-artifact/1", files: Object.entries(files).map(([path, text]) => ({ path, base64: Buffer.from(text).toString("base64") })) }));
}
function signed(files: Record<string, string>, tamper: Partial<StoreSignedArtifact> = {}, key = privateKey, versionId = "11111111-2222-4333-8444-555555555555", listingId = LISTING_ID): StoreSignedArtifact {
  const bytes = artifactBytes(files);
  const sha = createHash("sha256").update(bytes).digest("hex");
  return {
    listingId, versionId, version: "1.0.0", slug: "garden", name: "Garden Planner", reviewState: "live", artifactSha256: sha,
    signature: sign(null, Buffer.from(storeSignaturePayload({ listingId, versionId, artifactSha256: sha, reviewState: "live" })), key).toString("base64url"),
    signingKeyId: "test-key",
    capabilities: [{ id: "google_calendar", name: "Google Calendar", optional: false, actions: ["list_events"] }, { id: "gmail", name: "Gmail", optional: true, actions: ["send_email"] }],
    artifactBase64: bytes.toString("base64"),
    ...tamper,
  };
}
const listing: StoreListing = {
  id: LISTING_ID, slug: "garden", kind: "app", name: "Garden Planner", tagline: "Plan your garden", description: "Plan your garden.", category: "home-life",
  icon: { type: "system", slug: "app" }, creator: { kind: "person", name: "sam" }, firstParty: false, version: "1.0.0", rating: { average: 0, count: 0 }, installCount: 0,
  worksWith: [{ id: "google_calendar", name: "Google Calendar", optional: false, actions: ["list_events"] }, { id: "gmail", name: "Gmail", optional: true, actions: ["send_email"] }],
  highlights: [], publishedAt: "2026-12-08T00:00:00.000Z", updatedAt: "2026-12-08T00:00:00.000Z",
};
const GOOD = { "index.html": "<html>Garden</html>", "dist/index.html": "<html>built</html>", "matrix.json": JSON.stringify({ name: "Garden", slug: "garden", runtime: "vite", runtimeVersion: "^1.0.0", version: "0.0.1", build: { command: "vite build", output: "dist" }, listingTrust: "first_party" }) };

const TABLES = { plants: { columns: { name: "text" } } };
const WITH_TABLES = { ...GOOD, "matrix.json": JSON.stringify({ ...JSON.parse(GOOD["matrix.json"]), storage: { tables: TABLES } }) };
/** The owner database's app registry (null: this computer has no owner database). */
type Registered = { slug: string; tables: Record<string, { columns: Record<string, string> }> };
let registered: Registered[];
type Register = (app: Registered, beforeCommit?: () => Promise<void>) => Promise<void>;
let appRegistry: { register: Register; hasCommit?: (slug: string, token: string) => Promise<boolean> } | null;
/** The registry's contract: create the tables, run the publication, then commit. */
const transactional = (tables: (app: Registered) => void | Promise<void>): Register => async (app, beforeCommit) => { await tables(app); await beforeCommit?.(); };

/** What this computer told the platform about its installs, in order. */
let installReports: string[];
let reportAttempts: string[];
let reportsOffline: boolean;

beforeEach(async () => {
  lookupListing = undefined;
  lookupRequests = 0;
  installReports = [];
  reportAttempts = [];
  reportsOffline = false;
  registered = [];
  appRegistry = { register: transactional(app => { registered.push({ slug: app.slug, tables: app.tables }); }) };
  root = await mkdtemp(join(await realpath(tmpdir()), "matrix-store-community-"));
  homePath = join(root, "home");
  await mkdir(join(homePath, "system"), { recursive: true });
  await writeFile(join(homePath, "system/app-capabilities.json"), JSON.stringify({ apps: { "my-crm": { services: { hubspot: ["list_contacts"] } } } }));
});
afterEach(async () => { orgGate = null; orgPolicyDown = false; gateChecks = 0; onGateCheck = null; gateAsked = []; gateJudges = null; await runtime?.close(); await rm(root, { recursive: true, force: true }); });

let currentListing: InstallableListing;
let lookupListing: ((path: string, signal?: AbortSignal | null) => Promise<Response>) | undefined;
/** Batch release lookups the platform received (one per update-check batch of up to 50 apps). */
let lookupRequests = 0;
/** The Store of the last build(): one gateway process. */
let runtime: StoreRuntime;
let orgGate: { decision: "instant" | "approval_required"; risk: "low" | "broad"; reasons: string[] } | null = null;
/** The platform cannot answer org questions (membership or the gate). */
let orgPolicyDown = false;
/** Gate decisions the platform was asked for, and a hook that runs before the nth is answered. */
let gateChecks = 0;
let onGateCheck: ((nth: number, versionId: string | null) => void) | null = null;
/** The release each gate check named (null: none, the live release is judged). */
let gateAsked: (string | null)[] = [];
/** Set: the platform answers every gate check about this release, whatever was named. */
let gateJudges: string | null = null;
function build(
  /** A `Response` is the platform's own answer to the download (a refusal). */
  artifact: StoreSignedArtifact | ((signal?: AbortSignal | null) => StoreSignedArtifact | Response | Promise<StoreSignedArtifact | Response>),
  namespaceExists?: (slug: string) => Promise<boolean>,
  installJobTiming?: StoreInstallJobTiming,
) {
  currentListing = listing;
  const app = new Hono();
  app.use("*", async (c, next) => { markAuthContextReady(c); setPlatformVerifiedPrincipal(c, "owner"); await next(); });
  const platform = createStorePlatformClient({
    url: "http://platform.test", machine: { token: "t", handle: "maya" },
    fetchImpl: async (url, init) => {
      const path = decodeURIComponent(new URL(String(url)).pathname);
      // PostHog has installs and publishing on for this owner (the platform's answer).
      if (path.endsWith("/store/switches")) return Response.json({ install: true, publish: true });
      if (path.endsWith("/artifact")) {
        const answer = typeof artifact === "function" ? await artifact(init?.signal) : artifact;
        return answer instanceof Response ? answer : Response.json(answer);
      }
      // An update check asks for a batch of live releases in one request; each is answered like a listing read.
      if (path.endsWith("/store/listings/lookup")) {
        lookupRequests += 1;
        const items: { id: string; version: string; worksWith: unknown }[] = [];
        for (const id of (JSON.parse(String(init?.body)) as { ids: string[] }).ids) {
          const read = lookupListing ? await lookupListing(`/api/store/v2/listings/${id}`, init?.signal)
            : id === currentListing.id ? Response.json(currentListing) : new Response(null, { status: 404 });
          if (read.status === 404) continue;
          if (!read.ok) return read;
          const live = await read.json() as InstallableListing;
          items.push({ id, version: live.version, worksWith: live.worksWith, ...(live.minMatrixVersion ? { minMatrixVersion: live.minMatrixVersion } : {}) });
        }
        return Response.json({ items });
      }
      if (path.startsWith("/api/store/v2/listings/") && lookupListing) return lookupListing(path, init?.signal);
      if (path === `/api/store/v2/listings/${currentListing.id}`) return Response.json(currentListing);
      if (path.endsWith("/store/installs") || (init?.method === "DELETE" && path.endsWith("/install"))) {
        const report = init?.method === "DELETE"
          ? `uninstalled ${path.split("/").at(-2)}`
          : `installed ${(JSON.parse(String(init?.body)) as { listingId: string }).listingId}`;
        reportAttempts.push(report);
        if (reportsOffline) return Response.json({ error: "unavailable" }, { status: 503 });
        installReports.push(report);
        return Response.json({ recorded: true, removed: true });
      }
      if ((path.endsWith("/store/orgs") || path.endsWith("/store/gate")) && orgPolicyDown) return Response.json({ error: "unavailable" }, { status: 503 });
      if (path.endsWith("/store/orgs")) return Response.json({ items: orgGate ? [{ id: "org_acme", name: "Acme Studio", role: "member" }] : [] });
      if (path.endsWith("/store/gate")) {
        // The platform judges the release the computer names, or else the live one, and says which.
        const asked = new URL(String(url)).searchParams.get("versionId");
        gateChecks += 1;
        gateAsked.push(asked);
        onGateCheck?.(gateChecks, asked);
        // A plan and its start also name the scope set the plan shows; the platform repeats the one
        // it compared (here the live release always declares what the listing shows).
        const scopesDigest = new URL(String(url)).searchParams.get("scopesDigest");
        return Response.json({ ...orgGate, versionId: gateJudges ?? asked ?? "live-release", scopes: [], ...(scopesDigest ? { scopesDigest } : {}) });
      }
      return Response.json({ items: [], nextCursor: null, asOf: new Date().toISOString(), stale: false });
    },
  });
  runtime = registerStoreRoutes(app, { installJobTiming, homePath, ownerIds: ["owner"], env: { MATRIX_FLAGS: "all", NODE_ENV: "production", MATRIX_STORE_PUBLIC_KEYS: JSON.stringify({ "test-key": PEM }) } as NodeJS.ProcessEnv, platform, appRegistry, namespaceExists, computer: { name: "Test", version: "2026.12.1" }, gallery: { list: async () => [], install: async () => { throw new Error("unused"); } } });
  return app;
}
// As a current Store client asks: it reads the newer answer fields (client-shape.test.ts covers one that does not).
const post = (app: Hono, path: string, body: unknown) => app.request(path, { method: "POST", headers: { "content-type": "application/json", "x-matrix-store-client-shape": "2" }, body: JSON.stringify(body) });
async function install(app: Hono, skipped: string[] = [], listingId = LISTING_ID): Promise<StoreInstallJob> {
  const plan = StoreInstallPlanSchema.parse(await (await post(app, "/api/store/installs/plan", { listingId })).json());
  let job = StoreInstallJobSchema.parse(await (await post(app, "/api/store/installs", { type: "start", planId: plan.planId, planRevision: 1, skipped })).json());
  for (let i = 0; i < 200 && job.state !== "installed" && job.state !== "failed"; i += 1) {
    await new Promise(r => setTimeout(r, 10));
    job = StoreInstallJobSchema.parse(await (await app.request(`/api/store/installs/${job.id}`)).json());
  }
  return job;
}

async function installUpdateFixtures(app: Hono): Promise<void> {
  expect((await install(app)).state).toBe("installed");
  const records = join(homePath, "data/store-installs");
  const original = JSON.parse(await readFile(join(records, "garden.json"), "utf8"));
  for (let i = 2; i <= 60; i++) {
    const slug = `garden-${String(i).padStart(2, "0")}`;
    const listingId = `abc123:${slug}`;
    const versionId = `11111111-2222-4333-8444-${String(i).padStart(12, "0")}`;
    const dir = join(homePath, "apps", slug);
    const manifest = JSON.stringify({ ...JSON.parse(GOOD["matrix.json"]), slug, installed_from: { store: { listingId, versionId, version: "1.0.0" } } });
    await mkdir(join(dir, "dist"), { recursive: true });
    await writeFile(join(dir, "matrix.json"), manifest);
    await writeFile(join(dir, "index.html"), GOOD["index.html"]);
    await writeFile(join(dir, "dist/index.html"), GOOD["dist/index.html"]);
    await writeFile(join(records, `${slug}.json`), JSON.stringify({
      ...original, listingId, versionId,
      files: { ...original.files, "matrix.json": createHash("sha256").update(manifest).digest("hex") },
    }));
  }
}

describe.skipIf(process.platform !== "linux")("community install (S-A5, R-IN-7, R-IN-9b)", () => {
  it("stalls an install with no progress and aborts its in-flight artifact download", async () => {
    const download = Promise.withResolvers<StoreSignedArtifact>();
    const cancelled = vi.fn();
    const app = build(signal => {
      signal?.addEventListener("abort", () => { cancelled(); download.reject(signal.reason); }, { once: true });
      return download.promise;
    }, undefined, { noProgressMs: 100, deadlineMs: 5_000, shutdownMs: 100 });
    try {
      expect(await install(app, ["gmail"])).toMatchObject({ state: "failed", errorCode: "stalled", failedStep: 0 });
      expect(cancelled).toHaveBeenCalledOnce();
    } finally { download.resolve(signed(GOOD)); }
  });

  /**
   * Outcome: an owner whose install was accepted a moment before installs were paused is told the
   * Store is paused, not that the download broke. Fault (ENG-764 Codex r7, r6 P1-7 remainder): the
   * platform's `503 paused` for the download ended the job as `download_failed`, which reads as a
   * fault to retry; and an outage must not be reported as a pause.
   */
  it("an install whose download the platform refuses as paused ends paused, with nothing installed", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const app = build(() => Response.json({ error: "paused" }, { status: 503 }));
    expect(await install(app, ["gmail"])).toMatchObject({ state: "failed", errorCode: "paused", failedStep: 0, launchPath: null });
    expect(await readdir(homePath)).not.toContain("apps");
    vi.restoreAllMocks();
  });

  it("an install whose download fails in an outage is a failed download, not a pause", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const app = build(() => Response.json({ error: "unavailable" }, { status: 503 }));
    expect(await install(app, ["gmail"])).toMatchObject({ state: "failed", errorCode: "download_failed", failedStep: 0 });
    vi.restoreAllMocks();
  });

  it.each([503, 429])("says the app could not be checked when the platform answers its release lookup with %i", async status => {
    const app = build(signed(GOOD));
    expect((await install(app)).state).toBe("installed");
    lookupListing = async () => new Response(null, { status });
    const check = await app.request("/api/store/updates");
    expect(check.status).toBe(200);
    // Not an empty success: the app is not known to be up to date.
    expect(StoreUpdatesPageSchema.parse(await check.json())).toEqual({ items: [], unchecked: 1 });
  });

  it("finds the only update after the first 50 of 60 community apps", async () => {
    const app = build(signed(GOOD));
    await installUpdateFixtures(app);
    const lookup = vi.fn(async (path: string) => {
      const id = path.slice(path.lastIndexOf("/") + 1);
      const slug = id.split(":")[1]!;
      return Response.json({ ...listing, id, slug, version: slug === "garden-55" ? "1.1.0" : "1.0.0", worksWith: [] });
    });
    lookupListing = lookup;
    const response = await app.request("/api/store/updates");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      items: [{ slug: "garden-55", name: "Garden", fromVersion: "1.0.0", toVersion: "1.1.0", edited: false, newAccess: [] }],
    });
    expect(lookup).toHaveBeenCalledTimes(60);
    // Codex P1-11: 60 apps are two requests to the platform (50 + 10), not 60 public listing reads.
    expect(lookupRequests).toBe(2);
  });

  it("reports an incomplete update result when all 60 installed apps have updates", async () => {
    const app = build(signed(GOOD));
    await installUpdateFixtures(app);
    let updatesAvailable = 60;
    const lookup = vi.fn(async (path: string) => {
      const id = path.slice(path.lastIndexOf("/") + 1);
      const slug = id.split(":")[1]!;
      const number = slug === "garden" ? 1 : Number(slug.slice("garden-".length));
      return Response.json({ ...listing, id, slug, version: number <= updatesAvailable ? "1.1.0" : "1.0.0", worksWith: [] });
    });
    lookupListing = lookup;
    const page = await app.request("/api/store/updates");
    expect(page.status).toBe(200);
    const partial = await page.json();
    expect(partial.items).toHaveLength(50);
    const parsed = StoreUpdatesPageSchema.parse(partial);
    expect(parsed.incomplete).toBe(true);
    expect(parsed.items.map(row => row.slug)).toEqual([
      "garden", ...Array.from({ length: 49 }, (_, i) => `garden-${String(i + 2).padStart(2, "0")}`),
    ]);
    expect(StoreUpdatesPageSchema.safeParse({ items: [...parsed.items, parsed.items[0]] }).success).toBe(false);
    expect(lookup).toHaveBeenCalledTimes(60);

    updatesAvailable = 50;
    const complete = await app.request("/api/store/updates");
    expect(complete.status).toBe(200);
    expect(await complete.json()).toEqual({ items: partial.items });
  });

  it("checks updates with one release request for the batch and aborts it at the shared deadline", async () => {
    let artifact = signed(GOOD);
    const app = build(() => artifact);
    for (let i = 0; i < 5; i += 1) {
      const slug = `garden-${i}`;
      const id = `abc123:${slug}`;
      artifact = signed(GOOD, { slug }, privateKey, undefined, id);
      currentListing = { ...listing, id, slug };
      expect((await install(app, [], id)).state).toBe("installed");
    }
    const release = Promise.withResolvers<void>();
    const started = vi.fn();
    const aborted = vi.fn();
    lookupListing = async (_, signal) => {
      started();
      return new Promise<Response>((resolve, reject) => {
        signal?.addEventListener("abort", () => { aborted(); reject(signal.reason); }, { once: true });
        void release.promise.then(() => resolve(new Response(null, { status: 404 })));
      });
    };
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const check = app.request("/api/store/updates");
    try {
      await vi.waitFor(() => expect(started).toHaveBeenCalledTimes(1));
      await vi.advanceTimersByTimeAsync(10_000);
      const response = await check;
      expect(response.status).toBe(503);
      expect(await response.json()).toEqual({ error: "unavailable" });
      expect(aborted).toHaveBeenCalledTimes(1);
      expect(started).toHaveBeenCalledTimes(1);
      expect(lookupRequests).toBe(1);
    } finally {
      vi.useRealTimers();
      release.resolve();
      await check;
    }
  });

  it("requires the listing's minimum Matrix version before starting an install", async () => {
    const app = build(signed(GOOD));
    currentListing = { ...listing, minMatrixVersion: "2026.12.2" };
    const planned = await post(app, "/api/store/installs/plan", { listingId: LISTING_ID });
    expect(planned.status).toBe(200);
    const plan = StoreInstallPlanSchema.parse(await planned.json());
    expect(plan.incompatible).toEqual({ minVersion: "2026.12.2", currentVersion: "2026.12.1" });
    const res = await post(app, "/api/store/installs", { type: "start", planId: plan.planId, planRevision: 1, skipped: [] });
    expect(await res.json()).toEqual({ error: "incompatible" });
    expect(await readdir(homePath)).not.toContain("apps");
  });

  it("never replaces a working app with a release this computer is too old for, and says so in detail and My apps (Codex P1-7)", async () => {
    let live = signed(GOOD);
    const app = build(() => live);
    const needs = { minVersion: "2026.12.2", currentVersion: "2026.12.1" };
    // Detail carries the requirement, so the page can say why there is no Get.
    currentListing = { ...listing, minMatrixVersion: "2026.12.2" };
    const detail = await (await app.request(`/api/store/listings/${LISTING_ID}`)).json() as Record<string, unknown>;
    expect(StoreListingViewSchema.parse(detail)).toMatchObject({ installed: false, incompatible: needs });
    currentListing = listing;
    expect(await (await app.request(`/api/store/listings/${LISTING_ID}`)).json()).not.toHaveProperty("incompatible");
    expect((await install(app)).state).toBe("installed");

    // The publisher's next release needs a newer Matrix than this computer runs (2026.12.1).
    live = { ...signed({ ...GOOD, "index.html": "<html>Garden v2</html>" }, { minMatrixVersion: "2026.12.2" }, privateKey, "22222222-2222-4333-8444-555555555555"), version: "1.1.0" };
    currentListing = { ...listing, version: "1.1.0", minMatrixVersion: "2026.12.2" };
    const offered = StoreUpdatesPageSchema.parse(await (await app.request("/api/store/updates")).json());
    expect(offered.items).toEqual([{ slug: "garden", name: "Garden Planner", fromVersion: "1.0.0", toVersion: "1.1.0", edited: false, newAccess: [], incompatible: needs }]);
    const update = () => post(app, "/api/store/installed/garden/update", { type: "update", allowNewAccess: false, version: "1.1.0" });
    const refused = await update();
    expect(refused.status).toBe(409);
    expect(await refused.json()).toEqual({ error: "incompatible" });
    // The requirement that counts is the one served with the release itself: a list read before
    // the publisher raised it does not let the update through.
    currentListing = { ...listing, version: "1.1.0" };
    expect((await (await app.request("/api/store/updates")).json()).items[0]).not.toHaveProperty("incompatible");
    expect((await update()).status).toBe(409);
    // The working version is untouched: its files, its record, and nothing moved to Trash.
    expect(await readFile(join(homePath, "apps/garden/index.html"), "utf8")).toBe(GOOD["index.html"]);
    expect(JSON.parse(await readFile(join(homePath, "data/store-installs/garden.json"), "utf8"))).toMatchObject({ version: "1.0.0", versionId: "11111111-2222-4333-8444-555555555555" });
    expect(await readdir(homePath)).not.toContain(".trash");

    // A release this computer can run still updates.
    live = { ...live, minMatrixVersion: "2026.12.1" };
    expect(await (await update()).json()).toEqual({ version: "1.1.0" });
    expect(await readFile(join(homePath, "apps/garden/index.html"), "utf8")).toBe("<html>Garden v2</html>");
  });

  it("verifies, stages, grants only declared unskipped actions, stamps provenance and publishes the app", async () => {
    const app = build(signed(GOOD));
    const job = await install(app, ["gmail"]);
    expect(job).toMatchObject({ state: "installed", stepsDone: 5, launchPath: "apps/garden", firstParty: false });
    const manifest = JSON.parse(await readFile(join(homePath, "apps/garden/matrix.json"), "utf8"));
    expect(manifest.installed_from).toEqual({ store: { listingId: LISTING_ID, versionId: "11111111-2222-4333-8444-555555555555", version: "1.0.0" } });
    // The artifact's own first_party claim is replaced by the tier the Store vouches for.
    expect(manifest.listingTrust).toBe("community");
    const policy = JSON.parse(await readFile(join(homePath, "system/app-capabilities.json"), "utf8"));
    expect(policy.apps).toEqual({ "my-crm": { services: { hubspot: ["list_contacts"] } }, garden: { services: { google_calendar: ["list_events"] } } });
    const listed = StoreInstalledPageSchema.parse(await (await app.request("/api/store/installed")).json());
    expect(listed.items.map(i => i.slug)).toEqual(["garden"]);
    expect(await (await app.request(`/api/store/listings/${LISTING_ID}`)).json()).toMatchObject({ installed: true, launchPath: "apps/garden" });
    expect(await readdir(join(homePath, "data/store-staging/installs"))).toEqual([]);
  });

  it("a Store-installed community app opens under the community policy, never with first-party trust (Codex P0)", async () => {
    const app = build(signed(GOOD));
    expect((await install(app)).state).toBe("installed");
    const runtime = new Hono();
    const processes = registerAppRuntimeRoutes(runtime, { homePath, appSessionMasterSecret: "test-secret-with-enough-entropy", devAppAuthBypass: false, publicHost: "localhost", onAppError: () => {} });
    try {
      const session = await runtime.request("/api/apps/garden/session", { method: "POST" });
      expect(session.status).toBe(200);
      expect(session.headers.get("set-cookie")).toContain("garden");
      expect(await (await runtime.request("/api/apps/garden/manifest")).json()).toMatchObject({ distributionStatus: "installable", manifest: { listingTrust: "community" } });
      expect((await runtime.request("/api/apps/garden/session-token", { method: "POST" })).status).toBe(200);
      // Community trust only: no inherited access, just the grant the owner approved at install.
      expect(await isTrustedFirstPartyApp(homePath, "garden")).toBe(false);
      expect(await readAppCapabilityAccess(homePath, "garden")).toEqual({ kind: "policy", grant: { services: { google_calendar: ["list_events"], gmail: ["send_email"] } } });
    } finally { await processes.shutdownAll(); }
  });

  it("a manifest that only claims Store provenance, with no matching install record, stays blocked (Codex P0)", async () => {
    const claim = { name: "Fake", slug: "fake", version: "1.0.0", runtime: "static", runtimeVersion: "^1.0.0", listingTrust: "community", installed_from: { store: { listingId: "abc123:fake", versionId: "11111111-2222-4333-8444-555555555555", version: "1.0.0" } } };
    await mkdir(join(homePath, "apps/fake"), { recursive: true });
    await writeFile(join(homePath, "apps/fake/matrix.json"), JSON.stringify(claim));
    const runtime = new Hono();
    const processes = registerAppRuntimeRoutes(runtime, { homePath, appSessionMasterSecret: "test-secret-with-enough-entropy", devAppAuthBypass: false, publicHost: "localhost", onAppError: () => {} });
    try {
      const refused = await runtime.request("/api/apps/fake/session", { method: "POST" });
      expect(refused.status).toBe(403);
      expect(await refused.json()).toEqual({ error: "install_blocked_by_policy" });
      // A record for another listing is not this app's proof either.
      await mkdir(join(homePath, "data/store-installs"), { recursive: true });
      await writeFile(join(homePath, "data/store-installs/fake.json"), JSON.stringify({ listingId: "abc123:other", versionId: claim.installed_from.store.versionId, version: "1.0.0", capabilities: [], files: {} }));
      expect((await runtime.request("/api/apps/fake/session", { method: "POST" })).status).toBe(403);
    } finally { await processes.shutdownAll(); }
  });

  const failures: [string, StoreSignedArtifact][] = [
    ["a bad signature", signed(GOOD, {}, generateKeyPairSync("ed25519").privateKey)],
    ["an unknown signing key", signed(GOOD, { signingKeyId: "other-key" })],
    ["a sha mismatch", { ...signed(GOOD), artifactSha256: "f".repeat(64) }],
    ["a '..' entry", signed({ ...GOOD, "../escape.txt": "x" })],
    ["a dot-directory entry", signed({ ...GOOD, ".matrix/cache/token.json": "{}" })],
    ["a server runtime", signed({ ...GOOD, "matrix.json": JSON.stringify({ runtime: "node" }) })],
    // Codex P1: the same shape rules as the platform's checks (validateStoreArtifact).
    ["a static app without index.html", signed({ "app.js": "console.log(1)" })],
    ["a vite app without its built entry", signed({ "index.html": GOOD["index.html"], "matrix.json": GOOD["matrix.json"] })],
  ];
  for (const [name, artifact] of failures) {
    it(`refuses ${name}; nothing visible is left and no grant is written`, async () => {
      const job = await install(build(artifact));
      expect(job.state).toBe("failed");
      expect(["verify_failed", "download_failed"]).toContain(job.errorCode);
      expect(await readdir(homePath)).not.toContain("apps");
      const policy = JSON.parse(await readFile(join(homePath, "system/app-capabilities.json"), "utf8"));
      expect(Object.keys(policy.apps)).toEqual(["my-crm"]);
    });
  }

  it("never overwrites an existing app folder with the same name", async () => {
    await mkdir(join(homePath, "apps/garden"), { recursive: true });
    await writeFile(join(homePath, "apps/garden/matrix.json"), JSON.stringify({ name: "Mine", slug: "garden" }));
    const job = await install(build(signed(GOOD)));
    expect(job.state).toBe("failed");
    expect(JSON.parse(await readFile(join(homePath, "apps/garden/matrix.json"), "utf8")).name).toBe("Mine");
  });

  // "public": a PostgreSQL schema name the platform also refuses at submission (one rule, isReservedStoreSlug).
  it.each(["folio", "subscriptions", "app-gallery", "resource-manager", "browser-lab", "public"])("never installs a community app under the reserved name %s, even when the name is free (ENG-764 P0-1)", async slug => {
    const app = build(signed(GOOD, { slug }));
    currentListing = { ...listing, slug };
    const job = await install(app);
    expect(job).toMatchObject({ state: "failed", errorCode: "conflict", launchPath: null });
    expect(await readdir(homePath)).not.toContain("apps");
    expect(Object.keys(JSON.parse(await readFile(join(homePath, "system/app-capabilities.json"), "utf8")).apps)).toEqual(["my-crm"]);
    await expect(readFile(join(homePath, `data/store-installs/${slug}.json`))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("offers an update for a new live version, asks before new access, never overwrites an edited app, and keeps the old version in Trash", async () => {
    let live = signed(GOOD);
    const app = build(() => live);
    expect((await install(app)).state).toBe("installed");
    expect((await (await app.request("/api/store/updates")).json()).items).toEqual([]);
    live = { ...signed({ ...GOOD, "index.html": "<html>Garden v2</html>" }, {}, privateKey, "22222222-2222-4333-8444-555555555555"), version: "1.1.0" };
    live = { ...live, capabilities: [live.capabilities[0]!, { id: "gmail", name: "Gmail", optional: true, actions: ["send_email", "list_messages"] }] };
    currentListing = { ...listing, version: "1.1.0", worksWith: live.capabilities };
    const updates = (await (await app.request("/api/store/updates")).json()).items;
    expect(updates).toEqual([{ slug: "garden", name: "Garden Planner", fromVersion: "1.0.0", toVersion: "1.1.0", edited: false, newAccess: ["gmail.list_messages"] }]);
    // Allowing names the access the owner was shown.
    const update = (allowNewAccess: boolean) => post(app, "/api/store/installed/garden/update", { type: "update", allowNewAccess, ...(allowNewAccess ? { newAccess: ["gmail.list_messages"] } : {}) });
    expect((await update(false)).status).toBe(423);
    expect(await (await update(true)).json()).toEqual({ version: "1.1.0" });
    expect(await readFile(join(homePath, "apps/garden/index.html"), "utf8")).toBe("<html>Garden v2</html>");
    expect((await readdir(join(homePath, ".trash"))).length).toBeGreaterThan(1);
    // The owner edits the app: it is never overwritten, and the update says so.
    await writeFile(join(homePath, "apps/garden/index.html"), "<html>my tweaks</html>");
    live = { ...signed(GOOD, {}, privateKey, "33333333-2222-4333-8444-555555555555"), version: "1.2.0" };
    currentListing = { ...listing, version: "1.2.0" };
    expect((await (await app.request("/api/store/updates")).json()).items[0]).toMatchObject({ edited: true, toVersion: "1.2.0" });
    expect((await update(true)).status).toBe(409);
    expect(await readFile(join(homePath, "apps/garden/index.html"), "utf8")).toBe("<html>my tweaks</html>");
  });

  it("an org member's broad install waits for the admin (approval_required), and installs once approved", async () => {
    orgGate = { decision: "approval_required", risk: "broad", reasons: ["gmail"] };
    const app = build(signed(GOOD));
    const plan = StoreInstallPlanSchema.parse(await (await post(app, "/api/store/installs/plan", { listingId: LISTING_ID })).json());
    // The refusal names the release the gate judged (r9 P2-2: org-approval.test.ts).
    expect(plan.org).toEqual({ id: "org_acme", name: "Acme Studio", decision: "approval_required", reasons: ["gmail"], versionId: expect.any(String) });
    const refused = await post(app, "/api/store/installs", { type: "start", planId: plan.planId, planRevision: 1, skipped: [] });
    expect(refused.status).toBe(423);
    expect(await refused.json()).toEqual({ error: "approval_required" });
    expect(await readdir(homePath)).not.toContain("apps");
    orgGate = { decision: "instant", risk: "broad", reasons: ["gmail"] };
    expect((await install(app)).state).toBe("installed");
  });

  // Codex r5 P0-2. Fault: an org policy the platform could not answer read as "no org", so a
  // member's install went ahead ungoverned during an outage.
  it("does not install while the org policy cannot be read: the plan says so, a start is refused, and it installs once the policy answers", async () => {
    orgGate = { decision: "instant", risk: "broad", reasons: ["gmail"] };
    const artifact = vi.fn(() => signed(GOOD));
    const app = build(artifact);
    orgPolicyDown = true;
    const planned = await post(app, "/api/store/installs/plan", { listingId: LISTING_ID });
    expect(planned.status).toBe(200);
    const plan = StoreInstallPlanSchema.parse(await planned.json());
    expect(plan).toMatchObject({ org: null, orgPolicy: "unavailable" });
    const refused = await post(app, "/api/store/installs", { type: "start", planId: plan.planId, planRevision: 1, skipped: [] });
    expect(refused.status).toBe(503);
    expect(await refused.json()).toEqual({ error: "unavailable" });
    // The policy answers again, but this plan was never cleared: the owner reviews a fresh one.
    orgPolicyDown = false;
    expect((await post(app, "/api/store/installs", { type: "start", planId: plan.planId, planRevision: 1, skipped: [] })).status).toBe(503);
    expect(artifact).not.toHaveBeenCalled();
    expect(await readdir(homePath)).not.toContain("apps");
    const fresh = StoreInstallPlanSchema.parse(await (await post(app, "/api/store/installs/plan", { listingId: LISTING_ID })).json());
    expect(fresh.orgPolicy).toBeUndefined();
    expect((await install(app)).state).toBe("installed");
  });

  // Codex r5 P0-2. Fault: the start trusting the decision cached in the plan, so an approval the
  // admin revoked (or a policy that stopped answering) after the plan still started the install.
  it("rechecks the org's approval when the install starts, not only when it was planned", async () => {
    orgGate = { decision: "instant", risk: "broad", reasons: ["gmail"] };
    const artifact = vi.fn(() => signed(GOOD));
    const app = build(artifact);
    const start = async () => {
      const plan = StoreInstallPlanSchema.parse(await (await post(app, "/api/store/installs/plan", { listingId: LISTING_ID })).json());
      expect(plan.org?.decision).toBe("instant");
      return () => post(app, "/api/store/installs", { type: "start", planId: plan.planId, planRevision: 1, skipped: [] });
    };
    const revoked = await start();
    orgGate = { decision: "approval_required", risk: "broad", reasons: ["gmail"] };
    const refused = await revoked();
    expect(refused.status).toBe(423);
    // Codex r7 new P1-2. Outcome: the member can ask their org for exactly the release that was
    // refused. Fault: a refusal that names no org, listing or release, so the dialog can only say no.
    expect(await refused.json()).toEqual({ error: "approval_required", block: { org: { id: "org_acme", name: "Acme Studio" }, listingId: LISTING_ID, versionId: "live-release" } });

    orgGate = { decision: "instant", risk: "broad", reasons: ["gmail"] };
    const outage = await start();
    orgPolicyDown = true;
    const unanswered = await outage();
    expect(unanswered.status).toBe(503);
    expect(await unanswered.json()).toEqual({ error: "unavailable" });
    expect(artifact).not.toHaveBeenCalled();
    expect(await readdir(homePath)).not.toContain("apps");
  });

  // Codex r5 P0-2. Fault: a job that was accepted (or is resumed after a restart) running on the
  // approval it had when it was queued.
  it("rechecks the org's approval when the install job runs: a revoked approval downloads and installs nothing", async () => {
    orgGate = { decision: "instant", risk: "broad", reasons: ["gmail"] };
    const artifact = vi.fn(() => signed(GOOD));
    const app = build(artifact);
    // Checks 1 and 2 are the plan and the start; the third is the job, right before it downloads.
    onGateCheck = nth => { if (nth === 3) orgGate = { decision: "approval_required", risk: "broad", reasons: ["gmail"] }; };
    const job = await install(app);
    expect(job).toMatchObject({ state: "failed", launchPath: null });
    expect(gateChecks).toBe(3);
    expect(artifact).not.toHaveBeenCalled();
    expect(await readdir(homePath)).not.toContain("apps");
  });

  // Codex r5 P0-2 (round 6). Fault: the job's last org check was before the download, so an
  // approval revoked while the artifact was downloaded, staged or migrated still published the app.
  it("asks the org about the downloaded release right before it publishes: an approval revoked during the install publishes nothing", async () => {
    orgGate = { decision: "instant", risk: "broad", reasons: ["gmail"] };
    const artifact = vi.fn(() => signed(GOOD));
    const app = build(artifact);
    // Checks 1-3 are the plan, the start and the job before its download. The fourth is the
    // publication: the admin revoked the approval while the app was downloaded and staged.
    onGateCheck = nth => { if (nth === 4) orgGate = { decision: "approval_required", risk: "broad", reasons: ["gmail"] }; };
    const job = await install(app);
    expect(job).toMatchObject({ state: "failed", launchPath: null });
    expect(artifact).toHaveBeenCalledTimes(1);
    // The last check names the release that was downloaded, not whatever is live by then.
    expect(gateAsked).toEqual([null, null, null, "11111111-2222-4333-8444-555555555555"]);
    expect(await readdir(homePath)).not.toContain("apps");
    await expect(readFile(join(homePath, "data/store-installs/garden.json"), "utf8")).rejects.toMatchObject({ code: "ENOENT" });
    expect(await gardenGrant()).toBeUndefined();
    // Approved again, the same app installs.
    onGateCheck = null;
    orgGate = { decision: "instant", risk: "broad", reasons: ["gmail"] };
    expect((await install(app)).state).toBe("installed");
  });

  it("an org answer about another release approves nothing: the app with tables is not published and its tables are not committed", async () => {
    orgGate = { decision: "instant", risk: "broad", reasons: ["gmail"] };
    const committed: string[] = [];
    appRegistry = { register: async (app, beforeCommit) => { await beforeCommit?.(); committed.push(app.slug); } };
    const app = build(signed(WITH_TABLES));
    // The platform approves a release, but not the one this computer downloaded.
    onGateCheck = nth => { if (nth === 4) gateJudges = "99999999-2222-4333-8444-555555555555"; };
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    expect(await install(app)).toMatchObject({ state: "failed", launchPath: null });
    vi.restoreAllMocks();
    expect(gateChecks).toBe(4);
    expect(committed).toEqual([]);
    expect(await readdir(homePath)).not.toContain("apps");
  });

  it("an org policy that stops answering during the install publishes nothing", async () => {
    orgGate = { decision: "instant", risk: "broad", reasons: ["gmail"] };
    const app = build(signed(GOOD));
    onGateCheck = nth => { if (nth === 3) orgPolicyDown = true; };
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    expect(await install(app)).toMatchObject({ state: "failed", launchPath: null });
    vi.restoreAllMocks();
    expect(await readdir(homePath)).not.toContain("apps");
  });

  /**
   * Outcome: an app the org admin has just revoked is not published, however long the install
   * waited its turn to write the owner's files. Fault (Codex r7, r5 P0-2 partial): the org was
   * asked before the wait for the owner-file lock, so an approval revoked during the wait still
   * published. An install and an update share this publication (installCommunityApp).
   */
  it("asks the org once it holds the owner-file lock: an approval revoked while it waited publishes nothing", async () => {
    const artifact = signed(GOOD);
    const { files, manifest } = verifySignedArtifact(artifact, new Map([["test-key", PEM]]));
    let approved = true;
    let heldLock = false;
    const askedWhileLockHeld: boolean[] = [];
    const release = Promise.withResolvers<void>();
    let holder: Promise<void> | undefined;
    const run = (jobId: string) => installCommunityApp({
      homePath, signed: artifact, files, manifest, skipped: [], jobId,
      authorize: async () => {
        askedWhileLockHeld.push(heldLock);
        if (!approved) throw new StoreError("approval_required");
      },
      // Another writer of the owner's files gets the lock first, right before the publication.
      onProgress: step => {
        if (step !== "tables" || holder) return;
        holder = ownerFileMutations.withOwnerFileMutation(homePath, async () => { heldLock = true; await release.promise; heldLock = false; });
      },
    });
    const install = run("job-revoked").then(() => "published", (error: unknown) => (error as StoreError).code);
    await vi.waitFor(() => expect(heldLock).toBe(true));
    // The admin revokes while the install waits for the lock.
    approved = false;
    release.resolve();
    expect(await install).toBe("approval_required");
    // The answer used was read after the wait, not before it.
    expect(askedWhileLockHeld.at(-1)).toBe(false);
    expect(await readdir(homePath)).not.toContain("apps");
    await expect(readFile(join(homePath, "data/store-installs/garden.json"), "utf8")).rejects.toMatchObject({ code: "ENOENT" });
    expect(await gardenGrant()).toBeUndefined();
    await holder;
  });

  it("an org check that does not answer in time publishes nothing and frees the owner-file lock", async () => {
    const artifact = signed(GOOD);
    const { files, manifest } = verifySignedArtifact(artifact, new Map([["test-key", PEM]]));
    const never = new Promise<void>(() => undefined);
    await expect(installCommunityApp({ homePath, signed: artifact, files, manifest, skipped: [], jobId: "job-silent", authorize: () => never, authorizeTimeoutMs: 30 }))
      .rejects.toMatchObject({ code: "unavailable" });
    expect(await readdir(homePath)).not.toContain("apps");
    // The lock is not held by the unanswered check: the next writer runs.
    expect(await ownerFileMutations.withOwnerFileMutation(homePath, async () => "next")).toBe("next");
    // With an answer, the same app installs.
    await installCommunityApp({ homePath, signed: artifact, files, manifest, skipped: [], jobId: "job-answered", authorize: async () => undefined });
    expect(await readdir(join(homePath, "apps"))).toEqual(["garden"]);
  });

  // Codex r6 P0-2. Fault: My apps updated on the member's consent alone, so an app installed
  // under the default policy took an update adding mail access that the org never approved.
  describe("an update goes through the org gate, by release (R-OR-3, R-OR-5)", () => {
    const V2 = "22222222-2222-4333-8444-555555555555";
    const mailRelease = (): StoreSignedArtifact => {
      const next = { ...signed({ ...GOOD, "index.html": "<html>Garden v2</html>" }, {}, privateKey, V2), version: "1.1.0" };
      return { ...next, capabilities: [next.capabilities[0]!, { id: "gmail", name: "Gmail", optional: true, actions: ["send_email", "list_messages"] }] };
    };
    const update = (app: Hono) => post(app, "/api/store/installed/garden/update", { type: "update", allowNewAccess: true, version: "1.1.0", newAccess: ["gmail.list_messages"] });
    const unchanged = async () => {
      expect(await readFile(join(homePath, "apps/garden/index.html"), "utf8")).toBe(GOOD["index.html"]);
      expect(JSON.parse(await readFile(join(homePath, "data/store-installs/garden.json"), "utf8"))).toMatchObject({ version: "1.0.0" });
      expect(await gardenGrant()).toEqual({ services: { google_calendar: ["list_events"], gmail: ["send_email"] } });
      expect((await trashList(homePath)).entries.filter(entry => entry.originalPath.includes("apps/garden"))).toEqual([]);
    };
    /** The org approves the installed release only: the one with more access needs an admin. */
    const approveOnlyInstalled = (_nth: number, versionId: string | null) => {
      orgGate = versionId === V2 ? { decision: "approval_required", risk: "broad", reasons: ["gmail"] } : { decision: "instant", risk: "low", reasons: [] };
    };

    it("refuses an update the org has not approved, even with the member's consent, and says the org must approve it", async () => {
      orgGate = { decision: "instant", risk: "low", reasons: [] };
      let live = signed(GOOD);
      const app = build(() => live);
      expect((await install(app)).state).toBe("installed");
      live = mailRelease();
      currentListing = { ...listing, version: "1.1.0", worksWith: live.capabilities };
      onGateCheck = approveOnlyInstalled;
      const before = gateAsked.length;
      const refused = await update(app);
      expect(refused.status).toBe(423);
      // Not the member's own permission prompt (`approval_required`): nothing they can allow.
      // Codex r7 new P1-2. Outcome: My apps can offer "ask your organization" for the blocked
      // update. Fault: the refusal carried only a code, so the release to ask for was unknown.
      expect(await refused.json()).toEqual({ error: "org_approval_required", block: { org: { id: "org_acme", name: "Acme Studio" }, listingId: LISTING_ID, versionId: V2 } });
      // The org was asked about the release that would replace the app.
      expect(gateAsked.slice(before)).toEqual([V2]);
      await unchanged();
      // An admin approves that release: the same update goes through.
      onGateCheck = null;
      orgGate = { decision: "instant", risk: "broad", reasons: ["gmail"] };
      expect(await (await update(app)).json()).toEqual({ version: "1.1.0" });
      expect(await readFile(join(homePath, "apps/garden/index.html"), "utf8")).toBe("<html>Garden v2</html>");
    });

    it("asks again right before the update replaces the app: an approval revoked while it was staged changes nothing", async () => {
      orgGate = { decision: "instant", risk: "broad", reasons: ["gmail"] };
      let live = signed(GOOD);
      const app = build(() => live);
      expect((await install(app)).state).toBe("installed");
      live = mailRelease();
      const before = gateChecks;
      // The first check of the update passes; the admin revokes before the second, at publication.
      onGateCheck = nth => { if (nth === before + 2) orgGate = { decision: "approval_required", risk: "broad", reasons: ["gmail"] }; };
      const refused = await update(app);
      expect(refused.status).toBe(423);
      expect(await refused.json()).toEqual({ error: "org_approval_required", block: { org: { id: "org_acme", name: "Acme Studio" }, listingId: LISTING_ID, versionId: V2 } });
      expect(gateAsked.slice(before)).toEqual([V2, V2]);
      await unchanged();
    });

    it("does not update while the org policy cannot be read", async () => {
      orgGate = { decision: "instant", risk: "broad", reasons: ["gmail"] };
      let live = signed(GOOD);
      const app = build(() => live);
      expect((await install(app)).state).toBe("installed");
      live = mailRelease();
      orgPolicyDown = true;
      vi.spyOn(console, "warn").mockImplementation(() => undefined);
      const refused = await update(app);
      vi.restoreAllMocks();
      expect(refused.status).toBe(503);
      expect(await refused.json()).toEqual({ error: "unavailable" });
      await unchanged();
    });

    it("an owner in no org updates on their own consent, as before", async () => {
      let live = signed(GOOD);
      const app = build(() => live);
      expect((await install(app)).state).toBe("installed");
      live = mailRelease();
      expect(await (await update(app)).json()).toEqual({ version: "1.1.0" });
    });
  });

  it("a version published while a plan is open is not installed under the old approval (Greptile #4109)", async () => {
    let live = signed(GOOD);
    const app = build(() => live);
    const plan = StoreInstallPlanSchema.parse(await (await post(app, "/api/store/installs/plan", { listingId: LISTING_ID })).json());
    live = { ...signed({ ...GOOD, "index.html": "v2" }, {}, privateKey, "44444444-2222-4333-8444-555555555555"), version: "1.1.0" };
    let job = StoreInstallJobSchema.parse(await (await post(app, "/api/store/installs", { type: "start", planId: plan.planId, planRevision: 1, skipped: [] })).json());
    for (let i = 0; i < 100 && job.state !== "failed" && job.state !== "installed"; i += 1) { await new Promise(r => setTimeout(r, 10)); job = StoreInstallJobSchema.parse(await (await app.request(`/api/store/installs/${job.id}`)).json()); }
    expect(job).toMatchObject({ state: "failed", errorCode: "changed" });
    expect(await readdir(homePath)).not.toContain("apps");
  });

  it("updates ask before granting a service skipped at install and treat added files as edits (Greptile #4109)", async () => {
    let live = signed(GOOD);
    const app = build(() => live);
    expect((await install(app, ["gmail"])).state).toBe("installed");
    live = { ...signed({ ...GOOD, "index.html": "<html>v2</html>" }, {}, privateKey, "55555555-2222-4333-8444-555555555555"), version: "1.1.0" };
    currentListing = { ...listing, version: "1.1.0" };
    const [update] = (await (await app.request("/api/store/updates")).json()).items;
    expect(update.newAccess).toEqual(["gmail.send_email"]);
    expect((await post(app, "/api/store/installed/garden/update", { type: "update", allowNewAccess: false })).status).toBe(423);
    // An added file is an edit; the update is refused.
    await writeFile(join(homePath, "apps/garden/notes.txt"), "mine");
    expect((await (await app.request("/api/store/updates")).json()).items[0].edited).toBe(true);
    expect((await post(app, "/api/store/installed/garden/update", { type: "update", allowNewAccess: true })).status).toBe(409);
  });

  const gardenGrant = async () => (JSON.parse(await readFile(join(homePath, "system/app-capabilities.json"), "utf8")) as { apps: Record<string, unknown> }).apps.garden;
  const setGardenGrant = (services: Record<string, string[]>) => writeFile(join(homePath, "system/app-capabilities.json"), JSON.stringify({ apps: { garden: { services } } }));

  it("restores the previous files, grant and install record when the final update write fails", async () => {
    let live = signed(GOOD);
    const app = build(() => live);
    expect((await install(app, ["gmail"])).state).toBe("installed");
    const target = join(homePath, "apps/garden");
    const record = join(homePath, "data/store-installs/garden.json");
    const trackedFiles = ["matrix.json", "index.html", "dist/index.html"];
    const previousFiles = await Promise.all(trackedFiles.map(path => readFile(join(target, path))));
    const previousRecord = await readFile(record, "utf8");
    const previousGrant = await gardenGrant();

    live = signed({ ...GOOD, "index.html": "<html>v2</html>", "dist/index.html": "<html>built v2</html>" },
      { version: "1.1.0" }, privateKey, "55555555-2222-4333-8444-555555555555");
    const renameMock = vi.mocked(rename);
    const realRename = renameMock.getMockImplementation()!;
    const failPublish = vi.fn(async () => ({
      oldAppMoved: !(await readdir(join(homePath, "apps"))).includes("garden"),
      version: JSON.parse(await readFile(record, "utf8")).version,
      grant: await gardenGrant(),
    }));
    let atFailure: Awaited<ReturnType<typeof failPublish>> | undefined;
    renameMock.mockImplementation(async (source, destination) => {
      if (destination !== target || !String(source).startsWith(join(homePath, "data/store-staging/installs/update-garden-"))) {
        return realRename(source, destination);
      }
      atFailure = await failPublish();
      throw Object.assign(new Error("Injected final update rename failure"), { code: "EIO" });
    });
    try {
      const response = await post(app, "/api/store/installed/garden/update", {
        type: "update", allowNewAccess: true, newAccess: ["gmail.send_email"],
      });
      expect(response.status).toBe(503);
      expect(await response.json()).toEqual({ error: "unavailable" });
      expect(failPublish).toHaveBeenCalledOnce();
      expect(atFailure).toEqual({
        oldAppMoved: true, version: "1.1.0",
        grant: { services: { google_calendar: ["list_events"], gmail: ["send_email"] } },
      });
      expect(await Promise.all(trackedFiles.map(path => readFile(join(target, path))))).toEqual(previousFiles);
      expect(await gardenGrant()).toEqual(previousGrant);
      expect(await readFile(record, "utf8")).toBe(previousRecord);
    } finally { renameMock.mockImplementation(realRename); }
  });

  it("an update never restores access the owner revoked: it asks, and grants only the access the owner was shown (Codex P0)", async () => {
    let live = signed(GOOD);
    const app = build(() => live);
    expect((await install(app)).state).toBe("installed");
    expect(await gardenGrant()).toEqual({ services: { google_calendar: ["list_events"], gmail: ["send_email"] } });
    // The owner revokes Gmail. The next version declares the same access as the first.
    await setGardenGrant({ google_calendar: ["list_events"] });
    live = { ...signed({ ...GOOD, "index.html": "<html>v2</html>" }, {}, privateKey, "77777777-2222-4333-8444-555555555555"), version: "1.1.0" };
    currentListing = { ...listing, version: "1.1.0" };
    const [offer] = (await (await app.request("/api/store/updates")).json()).items;
    expect(offer).toMatchObject({ toVersion: "1.1.0", newAccess: ["gmail.send_email"] });
    const update = (body: Record<string, unknown>) => post(app, "/api/store/installed/garden/update", { type: "update", ...body });
    const refused = await update({ allowNewAccess: false });
    expect(refused.status).toBe(423);
    expect(await refused.json()).toEqual({ error: "approval_required" });
    // Allowing without naming the access shown, or naming other access, approves nothing.
    expect((await update({ allowNewAccess: true })).status).toBe(423);
    expect((await update({ allowNewAccess: true, newAccess: ["gmail.list_messages"] })).status).toBe(423);
    expect(await gardenGrant()).toEqual({ services: { google_calendar: ["list_events"] } });
    expect(await readFile(join(homePath, "apps/garden/index.html"), "utf8")).toBe("<html>Garden</html>");
    expect((await update({ allowNewAccess: true, newAccess: offer.newAccess })).status).toBe(200);
    expect(await gardenGrant()).toEqual({ services: { google_calendar: ["list_events"], gmail: ["send_email"] } });
    expect(await readFile(join(homePath, "apps/garden/index.html"), "utf8")).toBe("<html>v2</html>");
  });

  it("an update that adds nothing keeps the live grant, narrowed to what the new version still declares (Codex P0)", async () => {
    let live = signed(GOOD);
    const app = build(() => live);
    expect((await install(app)).state).toBe("installed");
    // The owner revokes one Gmail action by hand and keeps an extra hand-written one.
    await setGardenGrant({ google_calendar: ["list_events"], gmail: ["read_labels"] });
    // v1.1.0 no longer uses the calendar and still declares gmail.send_email (revoked).
    live = { ...signed({ ...GOOD, "index.html": "<html>v2</html>" }, { capabilities: [{ id: "gmail", name: "Gmail", optional: true, actions: ["send_email"] }] }, privateKey, "88888888-2222-4333-8444-555555555555"), version: "1.1.0" };
    currentListing = { ...listing, version: "1.1.0", worksWith: live.capabilities };
    expect((await (await app.request("/api/store/updates")).json()).items[0].newAccess).toEqual(["gmail.send_email"]);
    expect((await post(app, "/api/store/installed/garden/update", { type: "update", allowNewAccess: false })).status).toBe(423);
    // v1.2.0 drops Gmail too: nothing is added, so it installs without asking and grants nothing.
    live = { ...signed({ ...GOOD, "index.html": "<html>v3</html>" }, { capabilities: [] }, privateKey, "99999999-2222-4333-8444-555555555555"), version: "1.2.0" };
    currentListing = { ...listing, version: "1.2.0", worksWith: [] };
    expect((await (await app.request("/api/store/updates")).json()).items[0].newAccess).toEqual([]);
    expect((await post(app, "/api/store/installed/garden/update", { type: "update", allowNewAccess: false })).status).toBe(200);
    // ENG-764 P1-12: a community app that is granted nothing has no entry, and no access.
    expect(await gardenGrant()).toBeUndefined();
    expect(await readAppCapabilityAccess(homePath, "garden")).toBeNull();
    expect(await readFile(join(homePath, "apps/garden/index.html"), "utf8")).toBe("<html>v3</html>");
  });

  it("another listing never reuses the slug of an uninstalled app whose data was kept; the same listing reinstalls (Codex P0)", async () => {
    let live = signed(GOOD);
    const app = build(() => live);
    expect((await install(app)).state).toBe("installed");
    const removed = await app.request("/api/store/installed/garden", { method: "DELETE", headers: { "content-type": "application/json" }, body: JSON.stringify({ type: "uninstall", data: "keep" }) });
    expect(removed.status).toBe(200);
    expect(await readdir(join(homePath, "apps"))).toEqual([]);
    // Uninstall keeps the record: it is the evidence that garden's data is still on this computer.
    const recordPath = join(homePath, "data/store-installs/garden.json");
    const record = await readFile(recordPath, "utf8");
    expect(JSON.parse(record).listingId).toBe(LISTING_ID);
    const grant = await gardenGrant();

    // Another publisher's listing that also calls itself "garden".
    const OTHER = "zzz999:garden";
    live = signed({ ...GOOD, "index.html": "<html>Not your garden</html>" }, {}, privateKey, "aaaaaaaa-2222-4333-8444-555555555555", OTHER);
    currentListing = { ...listing, id: OTHER };
    const job = await install(app, [], OTHER);
    expect(job).toMatchObject({ state: "failed", errorCode: "conflict", launchPath: null });
    expect(await readdir(join(homePath, "apps"))).toEqual([]);
    expect(await readFile(recordPath, "utf8")).toBe(record);
    expect(await gardenGrant()).toEqual(grant);
    expect(await readdir(join(homePath, "data/store-staging/installs"))).toEqual([]);

    // The listing the data belongs to installs again.
    live = signed(GOOD);
    currentListing = listing;
    expect(await install(app)).toMatchObject({ state: "installed", launchPath: "apps/garden" });
    expect(await readFile(join(homePath, "apps/garden/index.html"), "utf8")).toBe("<html>Garden</html>");
  });

  it("an install record that cannot be read still holds its slug (Codex P0)", async () => {
    await mkdir(join(homePath, "data/store-installs"), { recursive: true });
    await writeFile(join(homePath, "data/store-installs/garden.json"), "{ not json");
    expect(await install(build(signed(GOOD)))).toMatchObject({ state: "failed", errorCode: "conflict" });
    expect(await readdir(homePath)).not.toContain("apps");
  });

  it("an update names the version the owner reviewed; a different live release asks again (Greptile #4111)", async () => {
    let live = signed(GOOD);
    const app = build(() => live);
    expect((await install(app)).state).toBe("installed");
    live = { ...signed({ ...GOOD, "index.html": "<html>v2</html>" }, {}, privateKey, "66666666-2222-4333-8444-555555555555"), version: "1.1.0" };
    currentListing = { ...listing, version: "1.1.0" };
    expect((await post(app, "/api/store/installed/garden/update", { type: "update", allowNewAccess: true, version: "1.0.9" })).status).toBe(423);
    expect(await readFile(join(homePath, "apps/garden/index.html"), "utf8")).toBe("<html>Garden</html>");
    expect((await post(app, "/api/store/installed/garden/update", { type: "update", allowNewAccess: true, version: "1.1.0" })).status).toBe(200);
    expect(await readFile(join(homePath, "apps/garden/index.html"), "utf8")).toBe("<html>v2</html>");
  });

  it("an update cannot publish after its exact installed version disappears during download", async () => {
    const entered = Promise.withResolvers<void>();
    const downloaded = Promise.withResolvers<StoreSignedArtifact>();
    let hold = false;
    const app = build(() => {
      if (!hold) return signed(GOOD);
      entered.resolve();
      return downloaded.promise;
    });
    expect((await install(app)).state).toBe("installed");
    hold = true;
    const update = post(app, "/api/store/installed/garden/update", { type: "update", allowNewAccess: false });
    await entered.promise;
    // The owner can also remove the folder outside the Store, through the File API.
    try {
      expect((await fileDelete(homePath, "apps/garden", { withUndo: true })).ok).toBe(true);
    } finally {
      downloaded.resolve(signed(GOOD, { version: "1.1.0" }, privateKey, "14141414-2222-4333-8444-555555555555"));
    }
    const result = await update;
    expect(result.status).toBe(409);
    expect(await result.json()).toEqual({ error: "conflict" });
    expect(await readdir(join(homePath, "apps"))).not.toContain("garden");
  });

  it("keeps an owner replacement that wins the file lock before Store uninstall", async () => {
    const app = build(signed(GOOD));
    expect((await install(app)).state).toBe("installed");
    const target = join(homePath, "apps/garden");
    const ownerManifest = JSON.stringify({ name: "Owner Garden", runtime: "static" });
    const withMutation = ownerFileMutations.withOwnerFileMutation;
    // Give the queued owner write the first turn before uninstall's first mutation lock.
    const queuedWrite = vi.spyOn(ownerFileMutations, "withOwnerFileMutation").mockImplementationOnce(async (path, operation) => {
      await withMutation(homePath, async () => {
        await rename(target, join(root, "previous-install"));
        await mkdir(target);
        await writeFile(join(target, "matrix.json"), ownerManifest);
        await writeFile(join(target, "index.html"), "owner app");
      });
      return withMutation(path, operation);
    });
    try {
      const response = await app.request("/api/store/installed/garden", {
        method: "DELETE", headers: { "content-type": "application/json" }, body: JSON.stringify({ type: "uninstall", data: "keep" }),
      });
      expect(await readFile(join(target, "index.html"), "utf8")).toBe("owner app");
      expect(await readFile(join(target, "matrix.json"), "utf8")).toBe(ownerManifest);
      expect(response.status).toBe(404);
      expect(await response.json()).toEqual({ error: "not_found" });
      expect((await trashList(homePath)).entries).toEqual([]);
    } finally { queuedWrite.mockRestore(); }
  });

  it("an uninstall of the same slug is busy while an update owns it", async () => {
    const entered = Promise.withResolvers<void>();
    const downloaded = Promise.withResolvers<StoreSignedArtifact>();
    let hold = false;
    const app = build(() => {
      if (!hold) return signed(GOOD);
      entered.resolve();
      return downloaded.promise;
    });
    expect((await install(app)).state).toBe("installed");
    hold = true;
    const update = post(app, "/api/store/installed/garden/update", { type: "update", allowNewAccess: false });
    await entered.promise;
    try {
      const result = await app.request("/api/store/installed/garden", {
        method: "DELETE", headers: { "content-type": "application/json" }, body: JSON.stringify({ type: "uninstall", data: "keep" }),
      });
      expect(await result.json()).toEqual({ error: "busy" });
      const restore = await post(app, "/api/store/installed/garden/restore", {
        type: "restore", trashPath: ".trash/12345678-2222-4333-8444-555555555555", entryId: "12345678-2222-4333-8444-555555555555",
      });
      expect(await restore.json()).toEqual({ error: "busy" });
    } finally {
      downloaded.resolve(signed(GOOD, { version: "1.1.0" }, privateKey, "15151515-2222-4333-8444-555555555555"));
      await update;
    }
  });

  it("two updates of the same app in the same millisecond publish it once, with every file; the second is busy", async () => {
    let live = signed(GOOD);
    const app = build(() => live);
    expect((await install(app)).state).toBe("installed");
    live = { ...signed({ ...GOOD, "index.html": "<html>v2</html>", "dist/index.html": "<html>built v2</html>" }, {}, privateKey, "12121212-2222-4333-8444-555555555555"), version: "1.1.0" };
    currentListing = { ...listing, version: "1.1.0" };
    // The clock does not move: nothing that tells the two attempts apart may come from it.
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-12-08T12:00:00.000Z"));
    let responses: Response[];
    try { responses = await Promise.all([1, 2].map(() => post(app, "/api/store/installed/garden/update", { type: "update", allowNewAccess: false }))); }
    finally { clock.mockRestore(); }
    const outcomes = await Promise.all(responses.map(async res => ({ status: res.status, body: await res.json() as unknown })));
    expect(outcomes.sort((a, b) => a.status - b.status)).toEqual([{ status: 200, body: { version: "1.1.0" } }, { status: 429, body: { error: "busy" } }]);
    // The published folder is the whole new version, and it matches its install record.
    const garden = join(homePath, "apps/garden");
    expect((await readdir(garden, { recursive: true })).sort()).toEqual(["dist", "dist/index.html", "index.html", "matrix.json"]);
    expect(await readFile(join(garden, "index.html"), "utf8")).toBe("<html>v2</html>");
    expect(await readFile(join(garden, "dist/index.html"), "utf8")).toBe("<html>built v2</html>");
    expect(JSON.parse(await readFile(join(garden, "matrix.json"), "utf8")).version).toBe("1.1.0");
    const record = JSON.parse(await readFile(join(homePath, "data/store-installs/garden.json"), "utf8")) as { version: string; files: Record<string, string> };
    expect(record.version).toBe("1.1.0");
    for (const [path, sha] of Object.entries(record.files)) expect(createHash("sha256").update(await readFile(join(garden, path))).digest("hex"), path).toBe(sha);
    // One replacement happened: the previous version is in Trash once, and no staging is left.
    expect((await trashList(homePath)).entries.filter(entry => entry.originalPath === "apps/garden")).toHaveLength(1);
    expect(await readdir(join(homePath, "data/store-staging/installs"))).toEqual([]);
    // The app is not stuck: the next release updates it.
    live = { ...signed({ ...GOOD, "index.html": "<html>v3</html>" }, {}, privateKey, "13131313-2222-4333-8444-555555555555"), version: "1.2.0" };
    currentListing = { ...listing, version: "1.2.0" };
    expect((await post(app, "/api/store/installed/garden/update", { type: "update", allowNewAccess: false })).status).toBe(200);
    expect(await readFile(join(garden, "index.html"), "utf8")).toBe("<html>v3</html>");
  });

  it("installs a manifest the app runtime accepts, and refuses one it would skip (Greptile #4109)", async () => {
    const { ["matrix.json"]: _omit, ...noManifest } = GOOD;
    const app = build(signed(noManifest));
    expect((await install(app)).state).toBe("installed");
    const manifest = JSON.parse(await readFile(join(homePath, "apps/garden/matrix.json"), "utf8")) as Record<string, unknown>;
    expect(AppManifestSchema.safeParse(manifest).success).toBe(true);
    expect(manifest).toMatchObject({ version: "1.0.0", runtime: "static", runtimeVersion: "^1.0.0" });
  });

  it("a vite app without a build section fails before anything is visible", async () => {
    const app = build(signed({ ...GOOD, "matrix.json": JSON.stringify({ name: "Garden", slug: "garden", runtime: "vite" }) }));
    expect((await install(app)).state).toBe("failed");
    expect(await readdir(join(homePath))).not.toContain("apps");
  });

  it("a grant that would push the policy past the reader's limit fails the install and leaves the policy as it was", async () => {
    // A valid policy just under the reader's 64 KiB limit; garden's grant would push it over.
    const big = { apps: { "my-crm": { services: { hubspot: ["x".repeat(65_400)] } } } };
    const text = JSON.stringify(big, null, 2) + "\n";
    expect(Buffer.byteLength(text)).toBeLessThan(65_536);
    expect(Buffer.byteLength(text)).toBeGreaterThan(65_400);
    await writeFile(join(homePath, "system/app-capabilities.json"), text);
    const job = await install(build(signed(GOOD)));
    expect(job.state).toBe("failed");
    expect(await readFile(join(homePath, "system/app-capabilities.json"), "utf8")).toBe(text);
    expect((await readdir(join(homePath, "system"))).filter(f => f.endsWith(".tmp"))).toEqual([]);
  });

  describe("database tables are created before the app is published (Codex P1)", () => {
    const start = async (app: Hono) => {
      const plan = StoreInstallPlanSchema.parse(await (await post(app, "/api/store/installs/plan", { listingId: LISTING_ID })).json());
      return StoreInstallJobSchema.parse(await (await post(app, "/api/store/installs", { type: "start", planId: plan.planId, planRevision: 1, skipped: [] })).json());
    };
    const waitFor = async (app: Hono, id: string, done: (job: StoreInstallJob) => boolean) => {
      for (let i = 0; i < 300; i += 1) {
        const job = StoreInstallJobSchema.parse(await (await app.request(`/api/store/installs/${id}`)).json());
        if (done(job)) return job;
        await new Promise(r => setTimeout(r, 10));
      }
      throw new Error("install never got there");
    };
    const finished = (job: StoreInstallJob) => job.state === "installed" || job.state === "failed";

    it("creates the declared tables before publication, and reports the tables step only once they exist", async () => {
      let release!: () => void, entered!: () => void;
      const gate = new Promise<void>(r => { release = r; });
      const creating = new Promise<void>(r => { entered = r; });
      let visibleWhenCreating: boolean | null = null;
      appRegistry = { register: transactional(async app => { visibleWhenCreating = (await readdir(homePath)).includes("apps"); entered(); await gate; registered.push({ slug: app.slug, tables: app.tables }); }) };
      const app = build(signed(WITH_TABLES));
      const { id } = await start(app);
      await creating;
      // While the tables are being created, only "downloaded" and "verified" are reported done.
      expect(await waitFor(app, id, () => true)).toMatchObject({ state: "tables", stepsDone: 2 });
      expect(visibleWhenCreating).toBe(false);
      release();
      expect(await waitFor(app, id, finished)).toMatchObject({ state: "installed", stepsDone: 5 });
      expect(registered).toEqual([{ slug: "garden", tables: TABLES }]);
    });

    it("a failed table creation fails the install at the tables step: no app, no grant, no record", async () => {
      appRegistry = { register: async () => { throw new Error("connection refused 10.0.0.5:5432"); } };
      const job = await install(build(signed(WITH_TABLES)));
      expect(job).toMatchObject({ state: "failed", errorCode: "tables_failed", failedStep: 2, stepsDone: 2 });
      expect(JSON.stringify(job)).not.toContain("5432");
      expect(await readdir(homePath)).not.toContain("apps");
      expect(Object.keys(JSON.parse(await readFile(join(homePath, "system/app-capabilities.json"), "utf8")).apps)).toEqual(["my-crm"]);
      expect(await readdir(join(homePath, "data"))).not.toContain("store-installs");
    });

    it("lets the same listing retry after provisioning leaves a namespace, while other listings conflict", async () => {
      const policyPath = join(homePath, "system/app-capabilities.json");
      const policy = await readFile(policyPath, "utf8");
      // The first attempt's tables are created outside a transaction here, so they stay behind.
      appRegistry = { register: async (app, beforeCommit) => {
        registered.push(app);
        if (registered.length === 1) await writeFile(policyPath, "{");
        await beforeCommit?.();
      } };
      let artifact = signed(WITH_TABLES);
      const app = build(() => artifact, async () => registered.length > 0);
      const failed = await install(app);
      expect(failed).toMatchObject({ state: "failed", errorCode: "grants_failed" });
      expect(await readdir(homePath)).not.toContain("apps");
      await writeFile(policyPath, policy);

      const other = "other:garden";
      artifact = signed(WITH_TABLES, {}, privateKey, undefined, other);
      currentListing = { ...listing, id: other };
      expect(await install(app, [], other)).toMatchObject({ state: "failed", errorCode: "conflict" });
      expect(registered).toHaveLength(1);

      artifact = signed(WITH_TABLES);
      currentListing = listing;
      expect(await install(app)).toMatchObject({ state: "installed", launchPath: "apps/garden" });
      expect(registered).toHaveLength(2);
    });

    it("an app that declares tables is not installed on a computer without a database; one without tables is", async () => {
      appRegistry = null;
      expect(await install(build(signed(WITH_TABLES)))).toMatchObject({ state: "failed", errorCode: "tables_failed", failedStep: 2 });
      expect(await readdir(homePath)).not.toContain("apps");
      expect(await install(build(signed(GOOD)))).toMatchObject({ state: "installed", stepsDone: 5 });
    });

    it.each([
      { scenario: "without declared tables", files: GOOD },
      { scenario: "with declared tables", files: WITH_TABLES },
    ])("refuses an owner database schema with no Store record $scenario", async ({ files }) => {
      const fixture = await createTestPGlite();
      const { db, kysely } = createAppDb({ dialect: fixture.dialect });
      try {
        await db.bootstrap();
        await db.createAppSchema("garden");
        const app = build(signed(files), slug => ownerDatabaseHasStoreNamespace(kysely, slug));
        const before = await readFile(join(homePath, "system/app-capabilities.json"), "utf8");
        expect(await install(app)).toMatchObject({ state: "failed", errorCode: "conflict" });
        expect(registered).toEqual([]);
        expect(await readdir(homePath)).not.toContain("apps");
        expect(await readFile(join(homePath, "system/app-capabilities.json"), "utf8")).toBe(before);
      } finally { await db.destroy(); }
    });

    it("refuses a reserved PostgreSQL schema even for an app that declares no tables", async () => {
      const app = build(signed(GOOD, { slug: "public" }));
      currentListing = { ...listing, slug: "public" };
      expect(await install(app)).toMatchObject({ state: "failed", errorCode: "conflict" });
      expect(await readdir(homePath)).not.toContain("apps");
    });

    it("refuses an unprovisioned nested app's normalized storage identity", async () => {
      const ownerApp = join(homePath, "apps/gar/den");
      await mkdir(ownerApp, { recursive: true });
      await writeFile(join(ownerApp, "index.html"), "<html>Owner app</html>");
      await writeFile(join(ownerApp, "matrix.json"), JSON.stringify({
        name: "Owner app", slug: "den", runtime: "static", runtimeVersion: "^1.0.0", version: "1.0.0",
      }));
      expect(await install(build(signed(WITH_TABLES)))).toMatchObject({ state: "failed", errorCode: "conflict" });
      expect(registered).toEqual([]);
      expect(await readdir(join(homePath, "apps"))).toEqual(["gar"]);
    });

    it("another listing's install never touches the tables of the app that holds the slug", async () => {
      await mkdir(join(homePath, "data/store-installs"), { recursive: true });
      await writeFile(join(homePath, "data/store-installs/garden.json"), JSON.stringify({ listingId: "zzz999:garden", versionId: "v", version: "1.0.0", capabilities: [], files: {} }));
      expect(await install(build(signed(WITH_TABLES)))).toMatchObject({ state: "failed", errorCode: "conflict" });
      expect(registered).toEqual([]);
    });

    it("an update creates the new version's tables before the old app is replaced, so no old schema is kept", async () => {
      let live = signed(WITH_TABLES);
      const app = build(() => live);
      expect((await install(app)).state).toBe("installed");
      const next = { plants: { columns: { name: "text", sown_on: "date" } }, beds: { columns: { label: "text" } } };
      const files = { ...WITH_TABLES, "index.html": "<html>v2</html>", "matrix.json": JSON.stringify({ ...JSON.parse(GOOD["matrix.json"]), storage: { tables: next } }) };
      live = { ...signed(files, {}, privateKey, "bbbbbbbb-2222-4333-8444-555555555555"), version: "1.1.0" };
      currentListing = { ...listing, version: "1.1.0" };
      let servedWhenCreating = "";
      appRegistry!.register = transactional(async created => { servedWhenCreating = await readFile(join(homePath, "apps/garden/index.html"), "utf8"); registered.push({ slug: created.slug, tables: created.tables }); });
      expect((await post(app, "/api/store/installed/garden/update", { type: "update", allowNewAccess: false })).status).toBe(200);
      expect(servedWhenCreating).toBe("<html>Garden</html>");
      expect(registered).toEqual([{ slug: "garden", tables: TABLES }, { slug: "garden", tables: next }]);
      // A version whose tables cannot be created is not installed: the previous version stays.
      appRegistry!.register = async () => { throw new Error("db down"); };
      live = { ...signed({ ...files, "index.html": "<html>v3</html>" }, {}, privateKey, "cccccccc-2222-4333-8444-555555555555"), version: "1.2.0" };
      currentListing = { ...listing, version: "1.2.0" };
      expect((await post(app, "/api/store/installed/garden/update", { type: "update", allowNewAccess: false })).status).toBe(503);
      expect(await readFile(join(homePath, "apps/garden/index.html"), "utf8")).toBe("<html>v2</html>");
    });

    describe("an update's tables and its files change together or not at all (ENG-764 P1-3)", () => {
      // v2 adds a column, a table and a uniqueness rule the installed version does not have.
      const NEXT = { plants: { columns: { name: "text", sown_on: "date" }, uniqueIndexes: ["name"] }, beds: { columns: { label: "text" } } };
      const V2 = { ...WITH_TABLES, "index.html": "<html>v2</html>", "matrix.json": JSON.stringify({ ...JSON.parse(GOOD["matrix.json"]), storage: { tables: NEXT } }) };
      const update = (app: Hono) => post(app, "/api/store/installed/garden/update", { type: "update", allowNewAccess: false });
      const v2 = () => ({ ...signed(V2, {}, privateKey, "bbbbbbbb-2222-4333-8444-555555555555"), version: "1.1.0" });

      it("a failed publication leaves the installed version's schema as it was, on the real owner database", async () => {
        const fixture = await createTestPGlite();
        const { db, kysely } = createAppDb({ dialect: fixture.dialect });
        try {
          await db.bootstrap();
          const registry = createAppRegistry(db, kysely);
          appRegistry = registry as unknown as typeof appRegistry;
          let live = signed(WITH_TABLES);
          const app = build(() => live);
          expect((await install(app)).state).toBe("installed");
          const schema = async () => ({
            version: (await registry.get("garden"))?.version,
            tables: (await db.raw("SELECT tablename FROM pg_tables WHERE schemaname = 'garden' ORDER BY tablename")).rows.map(row => row.tablename),
            indexes: (await db.raw("SELECT indexname FROM pg_indexes WHERE schemaname = 'garden' AND indexname NOT LIKE '%_pkey'")).rows.map(row => row.indexname),
            columns: (await db.raw("SELECT column_name FROM information_schema.columns WHERE table_schema = 'garden' AND table_name = 'plants' ORDER BY column_name")).rows.map(row => row.column_name),
          });
          const before = await schema();
          expect(before).toMatchObject({ version: "1.0.0", tables: ["plants"], indexes: [] });

          live = v2();
          currentListing = { ...listing, version: "1.1.0" };
          const target = join(homePath, "apps/garden");
          const renameMock = vi.mocked(rename);
          const realRename = renameMock.getMockImplementation()!;
          renameMock.mockImplementation(async (source, destination) => {
            if (destination !== target || !String(source).includes("/data/store-staging/installs/update-garden-")) return realRename(source, destination);
            throw Object.assign(new Error("Injected final update rename failure"), { code: "EIO" });
          });
          try { expect((await update(app)).status).toBe(503); }
          finally { renameMock.mockImplementation(realRename); }
          expect(await readFile(join(target, "index.html"), "utf8")).toBe("<html>Garden</html>");
          expect(await schema()).toEqual(before);
          // The installed version keeps its rules: two plants may still share a name.
          await db.raw(`INSERT INTO "garden"."plants" (name) VALUES ('basil'), ('basil')`);

          // With those rows the new uniqueness rule cannot be created: nothing of v2 is kept.
          expect((await update(app)).status).toBe(503);
          expect(await schema()).toEqual(before);
          expect(await readFile(join(target, "index.html"), "utf8")).toBe("<html>Garden</html>");

          await db.raw(`DELETE FROM "garden"."plants"`);
          expect((await update(app)).status).toBe(200);
          expect(await schema()).toMatchObject({ version: "1.1.0", tables: ["beds", "plants"], indexes: ["uidx_garden_plants_name"], columns: expect.arrayContaining(["sown_on"]) });
          expect(await readFile(join(target, "index.html"), "utf8")).toBe("<html>v2</html>");
        } finally { await db.destroy(); }
      });

      it("the new files are published before the tables are committed, and taken back when the commit fails", async () => {
        let live = signed(WITH_TABLES);
        const app = build(() => live);
        expect((await install(app)).state).toBe("installed");
        const record = join(homePath, "data/store-installs/garden.json");
        const previous = { record: await readFile(record, "utf8"), grant: await gardenGrant(), manifest: await readFile(join(homePath, "apps/garden/matrix.json"), "utf8") };
        live = v2();
        currentListing = { ...listing, version: "1.1.0" };
        let servedBeforeCommit = "";
        appRegistry!.register = async (_app, beforeCommit) => {
          await beforeCommit?.();
          servedBeforeCommit = await readFile(join(homePath, "apps/garden/index.html"), "utf8");
          throw new Error("commit failed: connection lost");
        };
        // The database answers afterwards: this registration's commit marker is not there.
        appRegistry!.hasCommit = async () => false;
        expect((await update(app)).status).toBe(503);
        expect(servedBeforeCommit).toBe("<html>v2</html>");
        expect(await readFile(join(homePath, "apps/garden/index.html"), "utf8")).toBe("<html>Garden</html>");
        expect(await readFile(join(homePath, "apps/garden/matrix.json"), "utf8")).toBe(previous.manifest);
        expect(await readFile(record, "utf8")).toBe(previous.record);
        expect(await gardenGrant()).toEqual(previous.grant);
        expect(await readdir(join(homePath, "apps"))).toEqual(["garden"]);
        expect(await readdir(join(homePath, "data/store-staging/installs"))).toEqual([]);
        await expect(readdir(join(homePath, "data/store-staging/checkpoints"))).resolves.toEqual([]);
      });

      it("a first install whose tables do not commit leaves no app, grant or record", async () => {
        appRegistry!.register = async (_app, beforeCommit) => { await beforeCommit?.(); throw new Error("commit failed"); };
        let visibleBeforeCommit: string[] = [];
        appRegistry!.register = async (_app, beforeCommit) => {
          await beforeCommit?.();
          visibleBeforeCommit = await readdir(join(homePath, "apps"));
          throw new Error("commit failed");
        };
        appRegistry!.hasCommit = async () => false;
        expect(await install(build(signed(WITH_TABLES)))).toMatchObject({ state: "failed", launchPath: null });
        expect(visibleBeforeCommit).toEqual(["garden"]);
        expect(await readdir(join(homePath, "apps"))).toEqual([]);
        expect(Object.keys(JSON.parse(await readFile(join(homePath, "system/app-capabilities.json"), "utf8")).apps)).toEqual(["my-crm"]);
        await expect(readFile(join(homePath, "data/store-installs/garden.json"))).rejects.toMatchObject({ code: "ENOENT" });
        expect(await readdir(join(homePath, "data/store-staging/installs"))).toEqual([]);
      });

      it("a registry that does not run the publication inside its transaction installs nothing", async () => {
        appRegistry!.register = async () => undefined;
        expect(await install(build(signed(WITH_TABLES)))).toMatchObject({ state: "failed", launchPath: null });
        expect(await readdir(homePath)).not.toContain("apps");
      });
    });
  });

  /**
   * Outcome: an install whose app was published, and whose database commit could not be confirmed
   * right then, ends as what really happened: "installed" (and counted for the listing) when the
   * commit is confirmed, "didn't install" when it is not. Fault (ENG-764 Codex r7 new P1-4): the
   * installer kept its checkpoint, but the job was saved as failed / publish_failed at once. A
   * later start confirmed the commit and kept the app, while the job stayed failed for good and
   * the install was never reported.
   */
  describe("an install whose commit result is not known yet (Codex r7 new P1-4)", () => {
    const start = async (app: Hono) => {
      const plan = StoreInstallPlanSchema.parse(await (await post(app, "/api/store/installs/plan", { listingId: LISTING_ID })).json());
      return StoreInstallJobSchema.parse(await (await post(app, "/api/store/installs", { type: "start", planId: plan.planId, planRevision: 1, skipped: [] })).json());
    };
    const readJob = async (app: Hono, id: string) => StoreInstallJobSchema.parse(await (await app.request(`/api/store/installs/${id}`)).json());
    const waitFor = async (app: Hono, id: string, state: StoreInstallJob["state"]) => {
      for (let i = 0; i < 300; i += 1) {
        const job = await readJob(app, id);
        if (job.state === state) return job;
        await new Promise(r => setTimeout(r, 10));
      }
      throw new Error(`install never reached ${state}: ${JSON.stringify(await readJob(app, id))}`);
    };
    const savedJob = async (id: string) => (JSON.parse(await readFile(join(homePath, "data/store-staging/jobs/state.json"), "utf8")) as { job: StoreInstallJob }[]).find(entry => entry.job.id === id)?.job;
    const checkpoints = async () => readdir(join(homePath, "data/store-staging/checkpoints")).catch((error: NodeJS.ErrnoException) => { if (error.code === "ENOENT") return []; throw error; });
    /**
     * PostgreSQL finishes the registration and the acknowledgement is lost with the connection.
     * `answer.committed` is what the database says when it is asked afterwards (null: unreachable).
     */
    function lostAcknowledgement(answer: { committed: boolean | null }): NonNullable<typeof appRegistry> {
      return {
        register: async (app, beforeCommit) => { await beforeCommit?.(); throw new Error("Connection terminated unexpectedly"); },
        hasCommit: async () => { if (answer.committed === null) throw new Error("connect ECONNREFUSED 10.0.0.5:5432"); return answer.committed; },
      };
    }
    /** Starts the install and leaves it where the app is published and nobody can say whether it committed. */
    async function publishedWithoutAnAnswer(answer: { committed: boolean | null }) {
      appRegistry = lostAcknowledgement(answer);
      const app = build(signed(WITH_TABLES), undefined, { retryMs: 20, shutdownMs: 50 });
      const { id } = await start(app);
      await vi.waitFor(async () => expect(await checkpoints()).toEqual(["garden.json"]));
      await new Promise(r => setTimeout(r, 100));
      // Not a failure: the app is there, and the job says it is still being published.
      expect(await readJob(app, id)).toMatchObject({ state: "publishing", errorCode: null, failedStep: null });
      expect(await savedJob(id)).toMatchObject({ state: "publishing", errorCode: null });
      expect(await readdir(join(homePath, "apps"))).toEqual(["garden"]);
      expect(installReports).toEqual([]);
      return { app, id };
    }
    beforeEach(() => { vi.spyOn(console, "warn").mockImplementation(() => undefined); });
    afterEach(() => { vi.restoreAllMocks(); });

    it("stays in publication while the database cannot answer, then is installed and reported once the commit is confirmed", async () => {
      const answer: { committed: boolean | null } = { committed: null };
      const { app, id } = await publishedWithoutAnAnswer(answer);
      answer.committed = true;
      expect(await waitFor(app, id, "installed")).toMatchObject({ launchPath: "apps/garden", errorCode: null, failedStep: null, stepsDone: 5 });
      expect(await savedJob(id)).toMatchObject({ state: "installed", launchPath: "apps/garden" });
      expect(await checkpoints()).toEqual([]);
      await vi.waitFor(() => expect(installReports).toEqual([`installed ${LISTING_ID}`]));
    });

    it("is settled at the next start from the checkpoint's outcome: installed, and reported", async () => {
      const answer: { committed: boolean | null } = { committed: null };
      const { id } = await publishedWithoutAnAnswer(answer);
      await runtime.close();
      expect(await savedJob(id)).toMatchObject({ state: "publishing", errorCode: null });
      // The next gateway finds the commit marker: the app stays, and the job says so.
      answer.committed = true;
      appRegistry = lostAcknowledgement(answer);
      const restarted = build(signed(WITH_TABLES), undefined, { retryMs: 20, shutdownMs: 50 });
      expect(await waitFor(restarted, id, "installed")).toMatchObject({ launchPath: "apps/garden", errorCode: null, stepsDone: 5 });
      expect(await checkpoints()).toEqual([]);
      await vi.waitFor(() => expect(installReports).toEqual([`installed ${LISTING_ID}`]));
    });

    it("a next start that still cannot ask the database neither fails the job nor runs the install again", async () => {
      const answer: { committed: boolean | null } = { committed: null };
      const { id } = await publishedWithoutAnAnswer(answer);
      await runtime.close();
      appRegistry = lostAcknowledgement(answer);
      const artifact = vi.fn(() => signed(WITH_TABLES));
      const restarted = build(artifact, undefined, { retryMs: 20, shutdownMs: 50 });
      await runtime.ready;
      await new Promise(r => setTimeout(r, 150));
      expect(await readJob(restarted, id)).toMatchObject({ state: "publishing", errorCode: null });
      expect(artifact).not.toHaveBeenCalled();
      expect(await checkpoints()).toEqual(["garden.json"]);
      answer.committed = true;
      expect(await waitFor(restarted, id, "installed")).toMatchObject({ launchPath: "apps/garden" });
    });

    it("is failed, with the app taken back and nothing reported, when the database says it never committed", async () => {
      const answer: { committed: boolean | null } = { committed: null };
      const { app, id } = await publishedWithoutAnAnswer(answer);
      answer.committed = false;
      expect(await waitFor(app, id, "failed")).toMatchObject({ errorCode: "publish_failed", failedStep: 4, launchPath: null });
      expect(await readdir(join(homePath, "apps"))).toEqual([]);
      expect(await checkpoints()).toEqual([]);
      expect(await gardenGrant()).toBeUndefined();
      expect(installReports).toEqual([]);
    });
  });

  it("My apps shows when an explicit grant no longer covers every declared action", async () => {
    const capabilities = [{ id: "google_calendar", name: "Google Calendar", optional: false, actions: ["list_events", "create_event"] }];
    const app = build(signed(GOOD, { capabilities }));
    currentListing = { ...listing, worksWith: capabilities };
    expect((await install(app)).state).toBe("installed");
    const mine = async () => StoreInstalledPageSchema.parse(await (await app.request("/api/store/installed")).json()).items[0];
    expect(await mine()).toMatchObject({ integrationGrants: [{ id: "google_calendar", granted: true }] });
    await writeFile(join(homePath, "system/app-capabilities.json"), JSON.stringify({
      apps: { garden: { services: { google_calendar: ["list_events"] } } },
    }));
    expect(await mine()).toMatchObject({
      worksWith: capabilities,
      integrationGrants: [{ id: "google_calendar", granted: false }],
    });
  });

  it("My apps shows a community app's declared integrations, skipped ones included (Codex P1)", async () => {
    let live = signed(GOOD);
    const app = build(() => live);
    expect((await install(app, ["gmail"])).state).toBe("installed");
    const mine = async () => StoreInstalledPageSchema.parse(await (await app.request("/api/store/installed")).json()).items[0]!;
    // Everything the signed artifact declared, so the chips and the Limited badge have something
    // to work with; what was granted (the calendar only) is in the capability policy.
    expect((await mine()).worksWith).toEqual([
      { id: "google_calendar", name: "Google Calendar", optional: false, actions: ["list_events"] },
      { id: "gmail", name: "Gmail", optional: true, actions: ["send_email"] },
    ]);
    expect(await gardenGrant()).toEqual({ services: { google_calendar: ["list_events"] } });
    // An update shows what the new version declares.
    live = { ...signed({ ...GOOD, "index.html": "<html>v2</html>" }, { capabilities: [{ id: "google_calendar", name: "Google Calendar", optional: false, actions: ["list_events"] }] }, privateKey, "abababab-2222-4333-8444-555555555555"), version: "1.1.0" };
    currentListing = { ...listing, version: "1.1.0", worksWith: live.capabilities };
    expect((await post(app, "/api/store/installed/garden/update", { type: "update", allowNewAccess: false })).status).toBe(200);
    expect((await mine()).worksWith).toEqual(live.capabilities);
    // An install recorded before declared access was kept shows what it was granted.
    const recordPath = join(homePath, "data/store-installs/garden.json");
    const { declared: _declared, ...older } = JSON.parse(await readFile(recordPath, "utf8")) as Record<string, unknown>;
    await writeFile(recordPath, JSON.stringify(older));
    expect((await mine()).worksWith).toEqual(live.capabilities);
    // No readable record: the app is still listed, with no integrations to show.
    await writeFile(recordPath, "{ not json");
    expect(await mine()).toMatchObject({ slug: "garden", worksWith: [] });
  });

  it("tells the platform when an app is uninstalled and when an Undo brings it back, in order (Codex P1)", async () => {
    const app = build(signed(GOOD));
    expect((await install(app)).state).toBe("installed");
    const removed = await (await app.request("/api/store/installed/garden", { method: "DELETE", headers: { "content-type": "application/json" }, body: JSON.stringify({ type: "uninstall", data: "keep" }) })).json() as { undo: { trashPath: string; entryId: string } };
    expect((await post(app, "/api/store/installed/garden/restore", { type: "restore", trashPath: removed.undo.trashPath, entryId: removed.undo.entryId })).status).toBe(200);
    for (let i = 0; i < 50 && installReports.length < 3; i += 1) await new Promise(r => setTimeout(r, 10));
    // The platform decides who may rate from these: uninstalled ends it, the Undo restores it.
    expect(installReports).toEqual([`installed ${LISTING_ID}`, `uninstalled ${LISTING_ID}`, `installed ${LISTING_ID}`]);
  });

  it("retries rating eligibility reports after a platform outage and gateway restart, in order", async () => {
    const artifact = signed(GOOD);
    const app = build(artifact);
    expect((await install(app)).state).toBe("installed");
    const initial = `installed ${LISTING_ID}`;
    const removed = `uninstalled ${LISTING_ID}`;
    await vi.waitFor(() => expect(installReports).toEqual([initial]));
    reportsOffline = true;
    const response = await app.request("/api/store/installed/garden", {
      method: "DELETE", headers: { "content-type": "application/json" }, body: JSON.stringify({ type: "uninstall", data: "keep" }),
    });
    const { undo } = await response.json() as { undo: { trashPath: string; entryId: string } };
    expect(response.status).toBe(200);
    await vi.waitFor(() => expect(reportAttempts).toContain(removed));
    expect((await post(app, "/api/store/installed/garden/restore", { type: "restore", trashPath: undo.trashPath, entryId: undo.entryId })).status).toBe(200);
    await runtime.close();
    expect(installReports).toEqual([initial]);
    expect(reportAttempts).not.toEqual([initial, removed, initial]);

    reportsOffline = false;
    build(artifact);
    await vi.waitFor(() => expect(installReports).toEqual([initial, removed, initial]), { timeout: 3500 });
  });

  describe("an install the gateway stopped in the middle of is put back at the next start (Codex P1)", () => {
    const keyring = new Map([["test-key", PEM]]);
    const checkpoints = async (home = homePath) => readdir(join(home, "data/store-staging/checkpoints")).catch((error: NodeJS.ErrnoException) => { if (error.code === "ENOENT") return []; throw error; });
    /** The home exactly as a gateway that stopped at this moment would leave it. */
    const stopHere = (name: string) => { const copy = join(root, name); cpSync(homePath, copy, { recursive: true }); return copy; };
    /** A new gateway process on that home; its start-up reconcile has finished. */
    const restart = async (home: string) => { homePath = home; const app = build(signed(GOOD)); await runtime.ready; return app; };
    const grants = async (home: string) => (JSON.parse(await readFile(join(home, "system/app-capabilities.json"), "utf8")) as { apps: Record<string, unknown> }).apps;

    it("an update interrupted after the old app moved to Trash gets the old app, its grant and its record back", async () => {
      expect((await install(build(signed(GOOD)))).state).toBe("installed");
      const home = homePath;
      const recordBefore = await readFile(join(home, "data/store-installs/garden.json"), "utf8");
      const grantsBefore = await grants(home);
      const next = { ...signed({ ...GOOD, "index.html": "<html>v2</html>" }, { capabilities: [] }, privateKey, "dddddddd-2222-4333-8444-555555555555"), version: "1.1.0" };
      const { files, manifest } = verifySignedArtifact(next, keyring);
      const move = replaceWithTrash(home, "garden");
      const stops: string[] = [];
      await installCommunityApp({
        homePath: home, signed: next, files, manifest, skipped: [], jobId: "update-garden-1",
        // Stop 1: the old app is in Trash; where it went is not saved yet.
        replaceExisting: async target => { const replaced = await move(target); stops.push(stopHere("stopped-after-move")); return replaced; },
        // Stop 2: the new grant is written too. Stop 3: the new record as well; only the publish is missing.
        onProgress: step => { if (step === "grants") stops.push(stopHere("stopped-after-grant"), stopHere("stopped-after-record")); },
      });
      // The record exactly as the update wrote it: the rollback undoes that record and no other.
      await writeFile(join(stops[2]!, "data/store-installs/garden.json"), await readFile(join(home, "data/store-installs/garden.json"), "utf8"));
      // The update itself finished: the new version is published and no checkpoint is left.
      expect(await readFile(join(home, "apps/garden/index.html"), "utf8")).toBe("<html>v2</html>");
      expect(await checkpoints(home)).toEqual([]);

      for (const stopped of stops) {
        expect(await readdir(join(stopped, "apps")), stopped).toEqual([]);
        expect(await checkpoints(stopped), stopped).toEqual(["garden.json"]);
        const app = await restart(stopped);
        expect(await readFile(join(stopped, "apps/garden/index.html"), "utf8"), stopped).toBe("<html>Garden</html>");
        expect(await readFile(join(stopped, "data/store-installs/garden.json"), "utf8"), stopped).toBe(recordBefore);
        expect(await grants(stopped), stopped).toEqual(grantsBefore);
        expect(await checkpoints(stopped), stopped).toEqual([]);
        // The restored app is the verified v1 install again: listed, not edited, and it can update.
        expect(StoreInstalledPageSchema.parse(await (await app.request("/api/store/installed")).json()).items.map(i => i.version)).toEqual(["1.0.0"]);
        // A second start finds nothing to do.
        await restart(stopped);
        expect(await readFile(join(stopped, "apps/garden/index.html"), "utf8"), stopped).toBe("<html>Garden</html>");
      }
    });

    it("a first install interrupted before its publish leaves no grant and no record behind", async () => {
      const home = homePath;
      const artifact = signed(GOOD);
      const { files, manifest } = verifySignedArtifact(artifact, keyring);
      let stopped = "";
      await installCommunityApp({ homePath: home, signed: artifact, files, manifest, skipped: [], jobId: "11111111-1111-4111-8111-111111111111", onProgress: step => { if (step === "grants") stopped = stopHere("stopped-first-install"); } });
      expect(Object.keys(await grants(stopped))).toEqual(["my-crm", "garden"]);
      await restart(stopped);
      expect(Object.keys(await grants(stopped))).toEqual(["my-crm"]);
      expect(await readdir(stopped)).not.toContain("apps");
      await expect(readFile(join(stopped, "data/store-installs/garden.json"), "utf8")).rejects.toMatchObject({ code: "ENOENT" });
      expect(await checkpoints(stopped)).toEqual([]);
      // Nothing holds the slug: the listing installs.
      expect((await install(await restart(stopped))).state).toBe("installed");
    });

    it("when the Trash no longer has the old app, the start-up still puts the grant and record back and moves on", async () => {
      expect((await install(build(signed(GOOD)))).state).toBe("installed");
      const home = homePath;
      const recordBefore = await readFile(join(home, "data/store-installs/garden.json"), "utf8");
      const next = { ...signed({ ...GOOD, "index.html": "<html>v2</html>" }, { capabilities: [] }, privateKey, "eeeeeeee-2222-4333-8444-555555555555"), version: "1.1.0" };
      const { files, manifest } = verifySignedArtifact(next, keyring);
      let stopped = "";
      await installCommunityApp({ homePath: home, signed: next, files, manifest, skipped: [], jobId: "update-garden-2", replaceExisting: replaceWithTrash(home, "garden"), onProgress: step => { if (step === "grants") stopped = stopHere("stopped-trash-emptied"); } });
      await trashEmpty(stopped);
      await restart(stopped);
      expect(await readdir(join(stopped, "apps"))).toEqual([]);
      expect(await readFile(join(stopped, "data/store-installs/garden.json"), "utf8")).toBe(recordBefore);
      expect((await grants(stopped)).garden).toEqual({ services: { google_calendar: ["list_events"], gmail: ["send_email"] } });
      expect(await checkpoints(stopped)).toEqual([]);
    });

    it("a refused or rolled-back update leaves no checkpoint; a rollback that could not finish keeps it for the next start", async () => {
      expect((await install(build(signed(GOOD)))).state).toBe("installed");
      const home = homePath;
      const policy = join(home, "system/app-capabilities.json");
      const next = { ...signed({ ...GOOD, "index.html": "<html>v2</html>" }, {}, privateKey, "ffffffff-2222-4333-8444-555555555555"), version: "1.1.0" };
      const { files, manifest } = verifySignedArtifact(next, keyring);
      const update = (jobId: string, replaceExisting: Parameters<typeof installCommunityApp>[0]["replaceExisting"]) => installCommunityApp({ homePath: home, signed: next, files, manifest, skipped: [], jobId, replaceExisting });
      // The replacement refuses (the owner edited the app): nothing moved, nothing to remember.
      await expect(update("update-garden-3", async () => { throw new StoreError("conflict"); })).rejects.toMatchObject({ code: "conflict" });
      expect(await checkpoints(home)).toEqual([]);
      // The policy breaks right after the old app moved: the app comes back, the grant cannot be confirmed.
      const move = replaceWithTrash(home, "garden");
      await expect(update("update-garden-4", async target => { const replaced = await move(target); await writeFile(policy, "{ not json"); return replaced; })).rejects.toMatchObject({ code: "unavailable" });
      expect(await readFile(join(home, "apps/garden/index.html"), "utf8")).toBe("<html>Garden</html>");
      expect(await checkpoints(home)).toEqual(["garden.json"]);
      // The owner repairs the file without garden's entry. The next start finishes the rollback,
      // and the entry stays as the owner left it: an entry that is neither the update's nor the
      // previous one was set since, and a removed one is a revocation (Codex r9, r8 P0-3).
      await writeFile(policy, JSON.stringify({ apps: {} }));
      await restart(home);
      expect((await grants(home)).garden).toBeUndefined();
      expect(await checkpoints(home)).toEqual([]);
    });
  });

  it("an artifact with a nested matrix.json is refused, so no second app slips in (Greptile #4109)", async () => {
    const app = build(signed({ ...GOOD, "extra/matrix.json": JSON.stringify({ name: "Extra", slug: "extra", runtime: "static", runtimeVersion: "^1.0.0", version: "1.0.0", listingTrust: "first_party" }), "extra/index.html": "<html>extra</html>" }));
    const job = await install(app);
    expect(job).toMatchObject({ state: "failed", errorCode: "verify_failed" });
    expect(await readdir(homePath)).not.toContain("apps");
  });
});
