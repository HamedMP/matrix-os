import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { z } from "zod/v4";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { STORE_CLIENT_SHAPE_CURRENT, STORE_CLIENT_SHAPE_HEADER, StoreInstallJobSchema, StoreInstallPlanSchema, StoreInstalledAppSchema, StoreInstalledPageSchema } from "../../../packages/contracts/src/store/index.js";
import { createAppGalleryService } from "../../../packages/gateway/src/app-gallery/service.js";
import { markAuthContextReady, setPlatformVerifiedPrincipal } from "../../../packages/gateway/src/request-principal.js";
import { createStorePlatformClient } from "../../../packages/gateway/src/store/platform-client.js";
import { registerStoreRoutes, type StoreRuntime } from "../../../packages/gateway/src/store/routes.js";

/**
 * ENG-764 Codex r10 P1-2 (gateway half). Outcome: the Store opens whichever of the client (Desktop
 * app, Web shell) and the computer's gateway is the newer one.
 * Fault: the gateway added `org.versionId` to a blocked install plan and `pendingPublication` to
 * My apps, and a client from before them reads both answers strictly, so it lost the install
 * dialog and My apps on an updated computer. The gateway now adds them only for a client that
 * says it reads them (`x-matrix-store-client-shape: 2`).
 */
const PLACEHOLDER = "__MATRIX_APP_DEFINITION__";
const folio = { id: "folio", name: "Folio", collection: "personal", category: "Finance", description: "A ledger", tagline: "Your spending", icon: "wallet", accent: "forest", view: "finance", entity: "Expense", fields: [{ key: "amount", label: "Amount", kind: "money" }], services: [], importGoal: "Extract receipts", highlights: ["Currency totals"] };
const LISTING_ID = "matrix:folio";

/** The two answers as a client from before the additions reads them (the schemas at 8d98ea18fa). */
const FirstPlanSchema = StoreInstallPlanSchema.extend({
  org: z.strictObject({ id: z.string(), name: z.string(), decision: z.enum(["instant", "approval_required"]), reasons: z.array(z.string()) }).nullable(),
});
const FirstInstalledPageSchema = StoreInstalledPageSchema.extend({ items: z.array(StoreInstalledAppSchema.omit({ pendingPublication: true }).strict()) });

let root: string, homePath: string;
let runtime: StoreRuntime | undefined;
beforeEach(async () => {
  root = await mkdtemp(join(await realpath(tmpdir()), "matrix-store-client-shape-"));
  homePath = join(root, "home");
  await mkdir(homePath);
  await mkdir(join(root, "starter/dist"), { recursive: true });
  await mkdir(join(root, "starter/src"));
  await writeFile(join(root, "catalog.json"), JSON.stringify({ version: 1, apps: [folio] }));
  await writeFile(join(root, "starter/dist/index.html"), `<script type="application/json" id="matrix-app-definition">${PLACEHOLDER}</script>`);
  await writeFile(join(root, "starter/index.html"), `<script>${PLACEHOLDER}</script>`);
  await writeFile(join(root, "starter/src/definition.json"), "{}");
  await writeFile(join(root, "starter/package.json"), '{"scripts":{"build":"vite build"}}');
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});
afterEach(async () => { vi.restoreAllMocks(); await runtime?.close(); runtime = undefined; await rm(root, { recursive: true, force: true }); });

function build(decision: "instant" | "approval_required"): Hono {
  const platform = createStorePlatformClient({
    url: "http://platform.test", machine: { token: "t", handle: "maya" },
    fetchImpl: async url => {
      const target = new URL(String(url));
      const path = decodeURIComponent(target.pathname);
      if (path.endsWith("/store/switches")) return Response.json({ install: true, publish: true });
      if (path.endsWith("/store/orgs")) return Response.json({ items: [{ id: "org_acme", name: "Acme Studio", role: "member" }] });
      if (path.endsWith("/store/gate")) {
        const scopesDigest = target.searchParams.get("scopesDigest");
        return Response.json({ decision, risk: "low", reasons: [], versionId: target.searchParams.get("versionId"), ...(scopesDigest ? { scopesDigest } : {}) });
      }
      return new Response(null, { status: 404 });
    },
  });
  const app = new Hono();
  app.use("*", async (c, next) => { markAuthContextReady(c); setPlatformVerifiedPrincipal(c, "owner"); await next(); });
  runtime = registerStoreRoutes(app, {
    homePath, ownerIds: ["owner"], env: { MATRIX_FLAGS: "all" } as NodeJS.ProcessEnv, platform,
    gallery: createAppGalleryService({ homePath, catalogPath: join(root, "catalog.json"), templatePath: join(root, "starter") }),
    installJobTiming: { shutdownMs: 50 }, appRegistry: { register: async () => undefined }, computer: { name: "Maya's Matrix", version: "2026.12.1" },
  });
  return app;
}
const CURRENT = { [STORE_CLIENT_SHAPE_HEADER]: STORE_CLIENT_SHAPE_CURRENT };
const plan = async (app: Hono, headers: Record<string, string>) =>
  (await app.request("/api/store/installs/plan", { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify({ listingId: LISTING_ID }) })).json();

describe.skipIf(process.platform !== "linux")("the answer shape the gateway gives a Store client", () => {
  it("a blocked install plan names the judged release only for a client that reads it", async () => {
    const app = build("approval_required");

    const first = await plan(app, {});
    expect(FirstPlanSchema.safeParse(first).success).toBe(true);
    expect((first as { org: unknown }).org).toEqual({ id: "org_acme", name: "Acme Studio", decision: "approval_required", reasons: [] });

    const current = StoreInstallPlanSchema.parse(await plan(app, CURRENT));
    expect(current.org).toMatchObject({ decision: "approval_required", versionId: "matrix:folio@1.0.0" });

    // Any value but the current one is a client this gateway does not know: the first shape.
    expect(FirstPlanSchema.safeParse(await plan(app, { [STORE_CLIENT_SHAPE_HEADER]: "3" })).success).toBe(true);
  });

  it("My apps marks an unsettled app only for a client that reads the mark", async () => {
    const app = build("instant");
    const made = StoreInstallPlanSchema.parse(await plan(app, CURRENT));
    const started = await app.request("/api/store/installs", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ type: "start", planId: made.planId, planRevision: made.planRevision, skipped: [] }) });
    const id = StoreInstallJobSchema.parse(await started.json()).id;
    for (let i = 0; i < 200; i += 1) {
      if (StoreInstallJobSchema.parse(await (await app.request(`/api/store/installs/${id}`)).json()).state === "installed") break;
      await new Promise(r => setTimeout(r, 10));
    }
    // A checkpoint for the app that this build cannot read: its publication is undecided.
    await mkdir(join(homePath, "data/store-staging/checkpoints"), { recursive: true });
    await writeFile(join(homePath, "data/store-staging/checkpoints/folio.json"), JSON.stringify({ format: 99 }));

    const first = await (await app.request("/api/store/installed")).json();
    expect(FirstInstalledPageSchema.safeParse(first).success).toBe(true);
    expect((first as { items: { slug: string }[] }).items.map(item => item.slug)).toEqual(["folio"]);

    const current = StoreInstalledPageSchema.parse(await (await app.request("/api/store/installed", { headers: CURRENT })).json());
    expect(current.items.map(item => ({ slug: item.slug, pendingPublication: item.pendingPublication }))).toEqual([{ slug: "folio", pendingPublication: true }]);
  });
});
