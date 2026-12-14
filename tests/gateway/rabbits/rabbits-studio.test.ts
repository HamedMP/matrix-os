import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ChatAgentStore } from "../../../packages/gateway/src/chat/agent-store.js";
import { MissingRequestPrincipalError } from "../../../packages/gateway/src/request-principal.js";
import type { StudioV2StartupContext } from "../../../packages/gateway/src/server/studio-v2-startup.js";
import { STUDIO_V2_MODULES, runStudioV2Modules } from "../../../packages/gateway/src/server/studio-v2-startup.js";
import { createBotStateDatabase } from "../bots/bot-state-support.js";
import { OWNER } from "./support.js";

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0)) await cleanup(); });

function context(app: Hono, overrides: Partial<StudioV2StartupContext>): StudioV2StartupContext {
  return {
    app, env: { MATRIX_FLAGS: "studio_v2,studio_v2_rabbits" }, homePath: "/nonexistent", kysely: null, chatKysely: null, ownerKysely: null,
    ownerId: OWNER, ownerIds: [OWNER], handle: undefined, botServices: undefined,
    requirePrincipal: ((c: { req: { header(name: string): string | undefined } }) => {
      const userId = c.req.header("x-test-user");
      if (!userId) throw new MissingRequestPrincipalError();
      return { userId, source: "jwt" };
    }) as never,
    ...overrides,
  } as StudioV2StartupContext;
}

describe("ws6-rabbits Studio v2 module", () => {
  it("is registered once in the composer", () => {
    expect(STUDIO_V2_MODULES.filter((module) => module.id === "ws6-rabbits")).toHaveLength(1);
  });

  it("mounts the rabbit routes on the gateway app and closes cleanly", async () => {
    const database = await createBotStateDatabase();
    const home = await mkdtemp(join(tmpdir(), "matrix-rabbits-studio-"));
    await new ChatAgentStore({ homePath: home, db: database.db as never }).bootstrap();
    cleanups.push(async () => { await database.destroy(); await rm(home, { recursive: true, force: true }); });
    const app = new Hono();
    const module = STUDIO_V2_MODULES.find((entry) => entry.id === "ws6-rabbits")!;
    const started = await runStudioV2Modules(context(app, { chatKysely: database.db as never, homePath: home }), [module], { log: () => undefined });
    expect(started).toMatchObject({ started: ["ws6-rabbits"], failed: [] });
    const response = await app.request("/api/rabbits", { headers: { "x-test-user": OWNER } });
    expect(response.status).toBe(200);
    expect((await response.json() as { rabbits: Array<{ name: string }> }).rabbits.map((rabbit) => rabbit.name)).toEqual(["The rabbit"]);
    await started.close();
  });

  it("closes the runtime it built when its start finishes after the composer's deadline (Codex P1)", async () => {
    const { defineStudioV2Port } = await import("../../../packages/gateway/src/server/studio-v2-startup.js");
    const database = await createBotStateDatabase();
    const home = await mkdtemp(join(tmpdir(), "matrix-rabbits-late-"));
    await new ChatAgentStore({ homePath: home, db: database.db as never }).bootstrap();
    cleanups.push(async () => { await database.destroy(); await rm(home, { recursive: true, force: true }); });
    // Startup work that outlasts the deadline: the flag read before the migration is held until the composer gave up.
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    const gatePort = defineStudioV2Port<{ isEnabled(flag: string): Promise<boolean> }>("public-api.featureGate");
    const provider = { id: "ws2-test-gate", start: async (ctx: { ports: { provide(port: unknown, value: unknown): void } }) => {
      ctx.ports.provide(gatePort, { isEnabled: async () => { await held; return true; } });
    } };
    // The two things the runtime leaves running: its run-admission callback and its hourly sweeper.
    let admission: "never" | "connected" | "disconnected" = "never";
    const botServices = { rabbitInstructions: { connect: () => { admission = "connected"; return () => { admission = "disconnected"; }; } } };
    const HOUR = 60 * 60 * 1000;
    const sweepers = new Set<unknown>();
    const realSetInterval = globalThis.setInterval;
    const realClearInterval = globalThis.clearInterval;
    const setSpy = vi.spyOn(globalThis, "setInterval").mockImplementation(((handler: () => void, ms?: number, ...rest: unknown[]) => {
      const timer = realSetInterval(handler, ms, ...rest);
      if (ms === HOUR) sweepers.add(timer);
      return timer;
    }) as never);
    const clearSpy = vi.spyOn(globalThis, "clearInterval").mockImplementation(((timer?: unknown) => {
      sweepers.delete(timer);
      realClearInterval(timer as never);
    }) as never);
    cleanups.push(async () => { for (const timer of sweepers) realClearInterval(timer as never); setSpy.mockRestore(); clearSpy.mockRestore(); });
    const logged: Array<{ message: string; error: unknown }> = [];
    let settledLate!: () => void;
    const late = new Promise<void>((resolve) => { settledLate = resolve; });
    const app = new Hono();
    const module = STUDIO_V2_MODULES.find((entry) => entry.id === "ws6-rabbits")!;
    const started = await runStudioV2Modules(
      context(app, { chatKysely: database.db as never, homePath: home, env: {}, botServices: botServices as never }),
      [provider as never, module],
      { startTimeoutMs: 25, log: (message, _id, error) => { logged.push({ message, error }); if (logged.length === 2) settledLate(); } });
    expect(started).toMatchObject({ started: ["ws2-test-gate"], failed: ["ws6-rabbits"] });
    expect(String(logged[0]?.error)).toContain("did not start within 25 ms");
    // The gateway is serving. The module's start now finishes: migrations run, background work starts, mounting is refused.
    release();
    await late;
    expect(String(logged[1]?.error)).toContain("registered a route after startup ended");
    expect(admission).toBe("disconnected");
    expect(setSpy.mock.calls.filter(([, ms]) => ms === HOUR)).toHaveLength(1);
    expect(sweepers.size).toBe(0);
    expect((await app.request("/api/rabbits", { headers: { "x-test-user": OWNER } })).status).toBe(404);
    await started.close();
  });

  it("answers 503 unavailable, never 404, when there is no owner database", async () => {
    const app = new Hono();
    const module = STUDIO_V2_MODULES.find((entry) => entry.id === "ws6-rabbits")!;
    await runStudioV2Modules(context(app, {}), [module], { log: () => undefined });
    for (const path of ["/api/rabbits", "/api/rabbits/bot_0123456789abcdef", "/api/rabbits/drafts"]) {
      expect((await app.request(path)).status, path).toBe(503);
    }
  });
});

describe("flags through the composer port (D25)", () => {
  it("asks WS-2's gate at request time, migrating on the first enabled request, with no restart", async () => {
    const { defineStudioV2Port } = await import("../../../packages/gateway/src/server/studio-v2-startup.js");
    const database = await createBotStateDatabase();
    const home = await mkdtemp(join(tmpdir(), "matrix-rabbits-port-"));
    await new ChatAgentStore({ homePath: home, db: database.db as never }).bootstrap();
    cleanups.push(async () => { await database.destroy(); await rm(home, { recursive: true, force: true }); });
    let on = false;
    const app = new Hono();
    const gatePort = defineStudioV2Port<{ isEnabled(flag: string): Promise<boolean> }>("public-api.featureGate");
    // A provider module that runs first, like WS-2's.
    const provider = { id: "ws2-test-gate", start: async (ctx: { ports: { provide(port: unknown, value: unknown): void } }) => {
      ctx.ports.provide(gatePort, { isEnabled: async (flag: string) => on && (flag === "studio_v2" || flag === "studio_v2_rabbits") });
    } };
    const rabbitsModule = STUDIO_V2_MODULES.find((entry) => entry.id === "ws6-rabbits")!;
    // The env says off; the port must win anyway.
    const started = await runStudioV2Modules(context(app, { chatKysely: database.db as never, homePath: home, env: {} }), [provider as never, rabbitsModule], { log: () => undefined });
    expect((await app.request("/api/rabbits", { headers: { "x-test-user": OWNER } })).status).toBe(503);
    on = true;
    const response = await app.request("/api/rabbits", { headers: { "x-test-user": OWNER } });
    expect(response.status).toBe(200);
    await started.close();
  });

  it("falls back to the env stub, failing closed, when no port is provided", async () => {
    const app = new Hono();
    const database = await createBotStateDatabase();
    cleanups.push(async () => { await database.destroy(); });
    const rabbitsModule = STUDIO_V2_MODULES.find((entry) => entry.id === "ws6-rabbits")!;
    const started = await runStudioV2Modules(context(app, { chatKysely: database.db as never, env: {} }), [rabbitsModule], { log: () => undefined });
    cleanups.unshift(() => started.close());
    expect(started).toMatchObject({ started: ["ws6-rabbits"], failed: [] });
    expect((await app.request("/api/rabbits", { headers: { "x-test-user": OWNER } })).status).toBe(503);
  });

  it("honors a named opt-out after enabling all flags without a composer port", async () => {
    const database = await createBotStateDatabase();
    const home = await mkdtemp(join(tmpdir(), "matrix-rabbits-opt-out-"));
    await new ChatAgentStore({ homePath: home, db: database.db as never }).bootstrap();
    cleanups.push(async () => { await database.destroy(); await rm(home, { recursive: true, force: true }); });
    const app = new Hono();
    const module = STUDIO_V2_MODULES.find((entry) => entry.id === "ws6-rabbits")!;
    const started = await runStudioV2Modules(context(app, {
      chatKysely: database.db as never, homePath: home, env: { MATRIX_FLAGS: "all,-studio_v2_rabbits" },
    }), [module], { log: () => undefined });
    cleanups.unshift(() => started.close());
    expect(started).toMatchObject({ started: ["ws6-rabbits"], failed: [] });
    const response = await app.request("/api/rabbits", { headers: { "x-test-user": OWNER } });
    expect(response.status).toBe(503);
  });
});

describe("lazy migrations are single-flight", () => {
  it("runs migrations once for two concurrent first requests, and retries after a failure", async () => {
    const { runRabbitMigrations } = await import("../../../packages/gateway/src/rabbits/migrations.js");
    const { createRabbitHarness } = await import("./support.js");
    let on = false;
    let calls = 0;
    let release: () => void = () => undefined;
    const gateOpen = new Promise<void>((resolve) => { release = resolve; });
    const harness = await createRabbitHarness({
      featureGate: { isEnabled: async () => on },
      migrate: async (db) => {
        calls += 1;
        await gateOpen;
        return runRabbitMigrations(db);
      },
    });
    cleanups.push(() => harness.close());
    expect(calls).toBe(0);
    on = true;
    const first = harness.request("/api/rabbits");
    const second = harness.request("/api/rabbits");
    await new Promise((resolve) => setTimeout(resolve, 20));
    release();
    const [a, b] = await Promise.all([first, second]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect(calls).toBe(1);

    // A failure clears the shared promise: the startup attempt fails, the next request retries.
    const retry = await createRabbitHarness({
      featureGate: { isEnabled: async () => true },
      migrate: async (db) => { calls += 1; if (calls === 2) throw new Error("ledger busy"); return runRabbitMigrations(db); },
    });
    cleanups.push(() => retry.close());
    expect(calls).toBe(2);
    expect((await retry.request("/api/rabbits")).status).toBe(200);
    expect(calls).toBe(3);
  });
});
