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
import { startComputerIdentities } from "../../../packages/platform/src/computer-identities/startup.js";
import { migrateComputerIdentities } from "../../../packages/platform/src/computer-identities/migration.js";
import { clearPlatformOperationHandlers } from "../../../packages/platform/src/public-api/operation-handlers.js";
import { cleanupProxyRoutingTest, setupProxyRoutingTest, stubOrchestrator } from "../../platform/proxy-routing-test-utils.js";

const originalHome = process.env.HOME;
let home = "";
let db: PlatformDB;
let server: ServerType | null = null;
const ls = (computersCommand.subCommands as Record<string, { run: (ctx: unknown) => Promise<void> }>).ls!;
const show = (computersCommand.subCommands as Record<string, { run: (ctx: unknown) => Promise<void> }>).show!;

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
  clearPlatformOperationHandlers();
  await rm(home, { recursive: true, force: true });
});

describe("matrix computers ls", () => {
  it("keeps the platform label and coordinates with an older platform", async () => {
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
    expect((out.data ?? out).items).toEqual([expect.objectContaining({ runtimeSlot: "primary", gatewayPath: "/vm/alice-primary", kind: "customer", label: "Main Computer" })]);
  });

  it("uses the signed-in owner's identity name in list and show, preserving routing coordinates", async () => {
    await insertUserMachine(db, {
      machineId: "m1", clerkUserId: "user_alice", handle: "alice-primary", runtimeSlot: "primary", status: "running",
      hetznerServerId: 1, publicIPv4: "203.0.113.10", imageVersion: "v2026.12.01", serverType: "cpx22", provisionedAt: "2026-12-01T00:00:00.000Z",
    });
    await migrateComputerIdentities(db.kysely as never);
    const identities = startComputerIdentities(db);
    for (const [owner, computerId, name] of [
      ["user_alice", "computer:primary", "Build Room"],
      ["user_alice", "device:another-install", "Office Laptop"],
      ["user_bob", "computer:primary", "Bob's Computer"],
    ] as const) {
      expect(await identities.set(owner, { computerId, name, baseRevision: 0 })).toMatchObject({ status: "committed" });
    }
    const platform = await startPlatform();
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    await loginCommand.run!({ args: { dev: true, json: true } } as never);
    const args = { dev: true, platform, json: true };
    const expected = { label: "Build Room", handle: "alice-primary", runtimeSlot: "primary", gatewayPath: "/vm/alice-primary" };
    await ls.run({ args });
    expect(JSON.parse(String(log.mock.lastCall?.[0])).data.items).toEqual([expect.objectContaining(expected)]);
    await show.run({ args: { ...args, computer: "primary" } });
    expect(JSON.parse(String(log.mock.lastCall?.[0])).data).toMatchObject(expected);
    await ls.run({ args: { ...args, json: false } });
    expect(log).toHaveBeenLastCalledWith(expect.stringMatching(/primary\s+customer\s+\S+\s+Build Room$/));
  });

  it("gives a sibling device name precedence over an earlier computer's themed fallback", async () => {
    await insertUserMachine(db, {
      machineId: "m1", clerkUserId: "user_alice", handle: "alice-primary", runtimeSlot: "primary", status: "running",
      hetznerServerId: 1, publicIPv4: "203.0.113.10", imageVersion: "v2026.12.01", serverType: "cpx22", provisionedAt: "2026-12-01T00:00:00.000Z",
    });
    await insertUserMachine(db, {
      machineId: "alice-laptop", clerkUserId: "user_alice", handle: "alice-primary", runtimeSlot: "owned-12345678",
      status: "running", provisioningClass: "owned", substrate: "owned", provisionedAt: "2026-12-01T00:00:00Z",
    });
    await db.executor.insertInto("owned_machine_links").values({
      machine_id: "alice-laptop", clerk_user_id: "user_alice", display_name: "Eclipse",
    }).execute();
    await migrateComputerIdentities(db.kysely as never);
    const identities = startComputerIdentities(db);
    expect(await identities.set("user_alice", {
      computerId: "device:another-install", name: "main computer", baseRevision: 0,
    })).toMatchObject({ status: "committed" });
    expect(await identities.setTheme("user_alice", { theme: "sky", baseRevision: 0 }))
      .toMatchObject({ status: "committed" });
    const platform = await startPlatform();
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    await loginCommand.run!({ args: { dev: true, json: true } } as never);
    const args = { dev: true, platform, json: true };
    await ls.run({ args });
    expect(JSON.parse(String(log.mock.lastCall?.[0])).data.items).toMatchObject([
      { runtimeSlot: "primary", label: "Galaxy" },
      { runtimeSlot: "owned-12345678", label: "Eclipse" },
    ]);
    await show.run({ args: { ...args, computer: "primary" } });
    expect(JSON.parse(String(log.mock.lastCall?.[0])).data.label).toBe("Galaxy");
    await show.run({ args: { ...args, computer: "owned-12345678" } });
    expect(JSON.parse(String(log.mock.lastCall?.[0])).data.label).toBe("Eclipse");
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
