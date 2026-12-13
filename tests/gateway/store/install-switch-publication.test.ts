import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StoreInstallJobSchema, StoreInstallPlanSchema, storeSignaturePayload, type StoreInstallJob, type StoreListing, type StoreSignedArtifact } from "../../../packages/contracts/src/store/index.js";
import { markAuthContextReady, setPlatformVerifiedPrincipal } from "../../../packages/gateway/src/request-principal.js";
import type { StoreAppRegistry } from "../../../packages/gateway/src/store/community-installer.js";
import { createStorePlatformClient } from "../../../packages/gateway/src/store/platform-client.js";
import { registerStoreRoutes, type StoreRuntime } from "../../../packages/gateway/src/store/routes.js";

/**
 * Outcome: once installs are switched off for this owner, no community release becomes visible
 * on their computer, however far its install or update had got.
 * Fault (ENG-764 Codex r10 P1-4): the platform checks the switch when it serves the artifact; the
 * publication's last check asked for the org's approval only. A switch that turned off while the
 * release was staged or its tables migrated was followed by the publish.
 *
 * The real Store routes, job runner, installer and platform client; the platform's answers are
 * scripted.
 */
const { privateKey, publicKey } = generateKeyPairSync("ed25519");
const PEM = publicKey.export({ type: "spki", format: "pem" }).toString();
const LISTING_ID = "abc123:garden";
const V1 = "11111111-2222-4333-8444-555555555555";
const V2 = "22222222-2222-4333-8444-555555555555";
const CALENDAR = { id: "google_calendar", name: "Google Calendar", optional: false, actions: ["list_events"] };
const MANIFEST = { name: "Garden", slug: "garden", runtime: "vite", runtimeVersion: "^1.0.0", version: "0.0.1", build: { command: "vite build", output: "dist" }, storage: { tables: { plants: { columns: { name: "text" } } } } };

let root: string, homePath: string;
let runtime: StoreRuntime | undefined;
let installSwitch: boolean;
/** The platform switches installs off right after it served the artifact (the release is then staged and migrated). */
let pauseAfterDownload: boolean;
let served: { versionId: string; version: string };
let registrations: number;

beforeEach(async () => {
  root = await mkdtemp(join(await realpath(tmpdir()), "matrix-store-switch-publication-"));
  homePath = join(root, "home");
  await mkdir(homePath);
  installSwitch = true;
  pauseAfterDownload = false;
  served = { versionId: V1, version: "1.0.0" };
  registrations = 0;
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});
afterEach(async () => { vi.restoreAllMocks(); await runtime?.close(); runtime = undefined; await rm(root, { recursive: true, force: true }); });

/** An owner database whose transaction commits when the publication inside it succeeded. */
const tables: StoreAppRegistry = { register: async (_app, beforeCommit) => { registrations += 1; await beforeCommit?.(); } };

function signedArtifact(): StoreSignedArtifact {
  const files = { "index.html": `<html>${served.version}</html>`, "dist/index.html": "<html>built</html>", "matrix.json": JSON.stringify(MANIFEST) };
  const bytes = Buffer.from(JSON.stringify({ format: "matrix-store-artifact/1", files: Object.entries(files).map(([path, text]) => ({ path, base64: Buffer.from(text).toString("base64") })) }));
  const sha = createHash("sha256").update(bytes).digest("hex");
  return {
    listingId: LISTING_ID, versionId: served.versionId, version: served.version, slug: "garden", name: "Garden Planner", reviewState: "live", artifactSha256: sha,
    signature: sign(null, Buffer.from(storeSignaturePayload({ listingId: LISTING_ID, versionId: served.versionId, artifactSha256: sha, reviewState: "live" })), privateKey).toString("base64url"),
    signingKeyId: "test-key", capabilities: [CALENDAR], artifactBase64: bytes.toString("base64"),
  };
}
const listing: StoreListing = {
  id: LISTING_ID, slug: "garden", kind: "app", name: "Garden Planner", tagline: "Plan your garden", description: "Plan your garden.", category: "home-life",
  icon: { type: "system", slug: "app" }, creator: { kind: "person", name: "sam" }, firstParty: false, version: "1.0.0", rating: { average: 0, count: 0 }, installCount: 0,
  worksWith: [CALENDAR], highlights: [], publishedAt: "2026-12-08T00:00:00.000Z", updatedAt: "2026-12-08T00:00:00.000Z",
};

function gateway(): Hono {
  const app = new Hono();
  app.use("*", async (c, next) => { markAuthContextReady(c); setPlatformVerifiedPrincipal(c, "owner"); await next(); });
  const platform = createStorePlatformClient({
    url: "http://platform.test", machine: { token: "t", handle: "maya" },
    fetchImpl: async url => {
      const path = decodeURIComponent(new URL(String(url)).pathname);
      if (path.endsWith("/store/switches")) return Response.json({ install: installSwitch, publish: true });
      if (path.endsWith("/artifact")) {
        const artifact = signedArtifact();
        if (pauseAfterDownload) installSwitch = false;
        return Response.json(artifact);
      }
      if (path === `/api/store/v2/listings/${LISTING_ID}`) return Response.json(listing);
      if (path.endsWith("/store/installs")) return Response.json({ recorded: true });
      if (path.endsWith("/store/orgs")) return Response.json({ items: [] });
      return Response.json({ items: [], nextCursor: null, asOf: new Date().toISOString(), stale: false });
    },
  });
  runtime = registerStoreRoutes(app, {
    installJobTiming: { shutdownMs: 50 }, homePath, ownerIds: ["owner"], platform, appRegistry: tables,
    env: { MATRIX_FLAGS: "all", NODE_ENV: "production", MATRIX_STORE_PUBLIC_KEYS: JSON.stringify({ "test-key": PEM }) } as NodeJS.ProcessEnv,
    computer: { name: "Test", version: "2026.12.1" }, gallery: { list: async () => [], install: async () => { throw new Error("unused"); } },
  });
  return app;
}
const post = (app: Hono, path: string, body: unknown) => app.request(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
async function install(app: Hono): Promise<StoreInstallJob> {
  const plan = StoreInstallPlanSchema.parse(await (await post(app, "/api/store/installs/plan", { listingId: LISTING_ID })).json());
  const { id } = StoreInstallJobSchema.parse(await (await post(app, "/api/store/installs", { type: "start", planId: plan.planId, planRevision: 1, skipped: [] })).json());
  for (let i = 0; i < 300; i += 1) {
    const job = StoreInstallJobSchema.parse(await (await app.request(`/api/store/installs/${id}`)).json());
    if (job.state === "installed" || job.state === "failed") return job;
    await new Promise(r => setTimeout(r, 10));
  }
  throw new Error("install never finished");
}
const names = (path: string) => readdir(join(homePath, path)).catch((error: NodeJS.ErrnoException) => { if (error.code === "ENOENT") return [] as string[]; throw error; });
const text = (path: string) => readFile(join(homePath, path), "utf8");

describe.skipIf(process.platform !== "linux")("the install switch at a community release's publication (Codex r10 P1-4)", () => {
  it("an install whose switch turned off after the download publishes nothing, and says paused", async () => {
    const app = gateway();
    pauseAfterDownload = true;

    expect(await install(app)).toMatchObject({ state: "failed", errorCode: "paused", launchPath: null });

    // The tables' transaction was opened and rolled back with the refusal inside it.
    expect(registrations).toBe(1);
    expect(await names("apps")).toEqual([]);
    expect(await names("data/store-installs")).toEqual([]);
    expect(await names("system")).toEqual([]);
    expect(await names("data/store-staging/checkpoints")).toEqual([]);
    // The pause is known to the computer from then on: the next request is refused at the door.
    expect((await post(app, "/api/store/installs/plan", { listingId: LISTING_ID })).status).toBe(503);
  });

  it("an update whose switch turned off after the download keeps the installed version, its grant and its record", async () => {
    const app = gateway();
    expect(await install(app)).toMatchObject({ state: "installed" });
    const before = { page: await text("apps/garden/index.html"), record: await text("data/store-installs/garden.json"), policy: await text("system/app-capabilities.json") };
    served = { versionId: V2, version: "1.1.0" };
    pauseAfterDownload = true;

    const response = await post(app, "/api/store/installed/garden/update", { type: "update", allowNewAccess: false });

    expect({ status: response.status, body: await response.json() }).toEqual({ status: 503, body: { error: "paused" } });
    expect({ page: await text("apps/garden/index.html"), record: await text("data/store-installs/garden.json"), policy: await text("system/app-capabilities.json") }).toEqual(before);
    expect(await names("apps")).toEqual(["garden"]);
    expect(await names("data/store-staging/checkpoints")).toEqual([]);
  });

  it("with installs on throughout, the install and the update both publish", async () => {
    const app = gateway();
    expect(await install(app)).toMatchObject({ state: "installed", launchPath: "apps/garden" });
    served = { versionId: V2, version: "1.1.0" };
    const response = await post(app, "/api/store/installed/garden/update", { type: "update", allowNewAccess: false });
    expect({ status: response.status, body: await response.json() }).toEqual({ status: 200, body: { version: "1.1.0" } });
    expect(await text("apps/garden/index.html")).toBe("<html>1.1.0</html>");
  });
});
