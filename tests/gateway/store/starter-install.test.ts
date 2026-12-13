import { cpSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PrivateStage } from "../../../packages/gateway/src/app-gallery/filesystem.js";
import { randomUUID } from "node:crypto";
import { trashList, trashRestore } from "../../../packages/gateway/src/trash.js";
import { readAppCapabilityAccess } from "../../../packages/gateway/src/app-capabilities/policy.js";
import { StoreInstallJobSchema, StoreInstallPlanSchema, StoreUninstallResultSchema, type StoreInstallJob } from "../../../packages/contracts/src/store/index.js";
import { createTestPGlite } from "../../helpers/pglite-test-helper.js";
import { createAppDb, type AppDb } from "../../../packages/gateway/src/app-db.js";
import { createAppRegistry } from "../../../packages/gateway/src/app-db-registry.js";
import { createAppGalleryService, type AppGalleryService } from "../../../packages/gateway/src/app-gallery/service.js";
import { markAuthContextReady, setPlatformVerifiedPrincipal } from "../../../packages/gateway/src/request-principal.js";
import { createStoreInstallJobs, type StoreInstallJobs, type StoreInstallJobTiming } from "../../../packages/gateway/src/store/install-jobs.js";
import { createStoreInstallPlans } from "../../../packages/gateway/src/store/install-plan.js";
import { firstPartyListingFromGalleryApp } from "../../../packages/contracts/src/store/index.js";
import { installCommunityApp, ownerDatabaseHasStoreNamespace, reconcileInterruptedInstalls, type StoreNamespaceLookup } from "../../../packages/gateway/src/store/community-installer.js";
import { createFeatureGate, FLAG_SNAPSHOT_TTL_MS } from "../../../packages/gateway/src/public-api/feature-gate.js";
import { registerStoreRoutes, type StoreRouteOptions } from "../../../packages/gateway/src/store/routes.js";
import { createStorePlatformClient, type StorePlatformClient } from "../../../packages/gateway/src/store/platform-client.js";

const placeholder = "__MATRIX_APP_DEFINITION__";
const folio = { id: "folio", name: "Folio", collection: "personal", category: "Finance", description: "A ledger", tagline: "Your spending", icon: "wallet", accent: "forest", view: "finance", entity: "Expense", fields: [{ key: "amount", label: "Amount", kind: "money" }], services: [{ id: "gmail", name: "Gmail", actions: ["list_messages"] }], importGoal: "Extract receipts", highlights: ["Currency totals"] };
const notes = { ...folio, id: "notes", name: "Notes", services: [] };
let root: string, homePath: string, catalogPath: string, templatePath: string;
const closers: (() => Promise<void> | void)[] = [];

beforeEach(async () => {
  root = await mkdtemp(join(await realpath(tmpdir()), "matrix-store-starter-"));
  homePath = join(root, "home"); catalogPath = join(root, "catalog.json"); templatePath = join(root, "starter");
  await mkdir(homePath); await mkdir(join(templatePath, "dist"), { recursive: true }); await mkdir(join(templatePath, "src"));
  await writeFile(catalogPath, JSON.stringify({ version: 1, apps: [folio, notes] }));
  await writeFile(join(templatePath, "dist/index.html"), `<script type="application/json" id="matrix-app-definition">${placeholder}</script>`);
  await writeFile(join(templatePath, "index.html"), `<script>${placeholder}</script>`);
  await writeFile(join(templatePath, "src/definition.json"), "{}");
  await writeFile(join(templatePath, "package.json"), '{"scripts":{"build":"vite build"}}');
});
afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
  await rm(root, { recursive: true, force: true });
});

type AppTables = { register(app: { slug: string; name: string; tables: Record<string, never> }, beforeCommit?: () => Promise<void>): Promise<void> };
type BuildOptions = { gallery?: AppGalleryService; appRegistry?: AppTables | null; namespaceExists?: StoreNamespaceLookup; installJobTiming?: StoreInstallJobTiming; flags?: string; platform?: StorePlatformClient; env?: NodeJS.ProcessEnv; featureGate?: StoreRouteOptions["featureGate"] };

/** A platform whose only moving part is its switches answer: an answer, or null for an outage. */
function switchPlatform(answer: { current: { install: boolean; publish: boolean } | null }): StorePlatformClient {
  return createStorePlatformClient({
    url: "http://platform.test", machine: { token: "t", handle: "maya" },
    fetchImpl: async url => {
      const path = new URL(String(url)).pathname;
      if (path.endsWith("/store/switches")) return answer.current ? Response.json(answer.current) : Response.json({ error: "unavailable" }, { status: 503 });
      if (path.endsWith("/store/orgs")) return Response.json({ items: [] });
      return new Response(null, { status: 404 });
    },
  });
}

const realGallery = () => createAppGalleryService({ homePath, catalogPath, templatePath });
function buildRuntime(options: BuildOptions = {}) {
  const app = new Hono();
  app.use("*", async (c, next) => { markAuthContextReady(c); setPlatformVerifiedPrincipal(c, "owner"); await next(); });
  const runtime = registerStoreRoutes(app, {
    // A runtime these tests leave hanging is closed in afterEach: do not wait five seconds for it.
    installJobTiming: { shutdownMs: 50, ...options.installJobTiming }, homePath, ownerIds: ["owner"], env: options.env ?? { MATRIX_FLAGS: options.flags ?? "all" } as NodeJS.ProcessEnv, platform: options.platform ?? null,
    featureGate: options.featureGate,
    gallery: options.gallery ?? realGallery(), namespaceExists: options.namespaceExists,
    appRegistry: options.appRegistry === undefined ? { register: async () => undefined } : options.appRegistry as never,
    computer: { name: "Maya's Matrix", version: "2026.12.1" },
  });
  closers.push(() => runtime.close());
  return { app, runtime };
}
const post = (app: Hono, path: string, body: unknown) => app.request(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
async function waitForTerminal(app: Hono, id: string): Promise<StoreInstallJob> {
  for (let i = 0; i < 300; i += 1) {
    const job = StoreInstallJobSchema.parse(await (await app.request(`/api/store/installs/${id}`)).json());
    if (job.state === "installed" || job.state === "failed") return job;
    await new Promise(r => setTimeout(r, 10));
  }
  throw new Error("install never finished");
}
async function startJob(app: Hono, slug: string): Promise<StoreInstallJob> {
  const plan = StoreInstallPlanSchema.parse(await (await post(app, "/api/store/installs/plan", { listingId: `matrix:${slug}` })).json());
  const response = await post(app, "/api/store/installs", { type: "start", planId: plan.planId, planRevision: 1, skipped: [] });
  expect(response.status).toBe(202);
  return StoreInstallJobSchema.parse(await response.json());
}
const installStarter = async (app: Hono, slug: string) => waitForTerminal(app, (await startJob(app, slug)).id);
const uninstall = (app: Hono, slug: string) => app.request(`/api/store/installed/${slug}`, { method: "DELETE", headers: { "content-type": "application/json" }, body: JSON.stringify({ type: "uninstall", data: "keep" }) });
/** The apps with a grant entry; none when the policy file was never written. */
async function policyApps(): Promise<string[]> {
  if (!(await readdir(homePath)).includes("system")) return [];
  return Object.keys((JSON.parse(await readFile(join(homePath, "system/app-capabilities.json"), "utf8")) as { apps: Record<string, unknown> }).apps);
}

describe.skipIf(process.platform !== "linux")("Made by Matrix installs and the owner database (ENG-764 P1-4)", () => {
  let db: AppDb;
  let build: (options?: BuildOptions) => Hono;
  const relations = async (schema: string) => (await db.raw(`SELECT tablename FROM pg_tables WHERE schemaname = '${schema}' ORDER BY tablename`)).rows.map(row => row.tablename);

  beforeEach(async () => {
    const fixture = await createTestPGlite();
    const created = createAppDb({ dialect: fixture.dialect });
    db = created.db;
    closers.push(() => db.destroy());
    await db.bootstrap();
    const registry = createAppRegistry(db, created.kysely) as unknown as AppTables;
    build = options => buildRuntime({ appRegistry: registry, namespaceExists: slug => ownerDatabaseHasStoreNamespace(created.kysely, slug), ...options }).app;
  });

  it("never opens the database namespace another app left behind under the starter's name", async () => {
    // The owner's own "folio" app was moved to Trash in Files: its folder is gone, its data is not.
    await db.createAppSchema("folio");
    await db.createTable("folio", "expenses", { amount: "integer" });
    await db.raw(`INSERT INTO "folio"."expenses" (amount) VALUES (42)`);
    const job = await installStarter(build(), "folio");
    expect(job).toMatchObject({ state: "failed", errorCode: "conflict", launchPath: null });
    // Nothing was created next to the owner's data, and nothing of the starter is on the computer.
    expect(await relations("folio")).toEqual(["expenses"]);
    expect((await db.raw("SELECT slug FROM public._apps")).rows).toEqual([]);
    expect(await readdir(homePath)).not.toContain("apps");
    expect(await policyApps()).toEqual([]);
    await expect(readFile(join(homePath, "data/store-installs/folio.json"))).rejects.toMatchObject({ code: "ENOENT" });
    await expect(readFile(join(homePath, "data/store-reservations/folio.json"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("never opens key-value data another app left behind under the starter's name", async () => {
    await db.raw(`INSERT INTO public._kv (app, key, value) VALUES ('notes', 'draft', 'private')`);
    expect(await installStarter(build(), "notes")).toMatchObject({ state: "failed", errorCode: "conflict" });
    expect(await relations("notes")).toEqual([]);
    expect(await readdir(homePath)).not.toContain("apps");
  });

  it("refuses a nested owner app whose storage identity is the starter's", async () => {
    await mkdir(join(homePath, "apps/fol/io"), { recursive: true });
    await writeFile(join(homePath, "apps/fol/io/index.html"), "<html>Owner app</html>");
    await writeFile(join(homePath, "apps/fol/io/matrix.json"), JSON.stringify({ name: "Owner app", slug: "io", runtime: "static", runtimeVersion: "^1.0.0", version: "1.0.0" }));
    expect(await installStarter(build(), "folio")).toMatchObject({ state: "failed", errorCode: "conflict" });
    expect(await relations("folio")).toEqual([]);
    expect(await readdir(join(homePath, "apps"))).toEqual(["fol"]);
  });

  it("the same starter installs again over the data its own uninstall kept", async () => {
    const app = build();
    expect(await installStarter(app, "folio")).toMatchObject({ state: "installed", launchPath: "apps/folio" });
    await db.raw(`INSERT INTO "folio"."records" (source_id) VALUES ('receipt-1')`);
    expect((await uninstall(app, "folio")).status).toBe(200);
    expect(await readdir(join(homePath, "apps"))).toEqual([]);
    expect(await installStarter(app, "folio")).toMatchObject({ state: "installed", launchPath: "apps/folio" });
    expect((await db.raw(`SELECT source_id FROM "folio"."records"`)).rows).toEqual([{ source_id: "receipt-1" }]);
  });

  it("a retry reuses the namespace its own failed attempt created", async () => {
    const real = realGallery();
    let fail = true;
    const flaky: AppGalleryService = { list: () => real.list(), install: async id => { if (fail) throw new Error("disk full"); return real.install(id); } };
    const app = build({ gallery: flaky });
    expect(await installStarter(app, "folio")).toMatchObject({ state: "failed", errorCode: "publish_failed" });
    // The tables were created before the copy failed: the namespace is now the starter's.
    expect(await relations("folio")).toEqual(["records"]);
    expect(JSON.parse(await readFile(join(homePath, "data/store-reservations/folio.json"), "utf8"))).toBe("matrix:folio");
    fail = false;
    expect(await installStarter(app, "folio")).toMatchObject({ state: "installed", launchPath: "apps/folio" });
  });
});

describe.skipIf(process.platform !== "linux")("a Made by Matrix copy that stopped part way (ENG-764 P1-5)", () => {
  /** The gallery's copy fails after two files reached apps/<slug>, as a full disk or a stop would leave it. */
  async function installWithStoppedCopy(app: Hono, slug: string): Promise<StoreInstallJob> {
    const publish = PrivateStage.prototype.publish;
    let published = 0;
    const spy = vi.spyOn(PrivateStage.prototype, "publish").mockImplementation(async function(this: PrivateStage, name, destination, leaf) {
      if (published >= 2) throw Object.assign(new Error("ENOSPC"), { code: "ENOSPC" });
      published += 1;
      return publish.call(this, name, destination, leaf);
    });
    try { return await installStarter(app, slug); }
    finally { spy.mockRestore(); }
  }

  it("the Store installs the starter on the next Get, in the same gateway and after a restart", async () => {
    for (const restart of [false, true]) {
      const slug = restart ? "notes" : "folio";
      const first = buildRuntime();
      expect(await installWithStoppedCopy(first.app, slug)).toMatchObject({ state: "failed", errorCode: "publish_failed", launchPath: null });
      expect((await readdir(join(homePath, "apps", slug))).length).toBeGreaterThan(0);
      await expect(readFile(join(homePath, "apps", slug, "matrix.json"))).rejects.toMatchObject({ code: "ENOENT" });
      // The failed attempt left no grant and no record: the next one starts from nothing.
      expect(await policyApps()).not.toContain(slug);
      const app = restart ? buildRuntime().app : first.app;
      const listing = await (await app.request(`/api/store/listings/matrix:${slug}`)).json();
      expect(listing).toMatchObject({ installed: false });
      expect(await installStarter(app, slug)).toMatchObject({ state: "installed", launchPath: `apps/${slug}`, errorCode: null });
      expect(JSON.parse(await readFile(join(homePath, "apps", slug, "matrix.json"), "utf8")).slug).toBe(slug);
      expect((await trashList(homePath)).entries.map(entry => entry.originalPath)).toContain(`apps/${slug}`);
    }
  });

  it("an owner folder under the starter's name is still a conflict, and is left as it is", async () => {
    await mkdir(join(homePath, "apps/folio"), { recursive: true });
    await writeFile(join(homePath, "apps/folio/draft.txt"), "mine");
    const app = buildRuntime().app;
    expect(await installStarter(app, "folio")).toMatchObject({ state: "failed", errorCode: "conflict" });
    expect(await readFile(join(homePath, "apps/folio/draft.txt"), "utf8")).toBe("mine");
    expect((await trashList(homePath)).entries).toEqual([]);
  });
});

describe.skipIf(process.platform !== "linux")("an install job tells the truth about what is on the computer (ENG-764 P1-6)", () => {
  const readJob = async (app: Hono, id: string) => StoreInstallJobSchema.parse(await (await app.request(`/api/store/installs/${id}`)).json());
  async function waitForState(app: Hono, id: string, state: StoreInstallJob["state"]): Promise<StoreInstallJob> {
    for (let i = 0; i < 300; i += 1) {
      const job = await readJob(app, id);
      if (job.state === state) return job;
      await new Promise(r => setTimeout(r, 10));
    }
    throw new Error(`install never reached ${state}: ${JSON.stringify(await readJob(app, id))}`);
  }
  const savedJob = async (id: string) => (JSON.parse(await readFile(join(homePath, "data/store-staging/jobs/state.json"), "utf8")) as { job: StoreInstallJob }[]).find(entry => entry.job.id === id)?.job;

  /** The copy publishes the app, then takes longer than the deadline to return. */
  function slowAfterPublishing() {
    const real = realGallery();
    const published = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const gallery: AppGalleryService = { list: () => real.list(), install: async id => { const result = await real.install(id); published.resolve(); await release.promise; return result; } };
    return { gallery, published: published.promise, release: () => release.resolve() };
  }

  it("a watchdog that fires while the copy is finishing never reports or saves the publication as failed (Codex r5)", async () => {
    const slow = slowAfterPublishing();
    const { app } = buildRuntime({ gallery: slow.gallery, installJobTiming: { deadlineMs: 150 } });
    const { id } = await startJob(app, "folio");
    await slow.published;
    try {
      // The deadline passes with the app already visible. A client that polls now must not be
      // told the install failed (it would stop polling), and neither must the saved job say so.
      await new Promise(r => setTimeout(r, 450));
      expect(await readJob(app, id)).toMatchObject({ state: "publishing", errorCode: null, failedStep: null });
      expect(await savedJob(id)).toMatchObject({ state: "publishing", errorCode: null });
      expect(JSON.parse(await readFile(join(homePath, "apps/folio/matrix.json"), "utf8")).slug).toBe("folio");
    } finally { slow.release(); }
    expect(await waitForState(app, id, "installed")).toMatchObject({ launchPath: "apps/folio", errorCode: null, failedStep: null, stepsDone: 4 });
    expect(await savedJob(id)).toMatchObject({ state: "installed", launchPath: "apps/folio" });
    // The grant the dialog listed is still in place for the app that is there.
    expect(await policyApps()).toEqual(["folio"]);
  });

  it("a gateway that restarts after that watchdog fired finds the published app: installed, not failed (Codex r5)", async () => {
    const slow = slowAfterPublishing();
    const { app } = buildRuntime({ gallery: slow.gallery, installJobTiming: { deadlineMs: 150 } });
    const { id } = await startJob(app, "folio");
    await slow.published;
    try {
      await new Promise(r => setTimeout(r, 450));
      // A new process over the same home: the saved job only.
      const restarted = buildRuntime();
      expect(await waitForState(restarted.app, id, "installed")).toMatchObject({ launchPath: "apps/folio", errorCode: null, stepsDone: 4 });
    } finally { slow.release(); }
  });

  it("a publication that fails after the watchdog fired is then failed, with nothing left behind", async () => {
    const real = realGallery();
    const reached = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const failing: AppGalleryService = { list: () => real.list(), install: async () => { reached.resolve(); await release.promise; throw new Error("disk full"); } };
    const { app } = buildRuntime({ gallery: failing, installJobTiming: { deadlineMs: 150 } });
    const { id } = await startJob(app, "folio");
    await reached.promise;
    await new Promise(r => setTimeout(r, 450));
    expect(await readJob(app, id)).toMatchObject({ state: "publishing", errorCode: null });
    release.resolve();
    expect(await waitForState(app, id, "failed")).toMatchObject({ errorCode: "stalled", launchPath: null });
    expect(await savedJob(id)).toMatchObject({ state: "failed", errorCode: "stalled" });
    expect(await readdir(homePath)).not.toContain("apps");
    expect(await policyApps()).toEqual([]);
  });

  describe("a job an earlier gateway saved as stalled while it was publishing (Codex r5)", () => {
    const statePath = () => join(homePath, "data/store-staging/jobs/state.json");
    /** Installs folio, then rewrites its saved job to what the old watchdog left. */
    async function savedAsStalled(): Promise<string> {
      const first = buildRuntime();
      const done = await installStarter(first.app, "folio");
      expect(done.state).toBe("installed");
      await first.runtime.close();
      const entries = JSON.parse(await readFile(statePath(), "utf8")) as { job: StoreInstallJob }[];
      for (const entry of entries) entry.job = { ...entry.job, state: "failed", errorCode: "stalled", failedStep: 3, stepsDone: 3, launchPath: null };
      await writeFile(statePath(), JSON.stringify(entries));
      return done.id;
    }

    it("is installed at the next start when the app is on the computer", async () => {
      const id = await savedAsStalled();
      const restarted = buildRuntime();
      await restarted.runtime.ready;
      expect(await readJob(restarted.app, id)).toMatchObject({ state: "installed", launchPath: "apps/folio", errorCode: null, failedStep: null, stepsDone: 4 });
      expect(await savedJob(id)).toMatchObject({ state: "installed" });
    });

    // Outcome: the Store says "installed" about an app that is installed, however long the
    // computer was off in between.
    // Fault (Codex r10, r9 P1-7 partial): a start dropped every finished job older than a day
    // before it looked at this one, so the job was gone (404) and never corrected.
    it("is installed at the next start even when that start is more than a day later", async () => {
      const id = await savedAsStalled();
      const entries = JSON.parse(await readFile(statePath(), "utf8")) as { job: StoreInstallJob }[];
      for (const entry of entries) entry.job.updatedAt = new Date(Date.now() - 25 * 60 * 60_000).toISOString();
      await writeFile(statePath(), JSON.stringify(entries));
      const restarted = buildRuntime();
      await restarted.runtime.ready;
      const status = await restarted.app.request(`/api/store/installs/${id}`);
      expect(status.status).toBe(200);
      expect(StoreInstallJobSchema.parse(await status.json())).toMatchObject({ state: "installed", launchPath: "apps/folio", errorCode: null });
    });

    it("stays failed when the app is not there", async () => {
      const id = await savedAsStalled();
      await rm(join(homePath, "apps/folio"), { recursive: true });
      const restarted = buildRuntime();
      await restarted.runtime.ready;
      expect(await readJob(restarted.app, id)).toMatchObject({ state: "failed", errorCode: "stalled", launchPath: null });
    });
  });

  it("a stalled install that never published stays failed", async () => {
    const blocked = Promise.withResolvers<void>();
    const { app } = buildRuntime({ installJobTiming: { deadlineMs: 150 }, appRegistry: { register: () => blocked.promise } });
    const { id } = await startJob(app, "folio");
    expect(await waitForState(app, id, "failed")).toMatchObject({ errorCode: "stalled" });
    blocked.resolve();
    await new Promise(r => setTimeout(r, 100));
    expect(await readJob(app, id)).toMatchObject({ state: "failed", errorCode: "stalled", launchPath: null });
    expect(await readdir(homePath)).not.toContain("apps");
  });

  describe("the result is saved before the install is reported", () => {
    const stored = () => {
      const plans = createStoreInstallPlans({ computer: { name: "Maya's Matrix", version: "2026.12.1" } });
      const plan = plans.create({ ...firstPartyListingFromGalleryApp(folio as never, "2026-12-01T00:00:00.000Z"), installed: false });
      return plans.take(plan.planId, plan.planRevision);
    };
    const settled = async (jobs: StoreInstallJobs, id: string) => {
      for (let i = 0; i < 300; i += 1) {
        const job = jobs.get(id)!;
        if (job.state === "installed" || job.state === "failed") return job;
        await new Promise(r => setTimeout(r, 10));
      }
      throw new Error("install never finished");
    };

    it("the report sees an installed job, on disk too", async () => {
      const seen: (StoreInstallJob | undefined)[] = [];
      const jobs = createStoreInstallJobs({ gallery: realGallery(), homePath, tables: { register: async () => undefined }, onInstalled: async job => { seen.push(job, await savedJob(job.id)); } });
      closers.push(() => jobs.close());
      const { id } = await jobs.start(stored(), []);
      expect(await settled(jobs, id)).toMatchObject({ state: "installed", launchPath: "apps/folio" });
      // The report runs right after the result is saved; it reads the saved job before it notes both.
      await vi.waitFor(() => expect(seen).toHaveLength(2));
      expect(seen[0]).toMatchObject({ id, state: "installed", launchPath: "apps/folio" });
      expect(seen[1]).toMatchObject({ id, state: "installed", launchPath: "apps/folio" });
    });

    it("a report that fails, or outlasts the deadline, does not turn an installed app into a failed job", async () => {
      // The deadline leaves room for the copy on a busy machine; the slow report outlasts it.
      for (const report of [async () => { throw new Error("platform unreachable"); }, () => new Promise<void>(resolve => setTimeout(resolve, 1300))]) {
        await rm(join(homePath, "apps"), { recursive: true, force: true });
        await rm(join(homePath, "data"), { recursive: true, force: true });
        const jobs = createStoreInstallJobs({ gallery: realGallery(), homePath, tables: { register: async () => undefined }, timing: { deadlineMs: 1000, noProgressMs: 1000 }, onInstalled: report });
        closers.push(() => jobs.close());
        const { id } = await jobs.start(stored(), []);
        expect(await settled(jobs, id)).toMatchObject({ state: "installed", launchPath: "apps/folio", errorCode: null });
        await new Promise(r => setTimeout(r, 1500));
        expect(jobs.get(id)).toMatchObject({ state: "installed", launchPath: "apps/folio", errorCode: null });
        expect(await savedJob(id)).toMatchObject({ state: "installed" });
      }
    });
  });

  describe("an install that was running when the gateway stopped is finished at the next start", () => {
    it.each([
      ["while its tables were being created", "tables"],
      ["while the app was being copied in", "publishing"],
    ] as const)("after the gateway stopped abruptly %s", async (_when, stage) => {
      const never = new Promise<never>(() => undefined);
      const reached = Promise.withResolvers<void>();
      const real = realGallery();
      const stopped = buildRuntime({
        appRegistry: { register: async () => { if (stage === "tables") { reached.resolve(); await never; } } },
        gallery: { list: () => real.list(), install: async () => { reached.resolve(); return never; } },
      });
      const { id } = await startJob(stopped.app, "folio");
      await reached.promise;
      expect(await waitForState(stopped.app, id, stage)).toMatchObject({ errorCode: null });
      if (stage === "publishing") expect(await policyApps()).toEqual(["folio"]);
      // A new process over the same home: nothing in memory, the saved jobs and checkpoints only.
      const restarted = buildRuntime();
      expect(await waitForState(restarted.app, id, "installed")).toMatchObject({ launchPath: "apps/folio", errorCode: null, stepsDone: 4 });
      expect(JSON.parse(await readFile(join(homePath, "apps/folio/matrix.json"), "utf8")).slug).toBe("folio");
      expect(JSON.parse(await readFile(join(homePath, "system/app-capabilities.json"), "utf8")).apps.folio).toEqual({ services: { gmail: ["list_messages"] } });
      expect(await readdir(join(homePath, "data/store-staging/checkpoints"))).toEqual([]);
    });

    // Outcome: an install that stopped leaves nothing of itself, and nothing of the owner's is undone.
    // Fault (Codex r9, r8 P0-3 partial): a starter's checkpoint did not say what the install
    // wrote, so its rollback could not tell the install's grant from one the owner set since.
    it("a stop between writing the grant and the record leaves no grant; a grant the owner set in between is kept", async () => {
      const never = new Promise<never>(() => undefined);
      const reached = Promise.withResolvers<void>();
      const real = realGallery();
      const stopped = buildRuntime({ gallery: { list: () => real.list(), install: async () => { reached.resolve(); return never; } } });
      const { id } = await startJob(stopped.app, "folio");
      await reached.promise;
      await waitForState(stopped.app, id, "publishing");
      const stopHere = async (name: string, change: (home: string) => Promise<void>) => {
        const copy = join(root, name);
        cpSync(homePath, copy, { recursive: true });
        // The stop came one write earlier: the grant is there, the install record is not yet.
        await rm(join(copy, "data/store-installs/folio.json"));
        await change(copy);
        return copy;
      };
      const grantsIn = async (home: string) => (JSON.parse(await readFile(join(home, "system/app-capabilities.json"), "utf8")) as { apps: object }).apps;
      const untouched = await stopHere("stop-untouched", async () => undefined);
      const narrowed = await stopHere("stop-narrowed", home => writeFile(join(home, "system/app-capabilities.json"), JSON.stringify({ apps: { folio: { services: {} } } })));

      expect(await reconcileInterruptedInstalls(untouched, { committed: null })).toEqual({ restored: [], cleared: ["folio"], pending: [] });
      expect(await grantsIn(untouched)).toEqual({});
      expect(await reconcileInterruptedInstalls(narrowed, { committed: null })).toEqual({ restored: [], cleared: ["folio"], pending: [] });
      expect(await grantsIn(narrowed)).toEqual({ folio: { services: {} } });
    });

    // Outcome: access the owner took away stays away, whichever build wrote the checkpoint.
    // Fault (Codex r10, r8 P0-3 carry-over): for a checkpoint that does not say what the install
    // wrote, recovery guessed the form of an empty grant from what is in the policy now. A starter
    // writes an explicit empty entry; when the owner had removed it, "no entry" was read as the
    // install's own write and the grant from before the install was put back.
    it("an earlier build's checkpoint: an empty entry the owner removed is not read as the install's write", async () => {
      const before = { services: { gmail: ["list_messages"] } };
      await mkdir(join(homePath, "system"), { recursive: true });
      await writeFile(join(homePath, "system/app-capabilities.json"), JSON.stringify({ apps: { notes: before } }));
      const never = new Promise<never>(() => undefined);
      const reached = Promise.withResolvers<void>();
      const real = realGallery();
      const stopped = buildRuntime({ gallery: { list: () => real.list(), install: async () => { reached.resolve(); return never; } } });
      const { id } = await startJob(stopped.app, "notes");
      await reached.promise;
      await waitForState(stopped.app, id, "publishing");
      const grantsIn = async (home: string) => (JSON.parse(await readFile(join(home, "system/app-capabilities.json"), "utf8")) as { apps: object }).apps;
      // Notes declares no service: the install wrote an explicit empty entry over the earlier grant.
      expect(await grantsIn(homePath)).toEqual({ notes: { services: {} } });
      const stopHere = async (name: string, change: (home: string) => Promise<void>) => {
        const copy = join(root, name);
        cpSync(homePath, copy, { recursive: true });
        // As an earlier build left it: the checkpoint alone, nothing kept beside it.
        await rm(join(copy, "data/store-staging/checkpoint-writes/notes.json"));
        await change(copy);
        return copy;
      };
      const untouched = await stopHere("legacy-untouched", async () => undefined);
      const removed = await stopHere("legacy-removed", home => writeFile(join(home, "system/app-capabilities.json"), JSON.stringify({ apps: {} })));

      // Nobody changed it: the install's empty entry is undone, the earlier grant is back.
      expect(await reconcileInterruptedInstalls(untouched, { committed: null })).toEqual({ restored: [], cleared: ["notes"], pending: [] });
      expect(await grantsIn(untouched)).toEqual({ notes: before });
      // The owner removed the entry: that is their decision, and it stays.
      expect(await reconcileInterruptedInstalls(removed, { committed: null })).toEqual({ restored: [], cleared: ["notes"], pending: [] });
      expect(await grantsIn(removed)).toEqual({});
    });

    it("after a shutdown that could not wait for it", async () => {
      const never = new Promise<never>(() => undefined);
      const reached = Promise.withResolvers<void>();
      const stopping = buildRuntime({ installJobTiming: { shutdownMs: 50 }, appRegistry: { register: async () => { reached.resolve(); await never; } } });
      const { id } = await startJob(stopping.app, "notes");
      await reached.promise;
      await stopping.runtime.close();
      // Not failed: it is back in the queue for the next start.
      expect(await savedJob(id)).toMatchObject({ state: "planned", errorCode: null, stepsDone: 0 });
      const restarted = buildRuntime();
      expect(await waitForState(restarted.app, id, "installed")).toMatchObject({ launchPath: "apps/notes" });
    });

    it("an install that keeps being interrupted is given up after two resumes", async () => {
      const never = new Promise<never>(() => undefined);
      const hanging = () => {
        const reached = Promise.withResolvers<void>();
        return { reached: reached.promise, runtime: buildRuntime({ appRegistry: { register: async () => { reached.resolve(); await never; } } }) };
      };
      const first = hanging();
      const { id } = await startJob(first.runtime.app, "notes");
      await first.reached;
      for (let resume = 1; resume <= 2; resume += 1) {
        const next = hanging();
        await next.reached;
        expect(await readJob(next.runtime.app, id)).toMatchObject({ state: "tables", errorCode: null });
      }
      const last = buildRuntime();
      expect(await waitForState(last.app, id, "failed")).toMatchObject({ errorCode: "stalled", launchPath: null });
      expect(await readdir(homePath)).not.toContain("apps");
    });

    // Outcome: the owner reads "the Store is paused", not "the install stalled" (a fault to retry).
    // Fault (Codex r7, r6 P1-7 remainder): a saved install ended by the install switch said `stalled`.
    it("with installs paused, an interrupted install is not resumed, and says it was paused", async () => {
      const never = new Promise<never>(() => undefined);
      const reached = Promise.withResolvers<void>();
      const stopped = buildRuntime({ appRegistry: { register: async () => { reached.resolve(); await never; } } });
      const { id } = await startJob(stopped.app, "notes");
      await reached.promise;
      const paused = buildRuntime({ flags: "all,-matrix_store_install" });
      expect(await waitForState(paused.app, id, "failed")).toMatchObject({ errorCode: "paused", launchPath: null });
      expect(await readdir(homePath)).not.toContain("apps");
    });

    /**
     * Outcome: an install that was queued when the gateway restarted still installs, even when the
     * platform was briefly unreachable at that start. Fault (ENG-764 Codex r7 new P1-5): with no
     * switch answer yet the gateway fails closed, and recovery read that as "installs are paused"
     * and saved the queued job as failed / stalled, so it never ran when the platform came back.
     */
    it("a switch outage at the start keeps saved installs queued, and they run once the platform answers", async () => {
      vi.spyOn(console, "warn").mockImplementation(() => undefined);
      const answer: { current: { install: boolean; publish: boolean } | null } = { current: { install: true, publish: true } };
      const never = new Promise<never>(() => undefined);
      const reached = Promise.withResolvers<void>();
      const stopped = buildRuntime({ platform: switchPlatform(answer), appRegistry: { register: async () => { reached.resolve(); await never; } } });
      const { id } = await startJob(stopped.app, "notes");
      await reached.promise;
      await stopped.runtime.close();
      expect(await savedJob(id)).toMatchObject({ state: "planned" });

      // The platform is unreachable when the gateway comes back: nobody knows the switch.
      answer.current = null;
      const restarted = buildRuntime({ platform: switchPlatform(answer), installJobTiming: { retryMs: 20 } });
      await restarted.runtime.ready;
      await new Promise(r => setTimeout(r, 150));
      // Not failed, in memory or on disk, and nothing ran while the switch was unknown.
      expect(await readJob(restarted.app, id)).toMatchObject({ state: "planned", errorCode: null });
      expect(await savedJob(id)).toMatchObject({ state: "planned", errorCode: null });
      expect(await readdir(homePath)).not.toContain("apps");
      // A new install is still refused as paused meanwhile (fail closed).
      expect((await post(restarted.app, "/api/store/installs/plan", { listingId: "matrix:folio" })).status).toBe(503);

      // The platform answers "on": the saved install runs without anyone asking again.
      answer.current = { install: true, publish: true };
      expect(await waitForState(restarted.app, id, "installed")).toMatchObject({ launchPath: "apps/notes", errorCode: null });
      vi.restoreAllMocks();
    });

    it.each([
      { startup: "unreachable", ownerStoreEnabled: true, finalState: "installed", errorCode: null },
      { startup: "unreachable", ownerStoreEnabled: false, finalState: "failed", errorCode: "paused" },
      { startup: "unresolved", ownerStoreEnabled: true, finalState: "installed", errorCode: null },
      { startup: "unresolved", ownerStoreEnabled: false, finalState: "failed", errorCode: "paused" },
    ] as const)("keeps a saved install queued when the owner snapshot is $startup, then becomes $finalState", async ({ startup, ownerStoreEnabled, finalState, errorCode }) => {
      vi.spyOn(console, "warn").mockImplementation(() => undefined);
      try {
        const platform = switchPlatform({ current: { install: true, publish: true } });
        const never = new Promise<never>(() => undefined);
        const reached = Promise.withResolvers<void>();
        const stopped = buildRuntime({ platform, appRegistry: { register: async () => { reached.resolve(); await never; } } });
        const { id } = await startJob(stopped.app, "notes");
        await reached.promise;
        await stopped.runtime.close();
        expect(await savedJob(id)).toMatchObject({ state: "planned" });

        let time = 0;
        const env = { MATRIX_FLAGS: "matrix_store_install", PLATFORM_INTERNAL_URL: "http://platform.test" } as NodeJS.ProcessEnv;
        const featureGate = createFeatureGate({
          env, handle: "maya", upgradeToken: "test-token", platformInternalUrl: env.PLATFORM_INTERNAL_URL,
          now: () => time,
          fetch: async () => {
            if (time > 0) return Response.json({ flags: { studio_v2: true, studio_v2_store: ownerStoreEnabled } });
            return startup === "unreachable" ? new Response(null, { status: 503 }) : Response.json({ flags: {} });
          },
        });
        const restarted = buildRuntime({ env, featureGate, platform, installJobTiming: { retryMs: 20 } });
        await restarted.runtime.ready;
        expect(await savedJob(id)).toMatchObject({ state: "planned", errorCode: null });
        expect((await post(restarted.app, "/api/store/installs/plan", { listingId: "matrix:folio" })).status).toBe(503);

        time = FLAG_SNAPSHOT_TTL_MS;
        await vi.waitFor(async () => expect(await savedJob(id)).toMatchObject({ state: finalState, errorCode }));
      } finally {
        vi.restoreAllMocks();
      }
    });

    it("after an outage at the start, a definite 'installs are off' still ends the saved install, as paused", async () => {
      vi.spyOn(console, "warn").mockImplementation(() => undefined);
      const answer: { current: { install: boolean; publish: boolean } | null } = { current: { install: true, publish: true } };
      const never = new Promise<never>(() => undefined);
      const reached = Promise.withResolvers<void>();
      const stopped = buildRuntime({ platform: switchPlatform(answer), appRegistry: { register: async () => { reached.resolve(); await never; } } });
      const { id } = await startJob(stopped.app, "notes");
      await reached.promise;
      await stopped.runtime.close();
      answer.current = null;
      const restarted = buildRuntime({ platform: switchPlatform(answer), installJobTiming: { retryMs: 20 } });
      await restarted.runtime.ready;
      expect(await readJob(restarted.app, id)).toMatchObject({ state: "planned" });
      answer.current = { install: false, publish: true };
      expect(await waitForState(restarted.app, id, "failed")).toMatchObject({ errorCode: "paused" });
      expect(await readdir(homePath)).not.toContain("apps");
      vi.restoreAllMocks();
    });
  });
});

describe.skipIf(process.platform !== "linux")("grant entries are for installed apps only (ENG-764 P1-12)", () => {
  const policyPath = () => join(homePath, "system/app-capabilities.json");
  const policy = async () => (JSON.parse(await readFile(policyPath(), "utf8")) as { apps: Record<string, { services: Record<string, string[]> }> }).apps;
  const record = async (slug: string) => JSON.parse(await readFile(join(homePath, "data/store-installs", `${slug}.json`), "utf8")) as Record<string, unknown>;
  const undo = (app: Hono, slug: string, token: { trashPath: string; entryId: string }) => post(app, `/api/store/installed/${slug}/restore`, { type: "restore", ...token });
  async function uninstalled(app: Hono, slug: string): Promise<{ trashPath: string; entryId: string }> {
    const response = await uninstall(app, slug);
    expect(response.status).toBe(200);
    const { trashPath, entryId } = StoreUninstallResultSchema.parse(await response.json()).undo;
    return { trashPath, entryId };
  }
  /** A community app as the Store installs it; the signature is checked before this step. */
  const communityInstall = (slug: string, capabilities: { id: string; name: string; optional: boolean; actions: string[] }[], skipped: string[] = []) => installCommunityApp({
    homePath, jobId: randomUUID(), skipped, manifest: {}, files: [{ path: "index.html", bytes: Buffer.from("<html>community</html>") }],
    signed: { listingId: `pub1:${slug}`, versionId: randomUUID(), version: "1.0.0", slug, name: "Community app", capabilities } as never,
  });
  const calendar = [{ id: "google_calendar", name: "Google Calendar", optional: false, actions: ["list_events"] }];

  it("uninstalling retires the app's grant; Undo puts back exactly that grant with the app", async () => {
    const app = buildRuntime().app;
    expect((await installStarter(app, "folio")).state).toBe("installed");
    await communityInstall("garden", calendar);
    const before = await policy();
    expect(before).toEqual({ folio: { services: { gmail: ["list_messages"] } }, garden: { services: { google_calendar: ["list_events"] } } });
    for (const slug of ["folio", "garden"]) {
      const token = await uninstalled(app, slug);
      expect(Object.keys(await policy())).not.toContain(slug);
      // Still this listing's slug and data, and the grant waits with the Undo it belongs to.
      expect(await record(slug)).toMatchObject({ listingId: slug === "folio" ? "matrix:folio" : "pub1:garden", retired: { entryId: token.entryId, grant: before[slug] } });
      expect((await undo(app, slug, token)).status).toBe(200);
      expect((await policy())[slug]).toEqual(before[slug]);
      expect(await record(slug)).not.toHaveProperty("retired");
      expect(await readAppCapabilityAccess(homePath, slug)).toEqual({ kind: "policy", grant: before[slug] });
    }
  });

  it("an owner who has uninstalled a hundred apps can still install the next one", async () => {
    const app = buildRuntime().app;
    for (let index = 0; index < 101; index += 1) {
      const slug = `tool-${String(index).padStart(3, "0")}`;
      await communityInstall(slug, calendar);
      await uninstalled(app, slug);
    }
    expect(await policy()).toEqual({});
    await communityInstall("garden", calendar);
    expect(await policy()).toEqual({ garden: { services: { google_calendar: ["list_events"] } } });
  }, 60_000);

  it("a community app that is granted nothing takes no entry", async () => {
    await communityInstall("plain", []);
    await communityInstall("skipper", calendar, ["google_calendar"]);
    await communityInstall("garden", calendar);
    expect(Object.keys(await policy())).toEqual(["garden"]);
    for (const slug of ["plain", "skipper"]) expect(await readAppCapabilityAccess(homePath, slug)).toBeNull();
    // Reinstalling with nothing granted also clears the entry an earlier install left.
    const app = buildRuntime().app;
    await uninstalled(app, "garden");
    await communityInstall("garden", calendar, ["google_calendar"]);
    expect(await policy()).toEqual({});
  });

  it("a retired app put back from Trash outside the Store has no access, never the first-party default", async () => {
    const app = buildRuntime().app;
    expect((await installStarter(app, "folio")).state).toBe("installed");
    const token = await uninstalled(app, "folio");
    // Files → Trash → Put back: the Store's Undo is not involved.
    expect((await trashRestore(homePath, token.trashPath)).ok).toBe(true);
    expect(JSON.parse(await readFile(join(homePath, "apps/folio/matrix.json"), "utf8")).listingTrust).toBe("first_party");
    expect(Object.keys(await policy())).not.toContain("folio");
    expect(await readAppCapabilityAccess(homePath, "folio")).toBeNull();
  });

  it("Undo is refused while the grant cannot be put back, and the app stays in Trash", async () => {
    const app = buildRuntime().app;
    expect((await installStarter(app, "folio")).state).toBe("installed");
    const token = await uninstalled(app, "folio");
    const full = Object.fromEntries(Array.from({ length: 100 }, (_, index) => [`owner-app-${index}`, { services: { slack: ["post_message"] } }]));
    await writeFile(policyPath(), JSON.stringify({ apps: full }));
    expect((await undo(app, "folio", token)).status).toBe(429);
    expect(await readdir(join(homePath, "apps"))).toEqual([]);
    expect(await policy()).toEqual(full);
    const { "owner-app-0": _dropped, ...room } = full;
    await writeFile(policyPath(), JSON.stringify({ apps: room }));
    expect((await undo(app, "folio", token)).status).toBe(200);
    expect((await policy()).folio).toEqual({ services: { gmail: ["list_messages"] } });
    expect(JSON.parse(await readFile(join(homePath, "apps/folio/matrix.json"), "utf8")).slug).toBe("folio");
  });

  it("an Undo for an earlier uninstall never replaces the grant of the app installed since", async () => {
    const app = buildRuntime().app;
    expect((await installStarter(app, "folio")).state).toBe("installed");
    const token = await uninstalled(app, "folio");
    expect((await installStarter(app, "folio")).state).toBe("installed");
    await writeFile(policyPath(), JSON.stringify({ apps: { folio: { services: {} } } }));
    expect((await undo(app, "folio", token)).status).toBe(409);
    expect(await policy()).toEqual({ folio: { services: {} } });
    expect(await record("folio")).not.toHaveProperty("retired");
  });

  it("a starter installed before the Store kept records is back as it was after uninstall and Undo", async () => {
    await realGallery().install("notes");
    expect(await readAppCapabilityAccess(homePath, "notes")).toEqual({ kind: "trusted-default" });
    const app = buildRuntime().app;
    const token = await uninstalled(app, "notes");
    expect(await record("notes")).toMatchObject({ listingId: "matrix:notes", retired: { entryId: token.entryId, grant: null } });
    expect((await undo(app, "notes", token)).status).toBe(200);
    expect(await readAppCapabilityAccess(homePath, "notes")).toEqual({ kind: "trusted-default" });
    await expect(readFile(join(homePath, "data/store-installs/notes.json"))).rejects.toMatchObject({ code: "ENOENT" });
  });
});

/**
 * Outcome: once installs are paused for this owner, no starter is installed, however far its
 * install had got. Fault (ENG-764 Codex r9 P1-6): the switch was read when the install was
 * accepted (from an answer up to a minute old) and never again. A starter downloads nothing, so
 * the platform had no request to refuse, and one that waited in the queue or for the owner-file
 * lock was published after the pause.
 */
describe.skipIf(process.platform !== "linux")("a starter install and a pause that arrives while it waits (ENG-764 Codex r9 P1-6)", () => {
  const nothingInstalled = async () => {
    expect(await readdir(homePath)).not.toContain("apps");
    expect(await policyApps()).toEqual([]);
    await expect(readFile(join(homePath, "data/store-installs/folio.json"))).rejects.toMatchObject({ code: "ENOENT" });
  };

  it("paused before the install runs: nothing is provisioned, and the job says paused", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const answer = { current: { install: true, publish: true } as { install: boolean; publish: boolean } | null };
    const register = vi.fn(async () => undefined);
    const { app } = buildRuntime({ platform: switchPlatform(answer), appRegistry: { register } });
    const plan = StoreInstallPlanSchema.parse(await (await post(app, "/api/store/installs/plan", { listingId: "matrix:folio" })).json());
    // Installs are switched off; this computer's last answer (seconds old) still says on.
    answer.current = { install: false, publish: true };
    const started = await post(app, "/api/store/installs", { type: "start", planId: plan.planId, planRevision: 1, skipped: [] });
    expect(started.status).toBe(202);
    expect(await waitForTerminal(app, StoreInstallJobSchema.parse(await started.json()).id)).toMatchObject({ state: "failed", errorCode: "paused", launchPath: null });
    expect(register).not.toHaveBeenCalled();
    await nothingInstalled();
    // The pause is known to the computer from then on: the next request is refused at the door.
    expect((await post(app, "/api/store/installs/plan", { listingId: "matrix:folio" })).status).toBe(503);
    vi.restoreAllMocks();
  });

  it.each([
    ["paused", { install: false, publish: true }, "paused"],
    ["unanswered", null, "publish_failed"],
  ] as const)("the switch is %s when the publication has the lock: nothing is published", async (_state, then, errorCode) => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const answer = { current: { install: true, publish: true } as { install: boolean; publish: boolean } | null };
    const real = realGallery();
    // The switch changes after the install's own checks, while its publication waits for the lock.
    const gallery: AppGalleryService = { list: () => real.list(), install: (id, options) => { answer.current = then; return real.install(id, options); } };
    const { app } = buildRuntime({ platform: switchPlatform(answer), gallery });
    expect(await installStarter(app, "folio")).toMatchObject({ state: "failed", errorCode, launchPath: null });
    await nothingInstalled();
    vi.restoreAllMocks();
  });

  it("with installs on throughout, the starter installs", async () => {
    const answer = { current: { install: true, publish: true } };
    const { app } = buildRuntime({ platform: switchPlatform(answer) });
    expect(await installStarter(app, "folio")).toMatchObject({ state: "installed", launchPath: "apps/folio" });
  });
});
