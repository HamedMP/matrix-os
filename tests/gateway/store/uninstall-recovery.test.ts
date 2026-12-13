import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** What the test makes of the move to Trash: a stop before it, or right after it. */
const move = vi.hoisted(() => ({ stop: null as "before" | "after" | null }));
vi.mock("../../../packages/gateway/src/trash.js", async importOriginal => {
  const real = await importOriginal<typeof import("../../../packages/gateway/src/trash.js")>();
  return {
    ...real,
    fileDelete: async (...args: Parameters<typeof real.fileDelete>) => {
      if (move.stop === "before") throw new Error("gateway stopped");
      const moved = await real.fileDelete(...args);
      if (move.stop === "after") throw new Error("gateway stopped");
      return moved;
    },
  };
});

import { StoreInstalledPageSchema, StoreUninstallResultSchema } from "../../../packages/contracts/src/store/index.js";
import { createAppGalleryService } from "../../../packages/gateway/src/app-gallery/service.js";
import { markAuthContextReady, setPlatformVerifiedPrincipal } from "../../../packages/gateway/src/request-principal.js";
import { installCommunityApp } from "../../../packages/gateway/src/store/community-installer.js";
import { registerStoreRoutes } from "../../../packages/gateway/src/store/routes.js";
import { trashList } from "../../../packages/gateway/src/trash.js";

/**
 * Outcome: an uninstalled app never keeps a place in the capability policy (it holds 100 apps),
 * and its Undo still gets the grant back.
 * Fault (ENG-764 Codex r4 P1-12): the app went to Trash and then the gateway stopped, or the
 * grant could not be retired. The grant stayed, and My apps no longer listed the app to retry.
 */
const starter = { id: "folio", name: "Folio", collection: "personal", category: "Finance", description: "A ledger", tagline: "Your spending", icon: "wallet", accent: "forest", view: "finance", entity: "Expense", fields: [{ key: "amount", label: "Amount", kind: "money" }], services: [], importGoal: "Extract receipts", highlights: ["Currency totals"] };
const calendar = [{ id: "google_calendar", name: "Google Calendar", optional: false, actions: ["list_events"] }];
const granted = { services: { google_calendar: ["list_events"] } };
let root: string, homePath: string;
const closers: (() => Promise<void>)[] = [];

beforeEach(async () => {
  root = await mkdtemp(join(await realpath(tmpdir()), "matrix-store-uninstall-"));
  homePath = join(root, "home");
  await mkdir(homePath);
  await writeFile(join(root, "catalog.json"), JSON.stringify({ version: 1, apps: [starter] }));
});
afterEach(async () => {
  move.stop = null;
  for (const close of closers.splice(0).reverse()) await close();
  await rm(root, { recursive: true, force: true });
});

/** A gateway over the home; a second one is what a restart has: the files only. */
function gateway(): Hono {
  const app = new Hono();
  app.use("*", async (c, next) => { markAuthContextReady(c); setPlatformVerifiedPrincipal(c, "owner"); await next(); });
  const runtime = registerStoreRoutes(app, {
    installJobTiming: { shutdownMs: 50 }, homePath, ownerIds: ["owner"], env: { MATRIX_FLAGS: "all" } as NodeJS.ProcessEnv, platform: null,
    gallery: createAppGalleryService({ homePath, catalogPath: join(root, "catalog.json"), templatePath: join(root, "starter") }),
    appRegistry: null, computer: { name: "Maya's Matrix", version: "2026.12.1" },
  });
  closers.push(() => runtime.close());
  return app;
}
const communityInstall = (slug: string) => installCommunityApp({
  homePath, jobId: randomUUID(), skipped: [], manifest: {}, files: [{ path: "index.html", bytes: Buffer.from("<html>community</html>") }],
  signed: { listingId: `pub1:${slug}`, versionId: randomUUID(), version: "1.0.0", slug, name: "Community app", capabilities: calendar } as never,
});
const uninstall = (app: Hono, slug: string) => app.request(`/api/store/installed/${slug}`, { method: "DELETE", headers: { "content-type": "application/json" }, body: JSON.stringify({ type: "uninstall", data: "keep" }) });
const undo = (app: Hono, slug: string, token: { trashPath: string; entryId: string }) => app.request(`/api/store/installed/${slug}/restore`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ type: "restore", ...token }) });
const policyPath = () => join(homePath, "system/app-capabilities.json");
const policy = async () => (JSON.parse(await readFile(policyPath(), "utf8")) as { apps: Record<string, unknown> }).apps;
const record = async (slug: string) => JSON.parse(await readFile(join(homePath, "data/store-installs", `${slug}.json`), "utf8")) as Record<string, unknown>;
const myApps = async (app: Hono) => StoreInstalledPageSchema.parse(await (await app.request("/api/store/installed")).json()).items.map(item => item.slug);
async function journals(): Promise<string[]> {
  try { return await readdir(join(homePath, "data/store-staging/uninstalls")); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return []; throw error; }
}
async function trashedApp(slug: string): Promise<{ trashPath: string; entryId: string }> {
  const entry = (await trashList(homePath)).entries.find(item => item.originalPath === `apps/${slug}`);
  expect(entry?.entryId).toBeTruthy();
  return { trashPath: entry!.trashPath, entryId: entry!.entryId! };
}

describe.skipIf(process.platform !== "linux")("an uninstall that stopped half way is finished later (ENG-764 P1-12)", () => {
  it("a gateway that stopped right after the app went to Trash retires the grant at its next start; Undo still puts it back", async () => {
    await communityInstall("garden");
    const stopped = gateway();
    move.stop = "after";
    expect((await uninstall(stopped, "garden")).status).toBeGreaterThanOrEqual(500);
    move.stop = null;
    // The app is gone from the computer and from My apps, and its grant still holds a place.
    const token = await trashedApp("garden");
    expect(await policy()).toEqual({ garden: granted });

    const restarted = gateway();
    await vi.waitFor(async () => expect(await policy()).toEqual({}));
    expect(await myApps(restarted)).toEqual([]);
    expect(await record("garden")).toMatchObject({ listingId: "pub1:garden", retired: { entryId: token.entryId, grant: granted } });
    expect(await journals()).toEqual([]);

    expect((await undo(restarted, "garden", token)).status).toBe(200);
    expect(await policy()).toEqual({ garden: granted });
    expect(await myApps(restarted)).toEqual(["garden"]);
    expect(await record("garden")).not.toHaveProperty("retired");
  });

  it("a gateway that stopped before the move leaves the app installed with its grant", async () => {
    await communityInstall("garden");
    const stopped = gateway();
    move.stop = "before";
    expect((await uninstall(stopped, "garden")).status).toBeGreaterThanOrEqual(500);
    move.stop = null;
    const restarted = gateway();
    await vi.waitFor(async () => expect(await journals()).toEqual([]));
    expect(await myApps(restarted)).toEqual(["garden"]);
    expect(await policy()).toEqual({ garden: granted });
    expect(await record("garden")).not.toHaveProperty("retired");
    // And it uninstalls normally afterwards.
    expect((await uninstall(restarted, "garden")).status).toBe(200);
    expect(await policy()).toEqual({});
  });

  it("when the Trash was emptied before the restart, the grant leaves the policy with nothing kept for an Undo", async () => {
    await communityInstall("garden");
    const stopped = gateway();
    move.stop = "after";
    await uninstall(stopped, "garden");
    move.stop = null;
    await rm(join(homePath, ".trash"), { recursive: true, force: true });
    gateway();
    await vi.waitFor(async () => expect(await policy()).toEqual({}));
    expect(await record("garden")).toMatchObject({ listingId: "pub1:garden" });
    expect(await record("garden")).not.toHaveProperty("retired");
    expect(await journals()).toEqual([]);
  });

  it("a grant that could not be retired is retired by the next uninstall, without a restart", async () => {
    await communityInstall("garden");
    await communityInstall("meadow");
    const app = gateway();
    // A valid policy, written compactly by hand, that is over the size limit as the Store writes
    // it (indented): no entry can be taken out of it until the owner makes room.
    const live = JSON.parse(await readFile(policyPath(), "utf8")) as { apps: Record<string, unknown> };
    const fillers = Object.fromEntries(Array.from({ length: 40 }, (_, app) => [`filler-${app}`, { services: { gmail: Array.from({ length: 128 }, (_unused, action) => `a${action}`) } }]));
    await writeFile(policyPath(), JSON.stringify({ ...live, apps: { ...live.apps, ...fillers } }));
    const response = await uninstall(app, "garden");
    expect(response.status).toBe(200);
    const { undo: token } = StoreUninstallResultSchema.parse(await response.json());
    expect(await myApps(app)).toEqual(["meadow"]);
    expect(Object.keys(await policy())).toContain("garden");

    // The owner makes room; the next uninstall finishes the earlier one too.
    await writeFile(policyPath(), JSON.stringify(live));
    expect((await uninstall(app, "meadow")).status).toBe(200);
    expect(await policy()).toEqual({});
    expect(await record("garden")).toMatchObject({ retired: { entryId: token.entryId, grant: granted } });
    expect(await journals()).toEqual([]);
    // The Undo the owner was given still restores the app with exactly its grant.
    expect((await undo(app, "garden", { trashPath: token.trashPath, entryId: token.entryId })).status).toBe(200);
    expect(await policy()).toEqual({ garden: granted });
  });
});
