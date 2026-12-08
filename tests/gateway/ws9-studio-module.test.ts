import { describe, expect, it } from "vitest";
import { Hono } from "hono";
import { Kysely, PostgresAdapter, PostgresIntrospector, PostgresQueryCompiler } from "kysely";
import { startDesktopFilesStudio } from "../../packages/gateway/src/server/ws9-routes.js";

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
