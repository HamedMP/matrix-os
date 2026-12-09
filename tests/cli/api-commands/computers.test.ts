import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { serve, type ServerType } from "@hono/node-server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { computersCommand } from "../../../packages/sync-client/src/cli/commands/computers.js";
import { loginCommand } from "../../../packages/sync-client/src/cli/commands/login.js";
import { createClerkAuth } from "../../../packages/platform/src/clerk-auth.js";
import { insertUserMachine, type PlatformDB } from "../../../packages/platform/src/db.js";
import { createApp } from "../../../packages/platform/src/main.js";
import { cleanupProxyRoutingTest, setupProxyRoutingTest, stubOrchestrator } from "../../platform/proxy-routing-test-utils.js";

const originalHome = process.env.HOME;
let home = "";
let db: PlatformDB;
let server: ServerType | null = null;
const ls = (computersCommand.subCommands as Record<string, { run: (ctx: unknown) => Promise<void> }>).ls!;

async function startPlatform(): Promise<string> {
  const app = createApp({
    db, orchestrator: stubOrchestrator(), platformSecret: "platform-secret-123",
    clerkAuth: createClerkAuth({ verifyToken: vi.fn().mockResolvedValue({ sub: "user_alice" }) }),
    env: { ...process.env, MATRIX_FLAGS: "studio_v2,studio_v2_api" },
  });
  return await new Promise((resolve) => {
    server = serve({ fetch: (request) => app.fetch(new Request(request, { headers: { ...Object.fromEntries(request.headers), host: "app.matrix-os.com" } })), port: 0, hostname: "127.0.0.1" },
      (info) => resolve(`http://127.0.0.1:${info.port}`));
  });
}

beforeEach(async () => {
  process.exitCode = undefined;
  home = await mkdtemp(join(tmpdir(), "matrix-computers-cli-"));
  process.env.HOME = home;
  db = await setupProxyRoutingTest();
});
afterEach(async () => {
  process.env.HOME = originalHome;
  process.exitCode = undefined;
  vi.restoreAllMocks();
  await new Promise<void>((resolve) => { if (server) server.close(() => resolve()); else resolve(); });
  server = null;
  await cleanupProxyRoutingTest(db);
  await rm(home, { recursive: true, force: true });
});

describe("matrix computers ls", () => {
  it("prints exactly the computers.list items with --json", async () => {
    await insertUserMachine(db, {
      machineId: "m1", clerkUserId: "user_alice", handle: "alice-primary", runtimeSlot: "primary", status: "running",
      hetznerServerId: 1, publicIPv4: "203.0.113.10", imageVersion: "v2026.12.01", serverType: "cpx22", provisionedAt: "2026-12-01T00:00:00.000Z",
    });
    const platform = await startPlatform();
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    await loginCommand.run!({ args: { dev: true, json: true } } as never);
    const logs: string[] = [];
    vi.spyOn(console, "log").mockImplementation((line?: unknown) => { logs.push(String(line)); });
    const errors: string[] = [];
    vi.spyOn(console, "error").mockImplementation((line?: unknown) => { errors.push(String(line)); });
    process.exitCode = undefined;
    await ls.run({ args: { dev: true, platform, json: true } });
    expect(errors).toEqual([]);
    expect(process.exitCode ?? 0).toBe(0);
    const out = JSON.parse(logs.at(-1)!);
    expect((out.data ?? out).items).toEqual([expect.objectContaining({ runtimeSlot: "primary", gatewayPath: "/vm/alice-primary", kind: "customer" })]);
  });

  it("points owners with no visible computers to onboarding", async () => {
    const platform = await startPlatform();
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    await loginCommand.run!({ args: { dev: true, json: true } } as never);
    await ls.run({ args: { dev: true, platform } });
    expect(log).toHaveBeenCalledWith("No computers are visible to this login. Run `mos login` to see your account’s setup options.");
  });

  it("exits 3 without a login", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    await ls.run({ args: { dev: true, platform: "http://127.0.0.1:9", json: true } });
    expect(process.exitCode).toBe(3);
  });
});
