import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { StoreInstallJobSchema, StoreInstallPlanSchema, type StoreInstallJob } from "../../../packages/contracts/src/store/index.js";
import { createAppGalleryService, type AppGalleryService } from "../../../packages/gateway/src/app-gallery/service.js";
import { markAuthContextReady, setPlatformVerifiedPrincipal } from "../../../packages/gateway/src/request-principal.js";
import { registerStoreRoutes } from "../../../packages/gateway/src/store/routes.js";

const placeholder = "__MATRIX_APP_DEFINITION__";
const folio = { id: "folio", name: "Folio", collection: "personal", category: "Finance", description: "A ledger", tagline: "Your spending", icon: "wallet", accent: "forest", view: "finance", entity: "Expense", fields: [{ key: "amount", label: "Amount", kind: "money" }], services: [{ id: "gmail", name: "Gmail", actions: ["list_messages"] }], importGoal: "Extract receipts", highlights: ["Currency totals"] };
const notes = { ...folio, id: "notes", name: "Notes", services: [] };
let root: string, homePath: string, catalogPath: string, templatePath: string;

beforeEach(async () => {
  root = await mkdtemp(join(await realpath(tmpdir()), "matrix-store-install-"));
  homePath = join(root, "home"); catalogPath = join(root, "catalog.json"); templatePath = join(root, "starter");
  await mkdir(homePath); await mkdir(join(templatePath, "dist"), { recursive: true }); await mkdir(join(templatePath, "src"));
  await writeFile(catalogPath, JSON.stringify({ version: 1, apps: [folio, notes] }));
  await writeFile(join(templatePath, "dist/index.html"), `<script type="application/json" id="matrix-app-definition">${placeholder}</script>`);
  await writeFile(join(templatePath, "index.html"), `<script>${placeholder}</script>`);
  await writeFile(join(templatePath, "src/definition.json"), "{}");
  await writeFile(join(templatePath, "package.json"), '{"scripts":{"build":"vite build"}}');
});
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

function build(options: { gallery?: AppGalleryService; flags?: string; version?: string } = {}) {
  const app = new Hono();
  app.use("*", async (c, next) => { markAuthContextReady(c); setPlatformVerifiedPrincipal(c, "owner"); await next(); });
  const gallery = options.gallery ?? createAppGalleryService({ homePath, catalogPath, templatePath });
  registerStoreRoutes(app, { homePath, ownerIds: ["owner"], env: { MATRIX_FLAGS: options.flags ?? "all" } as NodeJS.ProcessEnv, platform: null, gallery, computer: () => ({ name: "Maya's Matrix", version: options.version ?? "2026.12.1" }) });
  return app;
}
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
});
