import { mkdir, mkdtemp, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StoreInstallJobSchema, StoreInstallPlanSchema, StoreInstallRecordSchema, StoreInstallSourceSchema, type StoreInstallJob } from "../../../packages/contracts/src/store/index.js";
import { createAppGalleryService } from "../../../packages/gateway/src/app-gallery/service.js";
import { markAuthContextReady, setPlatformVerifiedPrincipal } from "../../../packages/gateway/src/request-principal.js";
import { createStorePlatformClient } from "../../../packages/gateway/src/store/platform-client.js";
import { registerStoreRoutes, type StoreRuntime } from "../../../packages/gateway/src/store/routes.js";

/**
 * Outcome: a publisher's "where installs come from" shows where the owner really found the app.
 * Fault (ENG-764 Codex r8 P1-6): the install start carried no source and the report queue sent
 * the literal `other` for every install, so 50 installs from Search read "Other 100%".
 */
const PLACEHOLDER = "__MATRIX_APP_DEFINITION__";
const folio = { id: "folio", name: "Folio", collection: "personal", category: "Finance", description: "A ledger", tagline: "Your spending", icon: "wallet", accent: "forest", view: "finance", entity: "Expense", fields: [{ key: "amount", label: "Amount", kind: "money" }], services: [], importGoal: "Extract receipts", highlights: ["Currency totals"] };
const LISTING_ID = "matrix:folio";

let root: string, homePath: string;
let runtime: StoreRuntime | undefined;
/** The install reports the platform accepted, as it validates them. */
let reports: unknown[];
let platformDown: boolean;

beforeEach(async () => {
  root = await mkdtemp(join(await realpath(tmpdir()), "matrix-store-source-"));
  homePath = join(root, "home");
  await mkdir(homePath);
  await mkdir(join(root, "starter/dist"), { recursive: true });
  await mkdir(join(root, "starter/src"));
  await writeFile(join(root, "catalog.json"), JSON.stringify({ version: 1, apps: [folio] }));
  await writeFile(join(root, "starter/dist/index.html"), `<script type="application/json" id="matrix-app-definition">${PLACEHOLDER}</script>`);
  await writeFile(join(root, "starter/index.html"), `<script>${PLACEHOLDER}</script>`);
  await writeFile(join(root, "starter/src/definition.json"), "{}");
  await writeFile(join(root, "starter/package.json"), '{"scripts":{"build":"vite build"}}');
  reports = [];
  platformDown = false;
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});
afterEach(async () => { vi.restoreAllMocks(); await runtime?.close(); runtime = undefined; await rm(root, { recursive: true, force: true }); });

function gateway(): Hono {
  const platform = createStorePlatformClient({
    url: "http://platform.test", machine: { token: "t", handle: "maya" },
    fetchImpl: async (url, init) => {
      const path = decodeURIComponent(new URL(String(url)).pathname);
      if (path.endsWith("/store/switches")) return Response.json({ install: true, publish: true });
      if (path.endsWith("/store/orgs")) return Response.json({ items: [] });
      if (path.endsWith("/store/installs")) {
        if (platformDown) return Response.json({ error: "unavailable" }, { status: 503 });
        // The platform's own body schema: a source it does not know is a refused report.
        const body = StoreInstallRecordSchema.safeParse(JSON.parse(String(init?.body)));
        if (!body.success) return Response.json({ error: "invalid_request" }, { status: 400 });
        reports.push(body.data);
        return Response.json({ recorded: true });
      }
      return new Response(null, { status: 404 });
    },
  });
  const app = new Hono();
  app.use("*", async (c, next) => { markAuthContextReady(c); setPlatformVerifiedPrincipal(c, "owner"); await next(); });
  runtime = registerStoreRoutes(app, {
    homePath, ownerIds: ["owner"], env: { MATRIX_FLAGS: "all" } as NodeJS.ProcessEnv, platform, installJobTiming: { shutdownMs: 50 },
    gallery: createAppGalleryService({ homePath, catalogPath: join(root, "catalog.json"), templatePath: join(root, "starter") }),
    appRegistry: { register: async () => undefined }, computer: { name: "Maya's Matrix", version: "2026.12.1" },
  });
  return app;
}
const post = (app: Hono, path: string, body: unknown) => app.request(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
/** Plans and starts the install, with whatever the Store entry point adds to the start body. */
async function start(app: Hono, extra: Record<string, unknown>): Promise<Response> {
  const plan = StoreInstallPlanSchema.parse(await (await post(app, "/api/store/installs/plan", { listingId: LISTING_ID })).json());
  return post(app, "/api/store/installs", { type: "start", planId: plan.planId, planRevision: plan.planRevision, skipped: [], ...extra });
}
async function installed(app: Hono, response: Response): Promise<StoreInstallJob> {
  expect(response.status).toBe(202);
  let job = StoreInstallJobSchema.parse(await response.json());
  for (let i = 0; i < 300 && job.state !== "installed" && job.state !== "failed"; i += 1) {
    await new Promise(r => setTimeout(r, 10));
    job = StoreInstallJobSchema.parse(await (await app.request(`/api/store/installs/${job.id}`)).json());
  }
  expect(job.state).toBe("installed");
  return job;
}

describe.skipIf(process.platform !== "linux")("install source reaches the platform's install report (R-PS-3)", () => {
  it("an install started from Search is reported as search", async () => {
    const app = gateway();
    await installed(app, await start(app, { source: "search" }));
    await vi.waitFor(() => expect(reports).toEqual([{ listingId: LISTING_ID, source: "search" }]));
  });

  it("a start that names no source is reported as other", async () => {
    const app = gateway();
    await installed(app, await start(app, {}));
    await vi.waitFor(() => expect(reports).toEqual([{ listingId: LISTING_ID, source: "other" }]));
  });

  it("a source outside the platform's set is refused before anything is installed", async () => {
    const app = gateway();
    for (const source of ["newsletter", "", 7, "Search"]) {
      const refused = await start(app, { source });
      expect(refused.status, String(source)).toBe(400);
      expect(await refused.json()).toEqual({ error: "invalid_request" });
    }
    expect(await readdir(homePath)).not.toContain("apps");
    expect(reports).toEqual([]);
  });

  it("a report the platform could not take before a restart is delivered afterwards with its source", async () => {
    platformDown = true;
    const app = gateway();
    await installed(app, await start(app, { source: "category" }));
    await runtime!.close();
    expect(reports).toEqual([]);

    platformDown = false;
    gateway();
    await vi.waitFor(() => expect(reports).toEqual([{ listingId: LISTING_ID, source: "category" }]), { timeout: 4000 });
  });

  it("the Store's source ids are exactly the ones the platform records", () => {
    for (const source of StoreInstallSourceSchema.options) {
      expect(StoreInstallRecordSchema.parse({ listingId: LISTING_ID, source }).source).toBe(source);
    }
    expect(StoreInstallRecordSchema.parse({ listingId: LISTING_ID, source: "organization" }).source).toBe("other");
  });
});
