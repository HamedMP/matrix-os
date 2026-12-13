import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StoreInstallJobSchema, StoreInstallPlanSchema, StoreInstalledPageSchema, StoreUninstallResultSchema, type StoreInstallJob } from "../../../packages/contracts/src/store/index.js";
import { mkdir as mkdirP } from "node:fs/promises";
import { createAppGalleryService, type AppGalleryService } from "../../../packages/gateway/src/app-gallery/service.js";
import { markAuthContextReady, setPlatformVerifiedPrincipal } from "../../../packages/gateway/src/request-principal.js";
import type { StoreInstallJobTiming } from "../../../packages/gateway/src/store/install-jobs.js";
import { registerStoreRoutes } from "../../../packages/gateway/src/store/routes.js";
import { installCommunityApp } from "../../../packages/gateway/src/store/community-installer.js";
import { appCapabilityActionAllowed, appCapabilityIntegrationsAvailable, appCapabilityServiceAllowed, readAppCapabilityAccess } from "../../../packages/gateway/src/app-capabilities/policy.js";

const placeholder = "__MATRIX_APP_DEFINITION__";
const folio = { id: "folio", name: "Folio", collection: "personal", category: "Finance", description: "A ledger", tagline: "Your spending", icon: "wallet", accent: "forest", view: "finance", entity: "Expense", fields: [{ key: "amount", label: "Amount", kind: "money" }], services: [{ id: "gmail", name: "Gmail", actions: ["list_messages"] }], importGoal: "Extract receipts", highlights: ["Currency totals"] };
const notes = { ...folio, id: "notes", name: "Notes", services: [] };
const focus = { ...notes, id: "focus", name: "Focus" };
let root: string, homePath: string, catalogPath: string, templatePath: string;

beforeEach(async () => {
  root = await mkdtemp(join(await realpath(tmpdir()), "matrix-store-install-"));
  homePath = join(root, "home"); catalogPath = join(root, "catalog.json"); templatePath = join(root, "starter");
  await mkdir(homePath); await mkdir(join(templatePath, "dist"), { recursive: true }); await mkdir(join(templatePath, "src"));
  await writeFile(catalogPath, JSON.stringify({ version: 1, apps: [folio, notes, focus] }));
  await writeFile(join(templatePath, "dist/index.html"), `<script type="application/json" id="matrix-app-definition">${placeholder}</script>`);
  await writeFile(join(templatePath, "index.html"), `<script>${placeholder}</script>`);
  await writeFile(join(templatePath, "src/definition.json"), "{}");
  await writeFile(join(templatePath, "package.json"), '{"scripts":{"build":"vite build"}}');
});
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

type AppTables = { register(app: { slug: string; tables: Record<string, unknown> }): Promise<void> };
/** Every Made by Matrix app declares tables, so installs need the owner database's app registry. */
const anyTables: AppTables = { register: async () => undefined };

type BuildOptions = {
  gallery?: AppGalleryService; flags?: string; version?: string; appRegistry?: AppTables | null;
  installJobTiming?: StoreInstallJobTiming;
};

function buildRuntime(options: BuildOptions = {}) {
  const app = new Hono();
  app.use("*", async (c, next) => { markAuthContextReady(c); setPlatformVerifiedPrincipal(c, "owner"); await next(); });
  const gallery = options.gallery ?? createAppGalleryService({ homePath, catalogPath, templatePath });
  const runtime = registerStoreRoutes(app, { installJobTiming: options.installJobTiming, homePath, ownerIds: ["owner"], env: { MATRIX_FLAGS: options.flags ?? "all" } as NodeJS.ProcessEnv, platform: null, gallery, appRegistry: options.appRegistry === undefined ? anyTables : options.appRegistry, computer: { name: "Maya's Matrix", version: options.version ?? "2026.12.1" } });
  return { app, runtime };
}
const build = (options?: BuildOptions) => buildRuntime(options).app;
const post = (app: Hono, path: string, body: unknown) => app.request(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

async function waitForTerminal(app: Hono, id: string): Promise<StoreInstallJob> {
  for (let i = 0; i < 200; i += 1) {
    const job = StoreInstallJobSchema.parse(await (await app.request(`/api/store/installs/${id}`)).json());
    if (job.state === "installed" || job.state === "failed") return job;
    await new Promise(r => setTimeout(r, 10));
  }
  throw new Error("install never finished");
}

describe.skipIf(process.platform !== "linux")("gateway store install (first-party, R-IN-9a)", () => {
  it("plans then installs a Made by Matrix app end to end; the app opens from its launch path", async () => {
    const app = build();
    const plan = StoreInstallPlanSchema.parse(await (await post(app, "/api/store/installs/plan", { listingId: "matrix:folio" })).json());
    expect(plan).toMatchObject({ listingId: "matrix:folio", computer: { name: "Maya's Matrix" }, firstParty: true, alreadyInstalled: false, incompatible: null });
    expect(plan.permissions).toEqual([{ service: "gmail", serviceName: "Gmail", actions: ["list_messages"] }]);
    const started = await post(app, "/api/store/installs", { type: "start", planId: plan.planId, planRevision: plan.planRevision, skipped: ["gmail"] });
    expect(started.status).toBe(202);
    const job = await waitForTerminal(app, StoreInstallJobSchema.parse(await started.json()).id);
    expect(job).toMatchObject({ state: "installed", launchPath: "apps/folio", limitedBy: ["gmail"], errorCode: null });
    expect(JSON.parse(await readFile(join(homePath, "apps/folio/matrix.json"), "utf8")).slug).toBe("folio");
    // Greptile #4109: the skipped service stays off (an explicit grant without it).
    expect(JSON.parse(await readFile(join(homePath, "system/app-capabilities.json"), "utf8")).apps.folio).toEqual({ services: {} });
    const listing = await (await app.request("/api/store/listings/matrix:folio")).json();
    expect(listing).toMatchObject({ installed: true, launchPath: "apps/folio" });
  });

  it("a stale or unknown plan is a conflict, never an install", async () => {
    const app = build();
    const plan = StoreInstallPlanSchema.parse(await (await post(app, "/api/store/installs/plan", { listingId: "matrix:notes" })).json());
    expect((await post(app, "/api/store/installs", { type: "start", planId: plan.planId, planRevision: 2, skipped: [] })).status).toBe(409);
    expect((await post(app, "/api/store/installs", { type: "start", planId: crypto.randomUUID(), planRevision: 1, skipped: [] })).status).toBe(409);
    expect(await readdir(homePath)).toEqual([]);
  });

  it("a duplicate Get while a job runs attaches to the same job", async () => {
    let release!: () => void;
    const gate = new Promise<void>(r => { release = r; });
    const real = createAppGalleryService({ homePath, catalogPath, templatePath });
    const slow: AppGalleryService = { list: () => real.list(), install: async id => { await gate; return real.install(id); } };
    const app = build({ gallery: slow });
    const startOnce = async () => {
      const plan = StoreInstallPlanSchema.parse(await (await post(app, "/api/store/installs/plan", { listingId: "matrix:notes" })).json());
      return StoreInstallJobSchema.parse(await (await post(app, "/api/store/installs", { type: "start", planId: plan.planId, planRevision: 1, skipped: [] })).json());
    };
    const a = await startOnce();
    const b = await startOnce();
    expect(b.id).toBe(a.id);
    release();
    expect((await waitForTerminal(app, a.id)).state).toBe("installed");
  });

  it("a second Get with other permission choices never gets the running job: it is a conflict (Codex r5 P1-1)", async () => {
    let release!: () => void;
    const gate = new Promise<void>(r => { release = r; });
    const real = createAppGalleryService({ homePath, catalogPath, templatePath });
    const slow: AppGalleryService = { list: () => real.list(), install: async id => { await gate; return real.install(id); } };
    const app = build({ gallery: slow });
    const start = async (skipped: string[]) => {
      const plan = StoreInstallPlanSchema.parse(await (await post(app, "/api/store/installs/plan", { listingId: "matrix:folio" })).json());
      return post(app, "/api/store/installs", { type: "start", planId: plan.planId, planRevision: 1, skipped });
    };
    try {
      const first = await start([]);
      expect(first.status).toBe(202);
      const running = StoreInstallJobSchema.parse(await first.json());
      // The second window reviewed "Install without Gmail": it must not be told its install is the one that grants Gmail.
      const other = await start(["gmail"]);
      expect(other.status).toBe(409);
      expect(await other.json()).toMatchObject({ error: "conflict" });
      // The same choices are the same install.
      const same = await start([]);
      expect(same.status).toBe(202);
      expect(StoreInstallJobSchema.parse(await same.json()).id).toBe(running.id);
      release();
      expect(await waitForTerminal(app, running.id)).toMatchObject({ state: "installed", limitedBy: [] });
      expect(JSON.parse(await readFile(join(homePath, "system/app-capabilities.json"), "utf8")).apps.folio).toEqual({ services: { gmail: ["list_messages"] } });
    } finally { release(); }
  });

  async function startJob(app: Hono, slug: string): Promise<StoreInstallJob> {
    const plan = StoreInstallPlanSchema.parse(await (await post(app, "/api/store/installs/plan", { listingId: `matrix:${slug}` })).json());
    const res = await post(app, "/api/store/installs", { type: "start", planId: plan.planId, planRevision: 1, skipped: [] });
    expect(res.status).toBe(202);
    return StoreInstallJobSchema.parse(await res.json());
  }

  it("serves completed and interrupted job ids after the gateway restarts", async () => {
    const blocked = Promise.withResolvers<void>();
    const tablesEntered = Promise.withResolvers<void>();
    const first = buildRuntime({ appRegistry: {
      async register(app) {
        if (app.slug === "notes") { tablesEntered.resolve(); await blocked.promise; }
      },
    } });
    const completed = await waitForTerminal(first.app, (await startJob(first.app, "folio")).id);
    const interrupted = await startJob(first.app, "notes");
    await tablesEntered.promise;
    // Open the persisted state as a new process would after the old one stopped abruptly.
    const restarted = buildRuntime();
    try {
      const readJob = (id: string) => restarted.app.request(`/api/store/installs/${id}`);
      const result = await readJob(completed.id);
      expect(result.status).toBe(200);
      expect(await result.json()).toEqual(completed);
      // ENG-764 P1-6: the interrupted install keeps its id and is run again from its saved inputs.
      expect(await waitForTerminal(restarted.app, interrupted.id)).toMatchObject({ state: "installed", launchPath: "apps/notes", errorCode: null });
    } finally { blocked.resolve(); await first.runtime.close(); await restarted.runtime.close(); }
  });

  it("resumes a queued install after shutdown using its saved plan and skipped integrations", async () => {
    const blocked = Promise.withResolvers<void>();
    const entered = Promise.withResolvers<void>();
    let running = 0;
    const first = buildRuntime({
      installJobTiming: { shutdownMs: 25 },
      appRegistry: { async register() { if (++running === 2) entered.resolve(); await blocked.promise; } },
    });
    try {
      const active = await startJob(first.app, "notes");
      await startJob(first.app, "focus");
      await entered.promise;
      const plan = StoreInstallPlanSchema.parse(await (await post(first.app, "/api/store/installs/plan", { listingId: "matrix:folio" })).json());
      const job = StoreInstallJobSchema.parse(await (await post(first.app, "/api/store/installs", {
        type: "start", planId: plan.planId, planRevision: plan.planRevision, skipped: ["gmail"],
      })).json());
      expect(job.state).toBe("planned");

      await first.runtime.close();
      const checkpoint = JSON.parse(await readFile(join(homePath, "data/store-staging/jobs/state.json"), "utf8"));
      expect(checkpoint).toContainEqual(expect.objectContaining({
        job: expect.objectContaining({ id: job.id, listingId: plan.listingId, version: plan.version, state: "planned", stepsDone: 0 }),
        inputs: expect.objectContaining({ planId: plan.planId, skipped: ["gmail"] }),
      }));
      const restarted = buildRuntime();
      try {
        // ENG-764 P1-6: the install that was running at shutdown is resumed as well.
        expect(await waitForTerminal(restarted.app, active.id)).toMatchObject({ state: "installed", launchPath: "apps/notes" });
        expect(await waitForTerminal(restarted.app, job.id)).toMatchObject({ state: "installed", limitedBy: ["gmail"] });
        const policy = JSON.parse(await readFile(join(homePath, "system/app-capabilities.json"), "utf8"));
        expect(policy.apps.folio).toEqual({ services: {} });
      } finally { await restarted.runtime.close(); }
    } finally { blocked.resolve(); await first.runtime.close(); }
  });

  it("recovers a publishing job as installed if the app and its record already committed", async () => {
    const published = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const gallery = createAppGalleryService({ homePath, catalogPath, templatePath });
    const first = buildRuntime({ gallery: {
      list: () => gallery.list(),
      async install(slug) {
        const result = await gallery.install(slug);
        published.resolve();
        await release.promise;
        return result;
      },
    } });
    const job = await startJob(first.app, "notes");
    await published.promise;
    const restarted = buildRuntime();
    try {
      const result = await restarted.app.request(`/api/store/installs/${job.id}`);
      expect(result.status).toBe(200);
      expect(await result.json()).toMatchObject({ state: "installed", launchPath: "apps/notes", errorCode: null });
    } finally { release.resolve(); await first.runtime.close(); await restarted.runtime.close(); }
  });

  it("stalled jobs free their slots and cannot publish after their deadline", async () => {
    const blocked = Promise.withResolvers<void>();
    const { app, runtime } = buildRuntime({
      installJobTiming: { deadlineMs: 500 },
      appRegistry: { async register(app) { if (app.slug !== "focus") await blocked.promise; } },
    });
    try {
      const a = await startJob(app, "folio");
      const b = await startJob(app, "notes");
      const c = await startJob(app, "focus");
      expect((await waitForTerminal(app, a.id))).toMatchObject({ state: "failed", errorCode: "stalled" });
      expect((await waitForTerminal(app, b.id))).toMatchObject({ state: "failed", errorCode: "stalled" });
      expect((await waitForTerminal(app, c.id))).toMatchObject({ state: "installed" });
    } finally { blocked.resolve(); await runtime.close(); }
    expect(await readdir(join(homePath, "apps"))).toEqual(["focus"]);
  });

  it("close waits for active work to settle and bounds the wait for stalled work", async () => {
    const blocked = Promise.withResolvers<void>();
    const entered = Promise.withResolvers<void>();
    const { app, runtime } = buildRuntime({
      installJobTiming: { shutdownMs: 100 },
      appRegistry: { async register() { entered.resolve(); await blocked.promise; } },
    });
    const job = await startJob(app, "folio");
    await entered.promise;
    const closed = vi.fn();
    const closing = Promise.resolve(runtime.close()).then(closed);
    try {
      await new Promise(resolve => setTimeout(resolve, 20));
      expect(closed).not.toHaveBeenCalled();
      await vi.waitFor(() => expect(closed).toHaveBeenCalledOnce());
      // ENG-764 P1-6: not failed. It is back in the queue, for the next start to run.
      expect(await (await app.request(`/api/store/installs/${job.id}`)).json()).toMatchObject({ state: "planned", stepsDone: 0, errorCode: null });
    } finally { blocked.resolve(); await closing; }
    expect(await readdir(homePath)).not.toContain("apps");
  });

  it("a failed install reports a generic step code and leaves no visible app folder", async () => {
    const failing: AppGalleryService = { list: () => createAppGalleryService({ homePath, catalogPath, templatePath }).list(), install: async () => { throw new Error("ENOSPC /home/matrix/secret"); } };
    const app = build({ gallery: failing });
    const plan = StoreInstallPlanSchema.parse(await (await post(app, "/api/store/installs/plan", { listingId: "matrix:folio" })).json());
    const job = await waitForTerminal(app, StoreInstallJobSchema.parse(await (await post(app, "/api/store/installs", { type: "start", planId: plan.planId, planRevision: 1, skipped: [] })).json()).id);
    expect(job).toMatchObject({ state: "failed", errorCode: "publish_failed" });
    expect(JSON.stringify(job)).not.toContain("ENOSPC");
    expect(await readdir(homePath)).not.toContain("apps");
  });

  it("the install kill switch pauses installs; browsing still works", async () => {
    const app = build({ flags: "all,-matrix_store_install" });
    const res = await post(app, "/api/store/installs/plan", { listingId: "matrix:folio" });
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "paused" });
    expect((await app.request("/api/store/catalog/home")).status).toBe(200);
  });

  it("job ids, bodies and plan requests are validated at the boundary", async () => {
    const app = build();
    expect((await app.request("/api/store/installs/not-a-uuid")).status).toBe(400);
    expect((await post(app, "/api/store/installs", { type: "start", planId: "x", planRevision: 1, skipped: [] })).status).toBe(400);
    expect((await post(app, "/api/store/installs/plan", { listingId: "../../etc" })).status).toBe(400);
    expect((await post(app, "/api/store/installs/plan", { listingId: "matrix:nope" })).status).toBe(404);
  });

  it("My apps lists Store installs from their manifests; uninstall moves the folder to Trash and Undo restores it", async () => {
    const app = build();
    const plan = StoreInstallPlanSchema.parse(await (await post(app, "/api/store/installs/plan", { listingId: "matrix:notes" })).json());
    await waitForTerminal(app, StoreInstallJobSchema.parse(await (await post(app, "/api/store/installs", { type: "start", planId: plan.planId, planRevision: 1, skipped: [] })).json()).id);
    const listed = StoreInstalledPageSchema.parse(await (await app.request("/api/store/installed")).json());
    expect(listed.items.map(i => i.slug)).toEqual(["notes"]);
    expect(listed.computer.name).toBe("Maya's Matrix");
    const del = (body: unknown) => app.request("/api/store/installed/notes", { method: "DELETE", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    expect((await del({ type: "uninstall", data: "delete" })).status).toBe(400);
    const removed = StoreUninstallResultSchema.parse(await (await del({ type: "uninstall", data: "keep" })).json());
    expect(await readdir(join(homePath, "apps"))).toEqual([]);
    expect(StoreInstalledPageSchema.parse(await (await app.request("/api/store/installed")).json()).items).toEqual([]);
    const wrongEntry = await post(app, "/api/store/installed/notes/restore", { type: "restore", trashPath: removed.undo.trashPath, entryId: crypto.randomUUID() });
    expect(wrongEntry.status).toBe(409);
    expect((await post(app, "/api/store/installed/notes/restore", { type: "restore", ...removed.undo })).status).toBe(400);
    const undo = await post(app, "/api/store/installed/notes/restore", { type: "restore", trashPath: removed.undo.trashPath, entryId: removed.undo.entryId });
    expect(undo.status).toBe(200);
    expect(JSON.parse(await readFile(join(homePath, "apps/notes/matrix.json"), "utf8")).slug).toBe("notes");
  });

  it("uninstall never touches an app the Store did not install", async () => {
    await mkdirP(join(homePath, "apps/my-own-app"), { recursive: true });
    await writeFile(join(homePath, "apps/my-own-app/matrix.json"), JSON.stringify({ name: "Mine", slug: "my-own-app" }));
    const res = await build().request("/api/store/installed/my-own-app", { method: "DELETE", headers: { "content-type": "application/json" }, body: JSON.stringify({ type: "uninstall", data: "keep" }) });
    expect(res.status).toBe(404);
    expect(await readdir(join(homePath, "apps"))).toEqual(["my-own-app"]);
  });

  it("My apps never lists an owner-built app that merely shares a starter's name (Greptile #4109)", async () => {
    await mkdirP(join(homePath, "apps/folio"), { recursive: true });
    await writeFile(join(homePath, "apps/folio/matrix.json"), JSON.stringify({ name: "My Folio", slug: "folio", runtime: "vite" }));
    const app = build();
    expect(StoreInstalledPageSchema.parse(await (await app.request("/api/store/installed")).json()).items).toEqual([]);
    const res = await app.request("/api/store/installed/folio", { method: "DELETE", headers: { "content-type": "application/json" }, body: JSON.stringify({ type: "uninstall", data: "keep" }) });
    expect(res.status).toBe(404);
    expect(JSON.parse(await readFile(join(homePath, "apps/folio/matrix.json"), "utf8")).name).toBe("My Folio");
  });

  it.each(["apps/folio", "apps/projects/folio"])("shows Get and refuses the install when an owner app at %s takes the slug", async path => {
    const ownerDir = join(homePath, path);
    await mkdirP(ownerDir, { recursive: true });
    const ownerManifest = { name: "My Folio", slug: "folio", runtime: "static", runtimeVersion: "^1.0.0", version: "1.0.0", listingTrust: "first_party" };
    await writeFile(join(ownerDir, "matrix.json"), JSON.stringify(ownerManifest));
    await writeFile(join(ownerDir, "index.html"), "<html>Owner app</html>");
    const app = build();
    const listing = await (await app.request("/api/store/listings/matrix:folio")).json();
    expect(listing).toMatchObject({ installed: false });
    expect(listing).not.toHaveProperty("launchPath");
    const home = await (await app.request("/api/store/catalog/home")).json();
    expect(home.sections.madeByMatrix.items).toContainEqual(expect.objectContaining({ id: "matrix:folio", installed: false }));
    const plan = StoreInstallPlanSchema.parse(await (await post(app, "/api/store/installs/plan", { listingId: "matrix:folio" })).json());
    expect(plan.alreadyInstalled).toBe(false);
    expect(await waitForTerminal(app, (await startJob(app, "folio")).id)).toMatchObject({ state: "failed", errorCode: "conflict" });
    expect(JSON.parse(await readFile(join(ownerDir, "matrix.json"), "utf8"))).toEqual(ownerManifest);
  });

  it("an Undo token for another app restores nothing (Greptile #4109)", async () => {
    const app = build();
    for (const id of ["notes", "folio"]) {
      const plan = StoreInstallPlanSchema.parse(await (await post(app, "/api/store/installs/plan", { listingId: `matrix:${id}` })).json());
      await waitForTerminal(app, StoreInstallJobSchema.parse(await (await post(app, "/api/store/installs", { type: "start", planId: plan.planId, planRevision: 1, skipped: [] })).json()).id);
    }
    const remove = async (slug: string) => StoreUninstallResultSchema.parse(await (await app.request(`/api/store/installed/${slug}`, { method: "DELETE", headers: { "content-type": "application/json" }, body: JSON.stringify({ type: "uninstall", data: "keep" }) })).json());
    await remove("notes");
    const folio = await remove("folio");
    const wrongApp = await post(app, "/api/store/installed/notes/restore", { type: "restore", trashPath: folio.undo.trashPath, entryId: folio.undo.entryId });
    expect(wrongApp.status).toBe(409);
    expect(await readdir(join(homePath, "apps"))).toEqual([]);
  });

  it("without a platform the bundled catalog pages past 24 apps (Greptile #4109)", async () => {
    const many = Array.from({ length: 30 }, (_, i) => ({ ...notes, id: `starter-${i}`, name: `Starter ${i}` }));
    await writeFile(catalogPath, JSON.stringify({ version: 1, apps: many }));
    const app = build();
    const first = await (await app.request("/api/store/catalog")).json() as { items: unknown[]; nextCursor: string | null };
    expect(first.items).toHaveLength(24);
    expect(first.nextCursor).not.toBeNull();
    const second = await (await app.request(`/api/store/catalog?cursor=${first.nextCursor}`)).json() as { items: unknown[]; nextCursor: string | null };
    expect(second.items).toHaveLength(6);
    expect(second.nextCursor).toBeNull();
    expect((await app.request("/api/store/catalog?cursor=nope")).status).toBe(400);
  });

  it("two first-party installs with skipped services both keep their grants (Greptile #4109)", async () => {
    await writeFile(catalogPath, JSON.stringify({ version: 1, apps: [folio, { ...folio, id: "cashflow", name: "Cashflow" }] }));
    const app = build();
    const plans = await Promise.all(["folio", "cashflow"].map(async id => StoreInstallPlanSchema.parse(await (await post(app, "/api/store/installs/plan", { listingId: `matrix:${id}` })).json())));
    const jobs = await Promise.all(plans.map(async plan => StoreInstallJobSchema.parse(await (await post(app, "/api/store/installs", { type: "start", planId: plan.planId, planRevision: 1, skipped: ["gmail"] })).json())));
    for (const job of jobs) expect((await waitForTerminal(app, job.id)).state).toBe("installed");
    const policy = JSON.parse(await readFile(join(homePath, "system/app-capabilities.json"), "utf8")) as { apps: Record<string, unknown> };
    expect(policy.apps.folio).toEqual({ services: {} });
    expect(policy.apps.cashflow).toEqual({ services: {} });
  });

  it("a failed first-party install with a skipped service leaves no app and the policy as it was (Greptile #4109)", async () => {
    await mkdirP(join(homePath, "system"), { recursive: true });
    const before = JSON.stringify({ apps: { other: { services: { slack: ["post_message"] } } } });
    await writeFile(join(homePath, "system/app-capabilities.json"), before);
    const real = createAppGalleryService({ homePath, catalogPath, templatePath });
    let grantDuringInstall: unknown;
    const failing: AppGalleryService = { list: () => real.list(), install: async () => {
      grantDuringInstall = JSON.parse(await readFile(join(homePath, "system/app-capabilities.json"), "utf8")).apps.folio;
      throw new Error("disk full");
    } };
    const app = build({ gallery: failing });
    const plan = StoreInstallPlanSchema.parse(await (await post(app, "/api/store/installs/plan", { listingId: "matrix:folio" })).json());
    const job = await waitForTerminal(app, StoreInstallJobSchema.parse(await (await post(app, "/api/store/installs", { type: "start", planId: plan.planId, planRevision: 1, skipped: ["gmail"] })).json()).id);
    expect(job.state).toBe("failed");
    expect(grantDuringInstall).toEqual({ services: {} });
    expect(JSON.parse(await readFile(join(homePath, "system/app-capabilities.json"), "utf8"))).toEqual(JSON.parse(before));
    expect(await readdir(homePath)).not.toContain("apps");
  });

  async function installStarter(app: Hono, id: string): Promise<StoreInstallJob> {
    const plan = StoreInstallPlanSchema.parse(await (await post(app, "/api/store/installs/plan", { listingId: `matrix:${id}` })).json());
    return waitForTerminal(app, StoreInstallJobSchema.parse(await (await post(app, "/api/store/installs", { type: "start", planId: plan.planId, planRevision: 1, skipped: [] })).json()).id);
  }

  it("with nothing skipped, a Made by Matrix app gets exactly the access its install dialog listed, never every connected service (Codex P0)", async () => {
    const app = build();
    expect((await installStarter(app, "folio")).state).toBe("installed");
    const policy = JSON.parse(await readFile(join(homePath, "system/app-capabilities.json"), "utf8")) as { apps: Record<string, unknown> };
    expect(policy.apps.folio).toEqual({ services: { gmail: ["list_messages"] } });
    const access = await readAppCapabilityAccess(homePath, "folio");
    expect(access).toEqual({ kind: "policy", grant: { services: { gmail: ["list_messages"] } } });
    expect(appCapabilityActionAllowed(access, "gmail", "list_messages")).toBe(true);
    // Not in the dialog: another Gmail action, and a service the owner happens to have connected.
    expect(appCapabilityActionAllowed(access, "gmail", "send_email")).toBe(false);
    expect(appCapabilityServiceAllowed(access, "slack")).toBe(false);
  });

  it("a Made by Matrix app that declares no services gets an explicit empty grant (Codex P0)", async () => {
    const app = build();
    expect((await installStarter(app, "notes")).state).toBe("installed");
    const policy = JSON.parse(await readFile(join(homePath, "system/app-capabilities.json"), "utf8")) as { apps: Record<string, unknown> };
    expect(policy.apps.notes).toEqual({ services: {} });
    const access = await readAppCapabilityAccess(homePath, "notes");
    expect(access).toEqual({ kind: "policy", grant: { services: {} } });
    expect(appCapabilityIntegrationsAvailable(access)).toBe(false);
  });

  it("installing an app that is already there changes no grant: a revocation stays revoked (Codex P0)", async () => {
    const app = build();
    expect((await installStarter(app, "folio")).state).toBe("installed");
    const revoked = { apps: { folio: { services: {} } } };
    await writeFile(join(homePath, "system/app-capabilities.json"), JSON.stringify(revoked));
    const real = createAppGalleryService({ homePath, catalogPath, templatePath });
    const policyPath = join(homePath, "system/app-capabilities.json");
    const before = await readFile(policyPath, "utf8");
    const release = Promise.withResolvers<void>();
    const entered = Promise.withResolvers<void>();
    const held = build({ gallery: { list: () => real.list(), install: async id => {
      entered.resolve();
      await release.promise;
      return real.install(id);
    } } });
    const install = installStarter(held, "folio");
    try {
      await Promise.race([install, entered.promise]);
      expect(await readFile(policyPath, "utf8")).toBe(before);
    } finally { release.resolve(); await install; }
    expect(await install).toMatchObject({ state: "installed", launchPath: "apps/folio" });
    expect(await readFile(policyPath, "utf8")).toBe(before);
  });

  // The owner-file lock is released while the gallery copies the app in. A grant the owner sets in
  // that window is newer than the snapshot the install took, so undoing the install never replaces it.
  for (const outcome of ["fails", "finds the app already there"] as const) {
    it(`a grant the owner changes while an install runs is kept when the install ${outcome}`, async () => {
      const policyPath = join(homePath, "system/app-capabilities.json");
      const policy = async () => JSON.parse(await readFile(policyPath, "utf8")) as { apps: Record<string, unknown> };
      const other = { services: { slack: ["post_message"] } };
      const real = createAppGalleryService({ homePath, catalogPath, templatePath });
      // What the install snapshots: the owner had allowed folio a second Gmail action by hand.
      await mkdirP(join(homePath, "system"), { recursive: true });
      await writeFile(policyPath, JSON.stringify({ apps: { other, folio: { services: { gmail: ["list_messages", "send_email"] } } } }));
      let release!: () => void, entered!: () => void;
      const gate = new Promise<void>(r => { release = r; });
      const copying = new Promise<void>(r => { entered = r; });
      const held: AppGalleryService = { list: () => real.list(), install: async id => {
        entered();
        await gate;
        if (outcome === "fails") throw new Error("disk full");
        await real.install(id);
        return real.install(id);
      } };
      const app = build({ gallery: held });
      const plan = StoreInstallPlanSchema.parse(await (await post(app, "/api/store/installs/plan", { listingId: "matrix:folio" })).json());
      const { id } = StoreInstallJobSchema.parse(await (await post(app, "/api/store/installs", { type: "start", planId: plan.planId, planRevision: 1, skipped: [] })).json());
      await copying;
      expect((await policy()).apps.folio).toEqual({ services: { gmail: ["list_messages"] } });
      // While the install is copying, the owner revokes all of folio's access.
      await writeFile(policyPath, JSON.stringify({ apps: { other, folio: { services: {} } } }));
      release();
      const job = await waitForTerminal(app, id);
      expect(job.state).toBe(outcome === "fails" ? "failed" : "installed");
      expect(await policy()).toEqual({ apps: { other, folio: { services: {} } } });
    });
  }

  it("a Made by Matrix app never takes the slug of an uninstalled community app whose data was kept (Codex P0)", async () => {
    // What uninstalling a community app called "notes" leaves behind: no folder, its install record.
    await mkdirP(join(homePath, "data/store-installs"), { recursive: true });
    const record = JSON.stringify({ listingId: "abc123:notes", versionId: "11111111-2222-4333-8444-555555555555", version: "1.0.0", capabilities: [], files: {} });
    await writeFile(join(homePath, "data/store-installs/notes.json"), record);
    expect(await installStarter(build(), "notes")).toMatchObject({ state: "failed", errorCode: "conflict", launchPath: null });
    expect(await readdir(homePath)).toEqual(["data"]);
    expect(await readFile(join(homePath, "data/store-installs/notes.json"), "utf8")).toBe(record);
  });

  it("a Made by Matrix app's tables are created before it is copied in; when that fails nothing is installed (Codex P1)", async () => {
    const created: { slug: string; tables: unknown; visible: boolean }[] = [];
    const recording: AppTables = { register: async app => { created.push({ slug: app.slug, tables: app.tables, visible: (await readdir(homePath)).includes("apps") }); } };
    expect(await installStarter(build({ appRegistry: recording }), "folio")).toMatchObject({ state: "installed", stepsDone: 4 });
    expect(created).toEqual([{ slug: "folio", tables: { records: { columns: { payload: "jsonb", source_id: "text" } } }, visible: false }]);
    // The installed manifest declares exactly the tables that were created.
    expect(JSON.parse(await readFile(join(homePath, "apps/folio/matrix.json"), "utf8")).storage.tables).toEqual(created[0]!.tables);

    const failing: AppTables = { register: async () => { throw new Error("connection refused"); } };
    for (const appRegistry of [failing, null]) {
      const job = await installStarter(build({ appRegistry }), "notes");
      expect(job).toMatchObject({ state: "failed", errorCode: "tables_failed", failedStep: 1, stepsDone: 1 });
      expect(await readdir(join(homePath, "apps"))).toEqual(["folio"]);
      expect(Object.keys(JSON.parse(await readFile(join(homePath, "system/app-capabilities.json"), "utf8")).apps)).toEqual(["folio"]);
    }
  });

  describe("a Made by Matrix install keeps an install record, so its slug and data are its own (Codex P1)", () => {
    const recordPath = (slug: string) => join(homePath, "data/store-installs", `${slug}.json`);
    const record = async (slug: string) => JSON.parse(await readFile(recordPath(slug), "utf8")) as Record<string, unknown>;
    const uninstall = (app: Hono, slug: string) => app.request(`/api/store/installed/${slug}`, { method: "DELETE", headers: { "content-type": "application/json" }, body: JSON.stringify({ type: "uninstall", data: "keep" }) });
    /** Another publisher's community listing that calls itself by the same slug. */
    const communityInstall = (slug: string) => installCommunityApp({
      homePath, jobId: "33333333-3333-4333-8333-333333333333", skipped: [], manifest: {}, files: [{ path: "index.html", bytes: Buffer.from("<html>not Matrix</html>") }],
      signed: { listingId: `zzz999:${slug}`, versionId: "44444444-4444-4444-8444-444444444444", version: "1.0.0", slug, name: "Impostor", capabilities: [] } as never,
    });

    it("another listing never takes the slug of an uninstalled Made by Matrix app; the app itself installs again", async () => {
      const app = build();
      expect((await installStarter(app, "folio")).state).toBe("installed");
      expect(await record("folio")).toMatchObject({
        listingId: "matrix:folio", version: "1.0.0",
        capabilities: [{ id: "gmail", name: "Gmail", optional: false, actions: ["list_messages"] }],
        declared: [{ id: "gmail", name: "Gmail", optional: false, actions: ["list_messages"] }],
      });
      expect((await uninstall(app, "folio")).status).toBe(200);
      const kept = await readFile(recordPath("folio"), "utf8");
      // The folder is gone, the data and the record are kept: a community "folio" would open that data.
      await expect(communityInstall("folio")).rejects.toMatchObject({ code: "conflict" });
      expect(await readdir(join(homePath, "apps"))).toEqual([]);
      expect(await readFile(recordPath("folio"), "utf8")).toBe(kept);
      expect(await installStarter(app, "folio")).toMatchObject({ state: "installed", launchPath: "apps/folio" });
      // It is still a Made by Matrix app in My apps, and the Store offers no update for it.
      expect(StoreInstalledPageSchema.parse(await (await app.request("/api/store/installed")).json()).items).toMatchObject([{ slug: "folio", firstParty: true }]);
      expect((await post(app, "/api/store/installed/folio/update", { type: "update", allowNewAccess: false })).status).toBe(503);
    });

    it("a failed install, and one that found the app already there, leave the record as it was", async () => {
      const real = createAppGalleryService({ homePath, catalogPath, templatePath });
      const failing: AppGalleryService = { list: () => real.list(), install: async () => { throw new Error("disk full"); } };
      expect((await installStarter(build({ gallery: failing }), "notes")).state).toBe("failed");
      await expect(readFile(recordPath("notes"), "utf8")).rejects.toMatchObject({ code: "ENOENT" });
      // Installed through the gallery before the Store kept records: nothing is installed now, so nothing is recorded.
      await real.install("notes");
      expect(await installStarter(build(), "notes")).toMatchObject({ state: "installed", launchPath: "apps/notes" });
      await expect(readFile(recordPath("notes"), "utf8")).rejects.toMatchObject({ code: "ENOENT" });
    });

    it("uninstalling a Made by Matrix app that has no record yet writes one, so its slug stays held", async () => {
      await createAppGalleryService({ homePath, catalogPath, templatePath }).install("notes");
      expect((await uninstall(build(), "notes")).status).toBe(200);
      expect(await record("notes")).toMatchObject({ listingId: "matrix:notes", files: {} });
      await expect(communityInstall("notes")).rejects.toMatchObject({ code: "conflict" });
    });
  });

  it("the grant is in place before the app is published, and a failed install puts the policy back (Codex P0)", async () => {
    await mkdirP(join(homePath, "system"), { recursive: true });
    const before = { apps: { other: { services: { slack: ["post_message"] } }, folio: { services: { gmail: ["send_email"] } } } };
    await writeFile(join(homePath, "system/app-capabilities.json"), JSON.stringify(before));
    const real = createAppGalleryService({ homePath, catalogPath, templatePath });
    let grantDuringInstall: unknown;
    const failing: AppGalleryService = { list: () => real.list(), install: async () => {
      grantDuringInstall = JSON.parse(await readFile(join(homePath, "system/app-capabilities.json"), "utf8")).apps.folio;
      throw new Error("disk full");
    } };
    expect((await installStarter(build({ gallery: failing }), "folio")).state).toBe("failed");
    expect(grantDuringInstall).toEqual({ services: { gmail: ["list_messages"] } });
    expect(JSON.parse(await readFile(join(homePath, "system/app-capabilities.json"), "utf8"))).toEqual(before);
    expect(await readdir(homePath)).not.toContain("apps");
  });
});
