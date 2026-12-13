import { createHash, generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { z } from "zod/v4";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StoreInstallJobSchema, StoreInstallPlanSchema, StoreInstalledPageSchema, StoreUpdateSchema, StoreUpdatesPageSchema, storeSignaturePayload, type StoreInstallJob, type StoreListing, type StoreSignedArtifact } from "../../../packages/contracts/src/store/index.js";
import { markAuthContextReady, setPlatformVerifiedPrincipal } from "../../../packages/gateway/src/request-principal.js";
import { installCommunityApp, reconcileInterruptedInstalls, replaceWithTrash, StoreCommitPendingError, type StoreAppRegistry } from "../../../packages/gateway/src/store/community-installer.js";
import { createStorePlatformClient } from "../../../packages/gateway/src/store/platform-client.js";
import { registerStoreRoutes, type StoreRuntime } from "../../../packages/gateway/src/store/routes.js";

/**
 * An app with tables is published inside the transaction that creates them. When the owner
 * database does not say whether that transaction committed, the app stays visible and its
 * checkpoint waits for the answer ("a pending publication"). These tests are about what the owner
 * and the gateway can do to that app in the meantime.
 */
const { privateKey, publicKey } = generateKeyPairSync("ed25519");
const PEM = publicKey.export({ type: "spki", format: "pem" }).toString();
const LISTING_ID = "abc123:garden";
const V1 = "11111111-2222-4333-8444-555555555555";
const V2 = "22222222-2222-4333-8444-555555555555";
const CALENDAR = { id: "google_calendar", name: "Google Calendar", optional: false, actions: ["list_events", "create_event"] };
const MANIFEST = { name: "Garden", slug: "garden", runtime: "vite", runtimeVersion: "^1.0.0", version: "0.0.1", build: { command: "vite build", output: "dist" }, storage: { tables: { plants: { columns: { name: "text" } } } } };
const FILES = { "index.html": "<html>Garden</html>", "dist/index.html": "<html>built</html>", "matrix.json": JSON.stringify(MANIFEST) };

let root: string, homePath: string;
let runtime: StoreRuntime | undefined;
/** What the owner database says when it is asked whether the publication committed (null: unreachable). */
let answer: { committed: boolean | null };
let installReports: string[];
let artifactRequests: number;
let installSwitch: boolean;
/** The release the platform serves as the listing's artifact. */
let served: { versionId: string; version: string };
/** What the platform answers an update check: the live release, no entry (not live any more), or a failure. */
let catalog: "live" | "delisted" | "down";
/** Runs before the platform answers a question about the install switch (a slow platform). */
let beforeSwitchAnswer: (() => Promise<void>) | undefined;

beforeEach(async () => {
  catalog = "live";
  beforeSwitchAnswer = undefined;
  served = { versionId: V1, version: "1.0.0" };
  root = await mkdtemp(join(await realpath(tmpdir()), "matrix-store-pending-"));
  homePath = join(root, "home");
  await mkdir(homePath);
  answer = { committed: null };
  installReports = [];
  artifactRequests = 0;
  installSwitch = true;
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});
afterEach(async () => { vi.restoreAllMocks(); await runtime?.close(); runtime = undefined; await rm(root, { recursive: true, force: true }); });

/** PostgreSQL finishes the registration and the acknowledgement is lost with the connection. */
function lostAcknowledgement(): StoreAppRegistry {
  return {
    register: async (_app, beforeCommit) => { await beforeCommit?.(); throw new Error("Connection terminated unexpectedly"); },
    hasCommit: async () => { if (answer.committed === null) throw new Error("connect ECONNREFUSED 10.0.0.5:5432"); return answer.committed; },
  };
}
/** A registry whose transaction commits. */
const committing: StoreAppRegistry = { register: async (_app, beforeCommit) => { await beforeCommit?.(); } };

function signedArtifact(): StoreSignedArtifact {
  const bytes = Buffer.from(JSON.stringify({ format: "matrix-store-artifact/1", files: Object.entries(FILES).map(([path, text]) => ({ path, base64: Buffer.from(text).toString("base64") })) }));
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

/**
 * One gateway process: the real Store routes, job runner and platform client over scripted
 * platform answers. `retryMs` is the first wait before a job that waits for its commit result
 * asks the database again.
 */
function gateway(retryMs = 20): Hono {
  const app = new Hono();
  app.use("*", async (c, next) => { markAuthContextReady(c); setPlatformVerifiedPrincipal(c, "owner"); await next(); });
  const platform = createStorePlatformClient({
    url: "http://platform.test", machine: { token: "t", handle: "maya" },
    fetchImpl: async (url, init) => {
      const path = decodeURIComponent(new URL(String(url)).pathname);
      if (path.endsWith("/store/switches")) { await beforeSwitchAnswer?.(); return Response.json({ install: installSwitch, publish: true }); }
      if (path.endsWith("/artifact")) { artifactRequests += 1; return Response.json(signedArtifact()); }
      if (path === `/api/store/v2/listings/${LISTING_ID}`) return Response.json(listing);
      if (path.endsWith("/store/listings/lookup")) {
        if (catalog === "down") return Response.json({ error: "unavailable" }, { status: 503 });
        return Response.json({ items: catalog === "delisted" ? [] : [{ id: LISTING_ID, version: served.version, worksWith: [CALENDAR] }] });
      }
      if (path.endsWith("/store/installs")) { installReports.push("installed"); return Response.json({ recorded: true }); }
      if (init?.method === "DELETE" && path.endsWith("/install")) { installReports.push("uninstalled"); return Response.json({ removed: true }); }
      if (path.endsWith("/store/orgs")) return Response.json({ items: [] });
      return Response.json({ items: [], nextCursor: null, asOf: new Date().toISOString(), stale: false });
    },
  });
  runtime = registerStoreRoutes(app, {
    installJobTiming: { retryMs, shutdownMs: 50 }, homePath, ownerIds: ["owner"], platform, appRegistry: lostAcknowledgement(),
    env: { MATRIX_FLAGS: "all", NODE_ENV: "production", MATRIX_STORE_PUBLIC_KEYS: JSON.stringify({ "test-key": PEM }) } as NodeJS.ProcessEnv,
    computer: { name: "Test", version: "2026.12.1" }, gallery: { list: async () => [], install: async () => { throw new Error("unused"); } },
  });
  return app;
}
/**
 * A first background retry far past any test, for tests whose own request asks for the decision.
 * The background retry holds the app while it decides, and a request that arrives right then is
 * `busy` (429) by design, so with a short retry those tests failed whenever the two met.
 */
const OWN_REQUEST_DECIDES = 60_000;
const post = (app: Hono, path: string, body: unknown) => app.request(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const uninstall = (app: Hono) => app.request("/api/store/installed/garden", { method: "DELETE", headers: { "content-type": "application/json" }, body: JSON.stringify({ type: "uninstall", data: "keep" }) });
const readJob = async (app: Hono, id: string) => StoreInstallJobSchema.parse(await (await app.request(`/api/store/installs/${id}`)).json());
async function waitFor(app: Hono, id: string, state: StoreInstallJob["state"]): Promise<StoreInstallJob> {
  for (let i = 0; i < 300; i += 1) {
    const job = await readJob(app, id);
    if (job.state === state) return job;
    await new Promise(r => setTimeout(r, 10));
  }
  throw new Error(`install never reached ${state}: ${JSON.stringify(await readJob(app, id))}`);
}
const JOBS = () => join(homePath, "data/store-staging/jobs/state.json");
const checkpointDir = (home = homePath) => join(home, "data/store-staging/checkpoints");
const checkpoints = (home = homePath) => readdir(checkpointDir(home)).catch((error: NodeJS.ErrnoException) => { if (error.code === "ENOENT") return [] as string[]; throw error; });
const apps = () => readdir(join(homePath, "apps")).catch((error: NodeJS.ErrnoException) => { if (error.code === "ENOENT") return [] as string[]; throw error; });
const POLICY = () => join(homePath, "system/app-capabilities.json");
const gardenGrant = async () => (JSON.parse(await readFile(POLICY(), "utf8")) as { apps: Record<string, { services: Record<string, string[]> }> }).apps.garden;
const RECORD = () => join(homePath, "data/store-installs/garden.json");

/** Starts the install through the routes and leaves it published, with nobody able to say whether it committed. */
async function publishedWithoutAnAnswer(retryMs?: number): Promise<{ app: Hono; id: string }> {
  const app = gateway(retryMs);
  const plan = StoreInstallPlanSchema.parse(await (await post(app, "/api/store/installs/plan", { listingId: LISTING_ID })).json());
  const { id } = StoreInstallJobSchema.parse(await (await post(app, "/api/store/installs", { type: "start", planId: plan.planId, planRevision: 1, skipped: [] })).json());
  await vi.waitFor(async () => expect(await checkpoints()).toEqual(["garden.json"]));
  await vi.waitFor(async () => expect((JSON.parse(await readFile(JOBS(), "utf8")) as { awaitingCommit?: boolean }[])[0]?.awaitingCommit).toBe(true));
  expect(await readJob(app, id)).toMatchObject({ state: "publishing", errorCode: null });
  expect(await apps()).toEqual(["garden"]);
  return { app, id };
}

/** The installer itself, without a job: one release of Garden with the calendar grant. */
function release(versionId: string, tables: StoreAppRegistry, update: boolean) {
  return installCommunityApp({
    homePath, jobId: randomUUID(), skipped: [], tables, commitLookupTimeoutMs: 50, manifest: MANIFEST,
    files: [{ path: "index.html", bytes: Buffer.from(versionId === V1 ? "<html>v1</html>" : "<html>v2</html>") }],
    signed: { listingId: LISTING_ID, versionId, version: versionId === V1 ? "1.0.0" : "1.1.0", slug: "garden", name: "Garden", capabilities: [CALENDAR] } as never,
    ...(update ? { replaceExisting: replaceWithTrash(homePath, "garden") } : {}),
  });
}

describe.skipIf(process.platform !== "linux")("a pending publication and the owner's own changes (ENG-764 Codex r8 P0-3)", () => {
  // Outcome: a capability decision the owner makes is never undone by an install's rollback.
  // Fault: the rollback of a publication that never committed put back the grant from before the
  // install, whatever the entry said by then, so a grant the owner had narrowed while the install
  // waited became the broad one again.
  it("a grant the owner narrowed while the update waited stays narrowed when the update is taken back", async () => {
    await release(V1, committing, false);
    expect(await gardenGrant()).toEqual({ services: { google_calendar: ["list_events", "create_event"] } });
    await expect(release(V2, lostAcknowledgement(), true)).rejects.toBeInstanceOf(StoreCommitPendingError);
    expect(await checkpoints()).toEqual(["garden.json"]);
    // The owner takes "create events" away in Settings while nobody knows whether v2 committed.
    await writeFile(POLICY(), JSON.stringify({ apps: { garden: { services: { google_calendar: ["list_events"] } } } }));

    expect(await reconcileInterruptedInstalls(homePath, { committed: async () => false, onlyAwaitingCommit: "garden" })).toEqual({ restored: ["garden"], cleared: [], pending: [] });
    // v1 is back, on the grant the owner chose, not the one from before the update.
    expect(await readFile(join(homePath, "apps/garden/index.html"), "utf8")).toBe("<html>v1</html>");
    expect(await gardenGrant()).toEqual({ services: { google_calendar: ["list_events"] } });
    expect(JSON.parse(await readFile(RECORD(), "utf8"))).toMatchObject({ versionId: V1 });
    expect(await checkpoints()).toEqual([]);
  });

  // Fault: the same rollback replaced the install record with the earlier one unconditionally,
  // so a record another change had rewritten since (an uninstall keeps the retired grant in it)
  // was lost with what it held.
  it("an install record that changed since the update wrote it is not replaced by the rollback", async () => {
    await release(V1, committing, false);
    await expect(release(V2, lostAcknowledgement(), true)).rejects.toBeInstanceOf(StoreCommitPendingError);
    const changed = JSON.stringify({ ...JSON.parse(await readFile(RECORD(), "utf8")) as object, retired: { entryId: randomUUID(), grant: null, createdRecord: false } });
    await writeFile(RECORD(), changed);

    await reconcileInterruptedInstalls(homePath, { committed: async () => false, onlyAwaitingCommit: "garden" });
    expect(await readFile(RECORD(), "utf8")).toBe(changed);
    expect(await checkpoints()).toEqual([]);
  });

  // Outcome: an uninstall and its Undo never race the decision about a publication.
  // Fault: both ran while the checkpoint waited, and the rollback that came later restored the
  // old grant and record over what the uninstall had retired.
  it("an uninstall is refused as busy while the publication waits, and works, reported in order, once it is decided", async () => {
    const { app, id } = await publishedWithoutAnAnswer();
    const refused = await uninstall(app);
    expect(refused.status).toBe(429);
    expect(await refused.json()).toEqual({ error: "busy" });
    expect(await apps()).toEqual(["garden"]);
    expect(await gardenGrant()).toEqual({ services: { google_calendar: ["list_events", "create_event"] } });
    expect(installReports).toEqual([]);

    answer.committed = true;
    await waitFor(app, id, "installed");
    await vi.waitFor(async () => expect((await uninstall(app)).status).toBe(200));
    expect(await apps()).toEqual([]);
    await vi.waitFor(() => expect(installReports).toEqual(["installed", "uninstalled"]));
  });

  // Outcome: the refusal lasts only as long as the database cannot answer.
  // Fault guarded: an uninstall that only ever answered busy until the job's next retry (up to a
  // minute away), or, for an update (which has no job), until the gateway restarts.
  it("an uninstall asks the database for the pending decision itself: it goes through as soon as the commit is confirmed", async () => {
    // The job's own retry is a minute away.
    const { app, id } = await publishedWithoutAnAnswer(60_000);
    expect((await uninstall(app)).status).toBe(429);
    answer.committed = true;
    expect((await uninstall(app)).status).toBe(200);
    // The install was settled and reported before the uninstall, not after it and not as a failure.
    expect(await readJob(app, id)).toMatchObject({ state: "installed", launchPath: "apps/garden" });
    await vi.waitFor(() => expect(installReports).toEqual(["installed", "uninstalled"]));
    expect(await checkpoints()).toEqual([]);
  });

  it("an update whose commit result is unknown (no job waits for it) is decided by the uninstall that needs the answer", async () => {
    await release(V1, committing, false);
    await expect(release(V2, lostAcknowledgement(), true)).rejects.toBeInstanceOf(StoreCommitPendingError);
    const app = gateway(OWN_REQUEST_DECIDES);
    await runtime!.ready;
    expect(await checkpoints()).toEqual(["garden.json"]);
    expect((await uninstall(app)).status).toBe(429);
    // The database says the update never committed: v1 comes back, and that is what is uninstalled.
    answer.committed = false;
    expect((await uninstall(app)).status).toBe(200);
    expect(await checkpoints()).toEqual([]);
    expect(await apps()).toEqual([]);
    expect(JSON.parse(await readFile(RECORD(), "utf8"))).toMatchObject({ versionId: V1 });
  });
});

describe.skipIf(process.platform !== "linux")("an update whose commit result is unknown, asked for again (ENG-764 Codex r9 P1-5)", () => {
  const update = (app: Hono) => post(app, "/api/store/installed/garden/update", { type: "update", allowNewAccess: false });
  const page = () => readFile(join(homePath, "apps/garden/index.html"), "utf8");
  /** v1 is installed; the update to v2 published its files and nobody can say whether its tables committed. */
  async function updatedWithoutAnAnswer(retryMs?: number): Promise<Hono> {
    await release(V1, committing, false);
    served = { versionId: V2, version: "1.1.0" };
    const app = gateway(retryMs);
    await runtime!.ready;
    const first = await update(app);
    expect(first.status).toBe(503);
    expect(await checkpoints()).toEqual(["garden.json"]);
    expect(await page()).toBe(FILES["index.html"]);
    return app;
  }

  // Outcome: "Updated" is only ever said about an update that will stay.
  // Fault: the retry found the new version in the install record and answered success through
  // the same-version shortcut, while recovery could still take that version back.
  it("the retry is busy while the database cannot say, and never a success", async () => {
    const app = await updatedWithoutAnAnswer();
    const retry = await update(app);
    expect(retry.status).toBe(429);
    expect(await retry.json()).toEqual({ error: "busy" });
    expect(await checkpoints()).toEqual(["garden.json"]);
  });

  it("the retry asks the database itself: success once the commit is confirmed", async () => {
    const app = await updatedWithoutAnAnswer(OWN_REQUEST_DECIDES);
    answer.committed = true;
    const retry = await update(app);
    expect(retry.status).toBe(200);
    expect(await retry.json()).toEqual({ version: "1.1.0" });
    expect(await checkpoints()).toEqual([]);
    expect(await page()).toBe(FILES["index.html"]);
  });

  it("when the database says it never committed, the retry is not a success for the version that was taken back", async () => {
    const app = await updatedWithoutAnAnswer(OWN_REQUEST_DECIDES);
    answer.committed = false;
    // The decision puts v1 back; the same request then runs the update again, whose tables do
    // not commit either (this database never does): a definite failure, with v1 in place.
    const retry = await update(app);
    expect(retry.status).toBe(503);
    expect(await page()).toBe("<html>v1</html>");
    expect(JSON.parse(await readFile(RECORD(), "utf8"))).toMatchObject({ versionId: V1 });
    expect(await checkpoints()).toEqual([]);
  });

  const updates = async (app: Hono) => StoreUpdatesPageSchema.parse(await (await app.request("/api/store/updates", { headers: { "x-matrix-store-client-shape": "2" } })).json());
  /** The update list as a client from before the mark reads it (strict, no `pending`). */
  const FirstUpdatesPageSchema = StoreUpdatesPageSchema.extend({ items: z.array(StoreUpdateSchema.omit({ pending: true }).strict()) });

  // Outcome: after My apps is reloaded, the owner still sees that an update is waiting, with the
  // row that carries its retry, until the computer knows how the update ended.
  // Fault (Codex r10 P2-1): the update check compared the version on disk (already the new one)
  // with the live release, found them equal and dropped the row: "up to date", while recovery
  // could still take that version back.
  it("stays in the list of updates, marked as waiting, until it is decided", async () => {
    const app = await updatedWithoutAnAnswer(OWN_REQUEST_DECIDES);
    expect(await updates(app)).toEqual({ items: [{ slug: "garden", name: "Garden Planner", fromVersion: "1.0.0", toVersion: "1.1.0", edited: false, newAccess: [], pending: true }] });
    // A client from before the mark (r10 P1-2 skew) gets the row as it read rows then.
    const first = await (await app.request("/api/store/updates")).json();
    expect(FirstUpdatesPageSchema.parse(first)).toEqual({ items: [{ slug: "garden", name: "Garden Planner", fromVersion: "1.0.0", toVersion: "1.1.0", edited: false, newAccess: [] }] });

    answer.committed = true;
    expect((await update(app)).status).toBe(200);
    expect(await updates(app)).toEqual({ items: [] });
  });

  // Outcome: the owner keeps seeing that an update is waiting when the catalog cannot be asked
  // about the app, or no longer lists it: the update already happened on this computer, and what
  // the catalog says now does not settle it.
  // Fault (Codex r11, round-10 P2-1 partial): the row was built from the catalog's answer, and an
  // app without one was skipped before its checkpoint was read.
  it.each([
    ["the catalog no longer lists the app", "delisted", {}],
    ["the catalog cannot be asked", "down", { unchecked: 1 }],
  ] as const)("stays in the list of updates when %s", async (_case, state, rest) => {
    const app = await updatedWithoutAnAnswer();
    catalog = state;

    expect(await updates(app)).toEqual({ items: [{ slug: "garden", name: "Garden Planner", fromVersion: "1.0.0", toVersion: "1.1.0", edited: false, newAccess: [], pending: true }], ...rest });
    // A client from before the mark gets what it got then: no row for an app the catalog did not answer for.
    expect(FirstUpdatesPageSchema.parse(await (await app.request("/api/store/updates")).json())).toEqual({ items: [], ...rest });

    // Decided: with no release to offer, there is no row any more.
    answer.committed = true;
    await vi.waitFor(async () => expect(await checkpoints()).toEqual([]), { timeout: 3000 });
    expect(await updates(app)).toEqual({ items: [], ...rest });
  });

  // Outcome: My apps reloaded in the middle of an update still shows that the update is going on.
  // Fault (Codex r12, round-10 P2-1 partial): rows were built from the apps found in the apps
  // folder. While the update waits for its last switch-and-org answer the previous app is in
  // Trash and the new one is not in place, so the app was not found and its row disappeared.
  it("stays in the list of updates while the previous app is in Trash and the new one is not in place yet", async () => {
    await release(V1, committing, false);
    served = { versionId: V2, version: "1.1.0" };
    const app = gateway();
    await runtime!.ready;
    // The platform is slow to answer the last question before the release is renamed into place.
    const waiting = Promise.withResolvers<void>();
    const answered = Promise.withResolvers<void>();
    beforeSwitchAnswer = async () => {
      if ((await apps()).includes("garden")) return;
      beforeSwitchAnswer = undefined;
      waiting.resolve();
      await answered.promise;
    };
    const updating = update(app);
    await waiting.promise;
    expect(await apps()).toEqual([]);

    try {
      expect(await updates(app)).toEqual({ items: [{ slug: "garden", name: "Garden", fromVersion: "1.0.0", toVersion: "1.1.0", edited: false, newAccess: [], pending: true }] });
      // A client from before the mark gets what it got then: the app is not in the folder, so no row.
      expect(FirstUpdatesPageSchema.parse(await (await app.request("/api/store/updates")).json())).toEqual({ items: [] });
    } finally {
      answered.resolve();
      await updating;
    }
    expect(await apps()).toEqual(["garden"]);
  });

  it("lists no update for a settled app the catalog no longer lists", async () => {
    await release(V1, committing, false);
    catalog = "delisted";
    const app = gateway();
    await runtime!.ready;
    expect(await updates(app)).toEqual({ items: [] });
  });

  // Outcome: an update nobody could decide is decided as soon as the owner database answers,
  // with no click and no restart.
  // Fault (Codex r10 P2-1): only install jobs were asked about again in the background. An
  // update has no job, so its checkpoint waited for another request for that app, or a restart.
  it("is asked about again in the background, and settled when the database answers", async () => {
    await updatedWithoutAnAnswer();
    await new Promise(r => setTimeout(r, 100));
    expect(await checkpoints()).toEqual(["garden.json"]);

    answer.committed = true;
    await vi.waitFor(async () => expect(await checkpoints()).toEqual([]), { timeout: 3000 });
    expect(await page()).toBe(FILES["index.html"]);
    expect(JSON.parse(await readFile(RECORD(), "utf8"))).toMatchObject({ versionId: V2 });
  });

  it("is asked about again after a restart too, and taken back when the database says it never committed", async () => {
    await updatedWithoutAnAnswer();
    await runtime!.close();
    const restarted = gateway();
    await runtime!.ready;
    expect(await updates(restarted)).toMatchObject({ items: [{ slug: "garden", pending: true }] });

    answer.committed = false;
    await vi.waitFor(async () => expect(await checkpoints()).toEqual([]), { timeout: 3000 });
    expect(await page()).toBe("<html>v1</html>");
    // v1 is installed and settled; the release is offered again as an ordinary update.
    expect(await updates(restarted)).toEqual({ items: [{ slug: "garden", name: "Garden", fromVersion: "1.0.0", toVersion: "1.1.0", edited: false, newAccess: [] }] });
  });
});

describe.skipIf(process.platform !== "linux")("a checkpoint that does not say what its install wrote (ENG-764 Codex r9, r8 P0-3 partial)", () => {
  /** The checkpoint as an earlier build left it: the same file, with nothing kept beside it. */
  const asAnEarlierBuildLeftIt = () => rm(join(homePath, "data/store-staging/checkpoint-writes/garden.json"));
  const policyApps = async () => (JSON.parse(await readFile(POLICY(), "utf8")) as { apps: Record<string, unknown> }).apps;

  // Outcome: the owner's capability decision outlives a rollback, whichever build wrote the checkpoint.
  // Fault: a checkpoint without the written grant and record had both put back unconditionally.
  it("a grant the owner narrowed stays narrowed, and the untouched record still goes back to the old version", async () => {
    await release(V1, committing, false);
    await expect(release(V2, lostAcknowledgement(), true)).rejects.toBeInstanceOf(StoreCommitPendingError);
    await asAnEarlierBuildLeftIt();
    await writeFile(POLICY(), JSON.stringify({ apps: { garden: { services: { google_calendar: ["list_events"] } } } }));

    expect(await reconcileInterruptedInstalls(homePath, { committed: async () => false })).toEqual({ restored: ["garden"], cleared: [], pending: [] });
    expect(await readFile(join(homePath, "apps/garden/index.html"), "utf8")).toBe("<html>v1</html>");
    expect(await gardenGrant()).toEqual({ services: { google_calendar: ["list_events"] } });
    expect(JSON.parse(await readFile(RECORD(), "utf8"))).toMatchObject({ versionId: V1 });
    expect(await checkpoints()).toEqual([]);
  });

  it("an install record rewritten since (an uninstall's retired grant) is not replaced", async () => {
    await release(V1, committing, false);
    await expect(release(V2, lostAcknowledgement(), true)).rejects.toBeInstanceOf(StoreCommitPendingError);
    await asAnEarlierBuildLeftIt();
    const changed = JSON.stringify({ ...JSON.parse(await readFile(RECORD(), "utf8")) as object, retired: { entryId: randomUUID(), grant: null, createdRecord: false } });
    await writeFile(RECORD(), changed);

    await reconcileInterruptedInstalls(homePath, { committed: async () => false });
    expect(await readFile(RECORD(), "utf8")).toBe(changed);
  });

  it("what the install wrote and nobody changed is still undone: a first install that never committed leaves no grant and no record", async () => {
    await expect(release(V1, lostAcknowledgement(), false)).rejects.toBeInstanceOf(StoreCommitPendingError);
    await asAnEarlierBuildLeftIt();
    expect(await gardenGrant()).toEqual({ services: { google_calendar: ["list_events", "create_event"] } });

    expect(await reconcileInterruptedInstalls(homePath, { committed: async () => false })).toEqual({ restored: [], cleared: ["garden"], pending: [] });
    expect(await apps()).toEqual([]);
    expect(await policyApps()).toEqual({});
    await expect(readFile(RECORD(), "utf8")).rejects.toMatchObject({ code: "ENOENT" });
  });

  // Fault: a rollback that put the old app back and then stopped was finished at the next start
  // by restoring the old grant whenever the app had no entry, so a grant the owner had revoked in
  // between came back.
  for (const build of ["this build", "an earlier build"] as const) {
    it(`a rollback that stopped after the old app was back does not restore a grant the owner revoked since (checkpoint of ${build})`, async () => {
      await release(V1, committing, false);
      const v1Record = await readFile(RECORD(), "utf8");
      await expect(release(V2, lostAcknowledgement(), true)).rejects.toBeInstanceOf(StoreCommitPendingError);
      const checkpoint = await readFile(join(checkpointDir(), "garden.json"), "utf8");
      const writes = await readFile(join(homePath, "data/store-staging/checkpoint-writes/garden.json"), "utf8");
      // The rollback: v2 leaves, v1 and its record are back. It stops before the checkpoint is removed.
      await reconcileInterruptedInstalls(homePath, { committed: async () => false });
      expect(await readFile(join(homePath, "apps/garden/index.html"), "utf8")).toBe("<html>v1</html>");
      await writeFile(join(checkpointDir(), "garden.json"), checkpoint);
      if (build === "this build") {
        await mkdir(join(homePath, "data/store-staging/checkpoint-writes"), { recursive: true });
        await writeFile(join(homePath, "data/store-staging/checkpoint-writes/garden.json"), writes);
      }
      // The owner revokes the app's access before the gateway starts again.
      await writeFile(POLICY(), JSON.stringify({ apps: {} }));

      expect(await reconcileInterruptedInstalls(homePath, { committed: async () => false })).toEqual({ restored: [], cleared: ["garden"], pending: [] });
      expect(await policyApps()).toEqual({});
      expect(await readFile(RECORD(), "utf8")).toBe(v1Record);
      expect(await checkpoints()).toEqual([]);
    });
  }
});

describe.skipIf(process.platform !== "linux")("a gateway that stops before it saved that the publication waits (ENG-764 Codex r8 P1-2)", () => {
  /** The saved job as a gateway leaves it when it exits right after the publication. */
  async function forgetThatItWaits(): Promise<void> {
    const saved = JSON.parse(await readFile(JOBS(), "utf8")) as Record<string, unknown>[];
    await writeFile(JOBS(), JSON.stringify(saved.map(({ awaitingCommit: _lost, ...entry }) => entry)));
  }

  // Outcome: an install whose app is published is never run a second time, and never ended, while
  // the database has not said whether it committed.
  // Fault: without the saved flag the next start read the checkpoint as "not installed" and put
  // the job back in the queue (it downloaded again and then failed), or ended it as paused.
  it("the next start waits for the database instead of running the install again, then reports it installed", async () => {
    const { id } = await publishedWithoutAnAnswer();
    await runtime!.close();
    await forgetThatItWaits();
    const before = artifactRequests;

    const restarted = gateway();
    await runtime!.ready;
    await new Promise(r => setTimeout(r, 150));
    expect(await readJob(restarted, id)).toMatchObject({ state: "publishing", errorCode: null });
    expect(artifactRequests).toBe(before);
    expect(await checkpoints()).toEqual(["garden.json"]);

    answer.committed = true;
    expect(await waitFor(restarted, id, "installed")).toMatchObject({ launchPath: "apps/garden", stepsDone: 5 });
    await vi.waitFor(() => expect(installReports).toEqual(["installed"]));
    expect(artifactRequests).toBe(before);
  });

  // Outcome: an install nobody could decide is still followed, and retried, however long the
  // owner database stays away.
  // Fault (Codex r9 P1-7): the start dropped every saved job older than 24 hours before it looked
  // at its state, so the job and its retry disappeared while the checkpoint stayed, and the Store
  // could then read the visible app as a finished install.
  it("a start more than a day later keeps the undecided job, and My apps says the app is not settled", async () => {
    const { id } = await publishedWithoutAnAnswer();
    await runtime!.close();
    const saved = JSON.parse(await readFile(JOBS(), "utf8")) as { job: { updatedAt: string } }[];
    for (const entry of saved) entry.job.updatedAt = new Date(Date.now() - 25 * 60 * 60_000).toISOString();
    await writeFile(JOBS(), JSON.stringify(saved));

    const restarted = gateway();
    await runtime!.ready;
    const status = await restarted.request(`/api/store/installs/${id}`);
    expect(status.status).toBe(200);
    expect(StoreInstallJobSchema.parse(await status.json())).toMatchObject({ state: "publishing", errorCode: null });
    const myApps = async () => StoreInstalledPageSchema.parse(await (await restarted.request("/api/store/installed", { headers: { "x-matrix-store-client-shape": "2" } })).json()).items.map(item => ({ slug: item.slug, pendingPublication: item.pendingPublication }));
    expect(await myApps()).toEqual([{ slug: "garden", pendingPublication: true }]);

    answer.committed = true;
    expect(await waitFor(restarted, id, "installed")).toMatchObject({ launchPath: "apps/garden" });
    expect(await myApps()).toEqual([{ slug: "garden", pendingPublication: undefined }]);
  });

  // Outcome: the same for a job an earlier gateway's watchdog saved as stalled while it was
  // publishing: the publication is still undecided, so the job is still someone's question.
  // Fault (Codex r10, r9 P1-7 partial): that job is "finished", so the day-old prune erased it
  // before the start looked at what is on the computer; and a start that did look left it failed
  // while its checkpoint still waited.
  it("a day-old job saved as stalled while it was publishing waits for the undecided publication, and is settled by it", async () => {
    const { id } = await publishedWithoutAnAnswer();
    await runtime!.close();
    const saved = JSON.parse(await readFile(JOBS(), "utf8")) as { job: StoreInstallJob; awaitingCommit?: boolean }[];
    for (const entry of saved) {
      delete entry.awaitingCommit;
      entry.job = { ...entry.job, state: "failed", errorCode: "stalled", failedStep: 4, stepsDone: 4, launchPath: null, updatedAt: new Date(Date.now() - 25 * 60 * 60_000).toISOString() };
    }
    await writeFile(JOBS(), JSON.stringify(saved));

    const restarted = gateway();
    await runtime!.ready;
    const status = await restarted.request(`/api/store/installs/${id}`);
    expect(status.status).toBe(200);
    expect(StoreInstallJobSchema.parse(await status.json())).toMatchObject({ state: "publishing", errorCode: null });

    answer.committed = true;
    expect(await waitFor(restarted, id, "installed")).toMatchObject({ launchPath: "apps/garden" });
    await vi.waitFor(() => expect(installReports).toEqual(["installed"]));
  });

  it("a finished job older than a day is still dropped at a start", async () => {
    const { app, id } = await publishedWithoutAnAnswer();
    answer.committed = true;
    await waitFor(app, id, "installed");
    await runtime!.close();
    const saved = JSON.parse(await readFile(JOBS(), "utf8")) as { job: { updatedAt: string } }[];
    for (const entry of saved) entry.job.updatedAt = new Date(Date.now() - 25 * 60 * 60_000).toISOString();
    await writeFile(JOBS(), JSON.stringify(saved));

    const restarted = gateway();
    await runtime!.ready;
    expect((await restarted.request(`/api/store/installs/${id}`)).status).toBe(404);
  });

  it("with installs switched off at the next start it still waits, and is failed only when the database says it never committed", async () => {
    const { id } = await publishedWithoutAnAnswer();
    await runtime!.close();
    await forgetThatItWaits();
    installSwitch = false;

    const restarted = gateway();
    await runtime!.ready;
    await new Promise(r => setTimeout(r, 150));
    expect(await readJob(restarted, id)).toMatchObject({ state: "publishing", errorCode: null });

    answer.committed = false;
    expect(await waitFor(restarted, id, "failed")).toMatchObject({ errorCode: "publish_failed", launchPath: null });
    expect(await apps()).toEqual([]);
    expect(await checkpoints()).toEqual([]);
    expect(installReports).toEqual([]);
  });
});

describe.skipIf(process.platform !== "linux")("deciding one app's publication while other installs run (ENG-764 Codex r8 P1-3)", () => {
  // Outcome: an install's checkpoint write is never broken by another app's recovery.
  // Fault: the live decision for one app listed every checkpoint, and the listing removed all
  // temporary files, including the one another app's install had written and not yet renamed.
  it("a running gateway leaves another app's half-written checkpoint alone; a start clears what a crash left", async () => {
    await expect(release(V1, lostAcknowledgement(), false)).rejects.toBeInstanceOf(StoreCommitPendingError);
    // Another app's install is between writing its checkpoint and renaming it.
    const halfWritten = `beds.json.${randomUUID()}.tmp`;
    await writeFile(join(checkpointDir(), halfWritten), "{}");

    expect(await reconcileInterruptedInstalls(homePath, { committed: async () => null, onlyAwaitingCommit: "garden" })).toEqual({ restored: [], cleared: [], pending: ["garden"] });
    expect(await checkpoints()).toEqual([halfWritten, "garden.json"].sort());
    expect(await reconcileInterruptedInstalls(homePath, { committed: async () => true, onlyAwaitingCommit: "garden" })).toEqual({ restored: [], cleared: ["garden"], pending: [] });
    expect(await checkpoints()).toEqual([halfWritten]);

    // At a start nothing is being written: the leftover goes.
    await reconcileInterruptedInstalls(homePath, { committed: null });
    expect(await checkpoints()).toEqual([]);
  });
});
