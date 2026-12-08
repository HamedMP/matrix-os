import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PrivateStage } from "../../../packages/gateway/src/app-gallery/filesystem.js";
import { trashList } from "../../../packages/gateway/src/trash.js";
import { StoreInstallJobSchema, StoreInstallPlanSchema, type StoreInstallJob } from "../../../packages/contracts/src/store/index.js";
import { createTestPGlite } from "../../helpers/pglite-test-helper.js";
import { createAppDb, type AppDb } from "../../../packages/gateway/src/app-db.js";
import { createAppRegistry } from "../../../packages/gateway/src/app-db-registry.js";
import { createAppGalleryService, type AppGalleryService } from "../../../packages/gateway/src/app-gallery/service.js";
import { markAuthContextReady, setPlatformVerifiedPrincipal } from "../../../packages/gateway/src/request-principal.js";
import type { StoreInstallJobTiming } from "../../../packages/gateway/src/store/install-jobs.js";
import { ownerDatabaseHasStoreNamespace, type StoreNamespaceLookup } from "../../../packages/gateway/src/store/community-installer.js";
import { registerStoreRoutes } from "../../../packages/gateway/src/store/routes.js";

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
type BuildOptions = { gallery?: AppGalleryService; appRegistry?: AppTables | null; namespaceExists?: StoreNamespaceLookup; installJobTiming?: StoreInstallJobTiming };

const realGallery = () => createAppGalleryService({ homePath, catalogPath, templatePath });
function buildRuntime(options: BuildOptions = {}) {
  const app = new Hono();
  app.use("*", async (c, next) => { markAuthContextReady(c); setPlatformVerifiedPrincipal(c, "owner"); await next(); });
  const runtime = registerStoreRoutes(app, {
    installJobTiming: options.installJobTiming, homePath, ownerIds: ["owner"], env: { MATRIX_FLAGS: "all" } as NodeJS.ProcessEnv, platform: null,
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
