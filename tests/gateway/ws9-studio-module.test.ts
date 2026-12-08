import { describe, expect, it } from "vitest";
import { Hono } from "hono";
import { Kysely, PostgresAdapter, PostgresIntrospector, PostgresQueryCompiler } from "kysely";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { KyselyPGlite } from "kysely-pglite";
import { startDesktopFilesStudio } from "../../packages/gateway/src/server/ws9-routes.js";
import { createFileTagsRecentsRepository } from "../../packages/gateway/src/files/tags-recents-repository.js";
import { notifyFilesMoved } from "../../packages/gateway/src/files/files-moved.js";

// Detects: WS-9's Studio v2 module mounting routes before a fallible step, so a
// storage failure would throw with live routes left behind (Hono cannot unmount).
describe("WS-9 Studio v2 module start order", () => {
  it("still starts, without tags and recents, when their storage cannot bootstrap", async () => {
    // A database that is down: every connection attempt fails.
    const kysely = new Kysely<any>({
      dialect: {
        createAdapter: () => new PostgresAdapter(),
        createDriver: () => ({
          init: async () => undefined,
          acquireConnection: async () => { throw new Error("connect ECONNREFUSED"); },
          beginTransaction: async () => undefined,
          commitTransaction: async () => undefined,
          rollbackTransaction: async () => undefined,
          releaseConnection: async () => undefined,
          destroy: async () => undefined,
        }),
        createIntrospector: (db) => new PostgresIntrospector(db),
        createQueryCompiler: () => new PostgresQueryCompiler(),
      },
    });
    const app = new Hono();
    const ctx = {
      app,
      upgradeWebSocket: () => async () => undefined,
      requirePrincipal: () => ({ userId: "owner-1" }),
      env: { MATRIX_FLAGS: "all" },
      homePath: "/nonexistent-ws9-home",
      kysely,
      ownerId: undefined,
      watcher: undefined,
      osViewState: null,
      broadcastToOwner: () => undefined,
      ports: { provide: () => undefined, get: () => null, clear: () => undefined },
    } as never;
    const handle = await startDesktopFilesStudio(ctx);
    expect((await app.request("/api/ws9/flags")).status).toBe(200);
    expect((await app.request("/api/files/tags?tag=red")).status).toBe(404);
    await handle?.close();
  });
});

// Detects: tags and Recent entries staying at the old path when a file is renamed
// by anything other than the Files window (the rename API, a batch rename).
describe("WS-9 tags and recents follow every gateway rename", () => {
  it("listens for moves while the module runs, and a batch rename reports them", async () => {
    const homePath = mkdtempSync(join(tmpdir(), "ws9-module-"));
    const pglite = await KyselyPGlite.create();
    const kysely = new Kysely<any>({ dialect: pglite.dialect });
    try {
      writeFileSync(join(homePath, "a.md"), "a");
      const app = new Hono();
      const handle = await startDesktopFilesStudio({
        app,
        upgradeWebSocket: () => async () => undefined,
        requirePrincipal: () => ({ userId: "owner-1" }),
        env: { MATRIX_FLAGS: "all" },
        homePath,
        kysely,
        ownerId: undefined,
        watcher: undefined,
        osViewState: null,
        broadcastToOwner: () => undefined,
        ports: { provide: () => undefined, get: () => null, clear: () => undefined },
      } as never);
      const repository = createFileTagsRecentsRepository(kysely);
      await repository.setTag("owner-1", "a.md", "red", true);
      const renamed = await app.request("/api/files/jobs/batch-rename", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ folder: "", renames: [{ from: "a.md", to: "b.md" }] }) });
      expect(renamed.status).toBe(200);
      expect((await repository.filesWithTag("owner-1", "red")).tags.map((entry) => entry.path)).toEqual(["b.md"]);
      // The file routes (mounted outside this module) reach the same listener.
      await notifyFilesMoved("owner-1", [{ from: "b.md", to: "c.md" }]);
      expect((await repository.filesWithTag("owner-1", "red")).tags.map((entry) => entry.path)).toEqual(["c.md"]);
      await handle?.close();
      await notifyFilesMoved("owner-1", [{ from: "c.md", to: "d.md" }]);
      expect((await repository.filesWithTag("owner-1", "red")).tags.map((entry) => entry.path)).toEqual(["c.md"]);
    } finally {
      await kysely.destroy();
      rmSync(homePath, { recursive: true, force: true });
    }
  });
});

describe("WS-9 flags through the composer's feature gate (D25)", () => {
  function moduleCtx(app: Hono, gate: { isEnabled(flag: string): Promise<boolean> } | null, env: Record<string, string> = {}) {
    let provided = gate;
    return {
      ctx: {
        app,
        upgradeWebSocket: () => async () => undefined,
        requirePrincipal: () => ({ userId: "owner-1" }),
        env,
        homePath: "/nonexistent-ws9-home",
        kysely: null,
        ownerId: undefined,
        watcher: undefined,
        osViewState: null,
        broadcastToOwner: () => undefined,
        ports: { provide: () => undefined, get: (port: { id: string }) => port.id === "public-api.featureGate" ? provided : null, clear: () => undefined },
      } as never,
      swap: (next: typeof gate) => { provided = next; },
    };
  }
  const flags = async (app: Hono) => ((await (await app.request("/api/ws9/flags")).json()) as { flags: Record<string, boolean> }).flags;

  it("answers from the gate, read at request time, even when MATRIX_FLAGS says otherwise", async () => {
    const app = new Hono();
    const on = new Set(["studio_v2", "studio_v2_ws9"]);
    const { ctx, swap } = moduleCtx(app, { isEnabled: async (flag) => on.has(flag) }, { MATRIX_FLAGS: "-studio_v2" });
    const handle = await startDesktopFilesStudio(ctx);
    expect(await flags(app)).toMatchObject({ studio_v2: true, studio_v2_ws9: true, ws9_routed_browser_kill: false });
    expect((await app.request("/api/files/versions?path=a.md")).status).not.toBe(503);
    // PostHog turns the workstream off: the next request sees it, no restart.
    on.delete("studio_v2_ws9");
    expect((await flags(app)).studio_v2_ws9).toBe(false);
    expect((await app.request("/api/files/versions?path=a.md")).status).toBe(503);
    // No gate provided: the MATRIX_FLAGS stub decides (here: off).
    swap(null);
    expect((await flags(app)).studio_v2).toBe(false);
    await handle?.close();
  });

  // Detects: an operator's MATRIX_WS9_FILE_TRANSFER=off that the renderers never hear about.
  it("reports the transfer kill switch as on when MATRIX_WS9_FILE_TRANSFER=off, whatever the gate says", async () => {
    const app = new Hono();
    const on = new Set(["studio_v2", "studio_v2_ws9"]);
    const { ctx } = moduleCtx(app, { isEnabled: async (flag) => on.has(flag) }, { MATRIX_WS9_FILE_TRANSFER: " OFF " });
    const handle = await startDesktopFilesStudio(ctx);
    expect(await flags(app)).toMatchObject({ studio_v2_ws9: true, ws9_file_transfer_kill: true, ws9_routed_browser_kill: false });
    await handle?.close();
  });

  it("fails closed when the gate throws: features off, kill switches on", async () => {
    const app = new Hono();
    const { ctx } = moduleCtx(app, { isEnabled: async () => { throw new Error("posthog down"); } }, { MATRIX_FLAGS: "all" });
    const handle = await startDesktopFilesStudio(ctx);
    expect(await flags(app)).toEqual({ studio_v2: false, studio_v2_ws9: false, ws9_routed_browser_kill: true, ws9_file_transfer_kill: true });
    expect((await app.request("/api/browser/route-tickets", { method: "POST" })).status).toBe(503);
    await handle?.close();
  });

  it("sends file-job product events through the composer's analytics port (enums only)", async () => {
    const app = new Hono();
    const captured: Array<[string, Record<string, unknown>]> = [];
    const { ctx } = moduleCtx(app, { isEnabled: async () => true });
    const ports = (ctx as { ports: { get: (port: { id: string }) => unknown } }).ports;
    const original = ports.get;
    ports.get = (port) => port.id === "gateway.productAnalytics" ? { capture: (event: string, props: Record<string, unknown>) => captured.push([event, props]) } : original(port);
    const handle = await startDesktopFilesStudio(ctx);
    const response = await app.request("/api/files/jobs/compress", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ paths: ["a.md"] }) });
    expect(response.status).toBe(404);
    expect(captured).toEqual([["ws9_file_job", { kind: "compress", outcome: "not_found" }]]);
    await handle?.close();
  });
});
