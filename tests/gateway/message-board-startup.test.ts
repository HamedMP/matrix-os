import { Hono } from "hono";
import { afterEach, describe, expect, it, vi } from "vitest";
import { registerMessageBoardGatewayRoutes } from "../../packages/gateway/src/server/message-board-gateway-routes.js";
import { startOwnerMessageBoard } from "../../packages/gateway/src/startup/message-board-startup.js";

afterEach(() => vi.restoreAllMocks());

// Fault detected (preview pr-3511): the board failed to start, the whole owner database fell back,
// the log named only the error class, and the viewer showed a generic "not reachable" forever.
describe("owner message board startup", () => {
  it("logs the real reason server-side and leaves the board off instead of failing owner startup", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const board = await startOwnerMessageBoard(async () => { throw new Error('permission denied for schema public'); });
    expect(board).toBeNull();
    expect(logged).toHaveBeenCalledWith(expect.stringContaining("[message-board] startup failed"), expect.stringContaining("permission denied for schema public"));
  });

  it("answers 503 board_unavailable, without internals, when the board is not running", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const app = new Hono();
    registerMessageBoardGatewayRoutes({ app, service: null });
    const response = await app.request("/api/board/boards");
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ reason: "board_unavailable" });
    expect(logged).toHaveBeenCalledWith(expect.stringContaining("[message-board] routes unavailable"));
  });
});

describe("board migration failures", () => {
  it("names the migration step and keeps the SQLSTATE in the startup log", async () => {
    const { Kysely } = await import("kysely");
    const { createTestPGlite } = await import("../helpers/pglite-test-helper.js");
    const { bootstrapMessageBoardDatabase } = await import("../../packages/gateway/src/message-board/database.js");
    const pglite = await createTestPGlite();
    const db = new Kysely<never>({ dialect: pglite.dialect });
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const failing = { version: 1, up: async () => { throw Object.assign(new Error("permission denied for schema public"), { code: "42501" }); } };
      expect(await startOwnerMessageBoard(() => bootstrapMessageBoardDatabase(db as never, [failing]))).toBeNull();
      expect(logged).toHaveBeenCalledWith(expect.stringContaining("startup failed"), "Error (42501): board migration v1: permission denied for schema public");
    } finally {
      await db.destroy();
    }
  });
});
