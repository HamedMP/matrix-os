import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StoreInstallJobSchema, StoreInstallPlanSchema, type StoreInstallJob } from "../../../packages/contracts/src/store/index.js";
import { createAppGalleryService, type AppGalleryService } from "../../../packages/gateway/src/app-gallery/service.js";
import { markAuthContextReady, setPlatformVerifiedPrincipal } from "../../../packages/gateway/src/request-principal.js";
import { registerStoreRoutes } from "../../../packages/gateway/src/store/routes.js";
import { createStorePlatformClient, type StorePlatformClient } from "../../../packages/gateway/src/store/platform-client.js";

/**
 * What a Made by Matrix install checks between being accepted and becoming visible (ENG-764,
 * Codex round 10). The real gallery, job runner and routes; only the platform is scripted.
 */
const placeholder = "__MATRIX_APP_DEFINITION__";
const folio = { id: "folio", name: "Folio", collection: "personal", category: "Finance", description: "A ledger", tagline: "Your spending", icon: "wallet", accent: "forest", view: "finance", entity: "Expense", fields: [{ key: "amount", label: "Amount", kind: "money" }], services: [{ id: "gmail", name: "Gmail", actions: ["list_messages"] }], importGoal: "Extract receipts", highlights: ["Currency totals"] };
let root: string, homePath: string, catalogPath: string, templatePath: string;
const closers: (() => Promise<void> | void)[] = [];

beforeEach(async () => {
  root = await mkdtemp(join(await realpath(tmpdir()), "matrix-store-starter-guards-"));
  homePath = join(root, "home"); catalogPath = join(root, "catalog.json"); templatePath = join(root, "starter");
  await mkdir(homePath); await mkdir(join(templatePath, "dist"), { recursive: true }); await mkdir(join(templatePath, "src"));
  await writeFile(catalogPath, JSON.stringify({ version: 1, apps: [folio] }));
  await writeFile(join(templatePath, "dist/index.html"), `<script type="application/json" id="matrix-app-definition">${placeholder}</script>`);
  await writeFile(join(templatePath, "index.html"), `<script>${placeholder}</script>`);
  await writeFile(join(templatePath, "src/definition.json"), "{}");
  await writeFile(join(templatePath, "package.json"), '{"scripts":{"build":"vite build"}}');
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});
afterEach(async () => {
  vi.restoreAllMocks();
  for (const close of closers.splice(0).reverse()) await close();
  await rm(root, { recursive: true, force: true });
});

/** A platform whose only moving part is its switches answer. */
function switchPlatform(answer: { install: boolean }): StorePlatformClient {
  return createStorePlatformClient({
    url: "http://platform.test", machine: { token: "t", handle: "maya" },
    fetchImpl: async url => {
      const path = new URL(String(url)).pathname;
      if (path.endsWith("/store/switches")) return Response.json({ install: answer.install, publish: true });
      if (path.endsWith("/store/orgs")) return Response.json({ items: [] });
      return new Response(null, { status: 404 });
    },
  });
}

const realGallery = () => createAppGalleryService({ homePath, catalogPath, templatePath });
function gateway(options: { gallery?: AppGalleryService; platform?: StorePlatformClient; register?: () => Promise<void> } = {}): Hono {
  const app = new Hono();
  app.use("*", async (c, next) => { markAuthContextReady(c); setPlatformVerifiedPrincipal(c, "owner"); await next(); });
  const runtime = registerStoreRoutes(app, {
    installJobTiming: { shutdownMs: 50 }, homePath, ownerIds: ["owner"], env: { MATRIX_FLAGS: "all" } as NodeJS.ProcessEnv, platform: options.platform ?? null,
    gallery: options.gallery ?? realGallery(), appRegistry: { register: options.register ?? (async () => undefined) },
    computer: { name: "Maya's Matrix", version: "2026.12.1" },
  });
  closers.push(() => runtime.close());
  return app;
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
const plan = async (app: Hono) => StoreInstallPlanSchema.parse(await (await post(app, "/api/store/installs/plan", { listingId: "matrix:folio" })).json());
async function start(app: Hono, planId: string): Promise<StoreInstallJob> {
  const response = await post(app, "/api/store/installs", { type: "start", planId, planRevision: 1, skipped: [] });
  expect(response.status).toBe(202);
  return waitForTerminal(app, StoreInstallJobSchema.parse(await response.json()).id);
}
const installFolio = async (app: Hono) => start(app, (await plan(app)).planId);
const names = (path: string) => readdir(join(homePath, path)).catch((error: NodeJS.ErrnoException) => { if (error.code === "ENOENT") return [] as string[]; throw error; });
async function policyApps(): Promise<Record<string, unknown>> {
  try { return (JSON.parse(await readFile(join(homePath, "system/app-capabilities.json"), "utf8")) as { apps: Record<string, unknown> }).apps; }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return {}; throw error; }
}
const nothingInstalled = async () => {
  expect(await names("apps")).toEqual([]);
  expect(await policyApps()).toEqual({});
  expect(await names("data/store-installs")).toEqual([]);
};

describe.skipIf(process.platform !== "linux")("a Made by Matrix install and a journal nobody has decided (Codex r10 P1-3)", () => {
  /**
   * Outcome: after a rollback to an earlier Matrix in the middle of an install, the recovery
   * record the newer Matrix left is still there when the newer Matrix comes back.
   * Fault: start-up keeps a journal it cannot read, and then the starter worker provisions tables
   * and writes its own checkpoint over it (and removes it when it is done).
   */
  it("answers busy and leaves the journal, the database and the computer as they were", async () => {
    const journal = JSON.stringify({ slug: "folio", listingId: "matrix:folio", format: 3, steps: [{ wrote: "grant" }] });
    await mkdir(join(homePath, "data/store-staging/checkpoints"), { recursive: true });
    await writeFile(join(homePath, "data/store-staging/checkpoints/folio.json"), journal);
    const register = vi.fn(async () => undefined);
    const app = gateway({ register });

    expect(await installFolio(app)).toMatchObject({ state: "failed", errorCode: "busy", launchPath: null });

    expect(await readFile(join(homePath, "data/store-staging/checkpoints/folio.json"), "utf8")).toBe(journal);
    expect(register).not.toHaveBeenCalled();
    await nothingInstalled();
  });
});

describe.skipIf(process.platform !== "linux")("a Made by Matrix install whose bundle changed since its plan (Codex r10 P2-2)", () => {
  /**
   * Outcome: a starter is installed with exactly the access the owner (and their org) reviewed
   * for the code that is copied.
   * Fault: the job grants from the listing saved with its plan, and the gallery copies whatever
   * the bundle holds under that name now. After a Matrix update between the two, the app on the
   * computer is the new code with the old plan's grant.
   */
  it("fails as changed, with nothing installed, so the owner reviews the current release", async () => {
    const register = vi.fn(async () => undefined);
    const app = gateway({ register });
    const reviewed = await plan(app);
    // Matrix was updated while the install waited: the bundled starter now declares more access.
    await writeFile(catalogPath, JSON.stringify({ version: 1, apps: [{ ...folio, services: [{ id: "gmail", name: "Gmail", actions: ["list_messages", "send_message"] }] }] }));

    expect(await start(app, reviewed.planId)).toMatchObject({ state: "failed", errorCode: "changed", launchPath: null });

    expect(register).not.toHaveBeenCalled();
    await nothingInstalled();
  });

  it("installs when the bundle is the one the plan was made for", async () => {
    const app = gateway();
    expect(await installFolio(app)).toMatchObject({ state: "installed", launchPath: "apps/folio" });
    expect(await policyApps()).toEqual({ folio: { services: { gmail: ["list_messages"] } } });
  });
});

describe.skipIf(process.platform !== "linux")("a Made by Matrix install and a pause that arrives while it copies (Codex r9 P1-6, r10)", () => {
  /**
   * Outcome: once installs are paused for this owner, no starter becomes visible.
   * Fault: the last switch check ran when the publication took the owner-file lock, before the
   * template was read and copied; a pause during that work was followed by the manifest that makes
   * the app visible.
   */
  it("is asked again right before the app becomes visible: nothing is published, and the job says paused", async () => {
    const answer = { install: true };
    const real = realGallery();
    // Installs are switched off right after the publication's first check under the lock passed.
    const gallery: AppGalleryService = {
      list: () => real.list(), recoverIncomplete: id => real.recoverIncomplete(id),
      install: (id, options) => real.install(id, { ...options, authorize: async () => { await options?.authorize?.(); answer.install = false; } }),
    };
    const app = gateway({ gallery, platform: switchPlatform(answer) });

    expect(await installFolio(app)).toMatchObject({ state: "failed", errorCode: "paused", launchPath: null });

    await nothingInstalled();
    expect(await names("data/store-staging/checkpoints")).toEqual([]);
  });
});
