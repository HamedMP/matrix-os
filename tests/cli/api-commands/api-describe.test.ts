import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { serve, type ServerType } from "@hono/node-server";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { apiCommand, exitCodeFor } from "../../../packages/sync-client/src/cli/commands/api.js";
import { loginCommand } from "../../../packages/sync-client/src/cli/commands/login.js";
import { markAuthContextReady } from "../../../packages/gateway/src/request-principal";
import { unbindPublicApi } from "../../../packages/gateway/src/public-api/define-route";
import { registerPublicApi } from "../../../packages/gateway/src/public-api/register";

const originalHome = process.env.HOME;
let home = "";
let server: ServerType | null = null;

async function startGateway(env: Record<string, string>): Promise<string> {
  unbindPublicApi();
  const app = new Hono();
  app.use("*", async (c, next) => { markAuthContextReady(c); await next(); });
  registerPublicApi(app, { env, version: "7.0.0", terminal: null, terminalOwnerIds: [] });
  return await new Promise((resolve) => {
    server = serve({ fetch: app.fetch, port: 0, hostname: "127.0.0.1" }, (info) => resolve(`http://127.0.0.1:${info.port}`));
  });
}
const describeCommand = (apiCommand.subCommands as Record<string, { run: (ctx: unknown) => Promise<void> }>).describe!;
const openapiCommand = (apiCommand.subCommands as Record<string, { run: (ctx: unknown) => Promise<void> }>).openapi!;

beforeEach(async () => {
  process.exitCode = undefined;
  home = await mkdtemp(join(tmpdir(), "matrix-api-cli-"));
  process.env.HOME = home;
});
afterEach(async () => {
  process.env.HOME = originalHome;
  process.exitCode = undefined;
  vi.restoreAllMocks();
  unbindPublicApi();
  await new Promise<void>((resolve) => { if (server) server.close(() => resolve()); else resolve(); });
  server = null;
  await rm(home, { recursive: true, force: true });
});

describe("matrix api describe", () => {
  it("prints the exact system.describe output with --json", async () => {
    const gateway = await startGateway({ NODE_ENV: "test", MATRIX_FLAGS: "studio_v2,studio_v2_api" });
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    await loginCommand.run!({ args: { dev: true, json: true } } as never);
    const logs: string[] = [];
    vi.spyOn(console, "log").mockImplementation((line?: unknown) => { logs.push(String(line)); });
    await describeCommand.run({ args: { dev: true, gateway, json: true } });
    expect(process.exitCode ?? 0).toBe(0);
    const out = JSON.parse(logs.at(-1)!);
    expect(out.data ?? out).toMatchObject({ server: "gateway", version: "7.0.0", flags: { studio_v2_api: true } });
  });

  it("exits 6 when the API is switched off, and 3 without a login", async () => {
    const gateway = await startGateway({ NODE_ENV: "test" });
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    await describeCommand.run({ args: { dev: true, gateway, json: true } });
    expect(process.exitCode).toBe(3);
    await loginCommand.run!({ args: { dev: true, json: true } } as never);
    process.exitCode = undefined;
    // The owner can still read the description (it shows the API is off, spec E14); the API itself answers 503.
    await openapiCommand.run({ args: { dev: true, gateway, json: true } });
    expect(process.exitCode).toBe(6);
    process.exitCode = undefined;
    await describeCommand.run({ args: { dev: true, gateway, json: true } });
    expect(process.exitCode).toBeUndefined();
  });

  it("maps every error code to its exit code", () => {
    expect(["unauthorized", "not_found", "approval_required", "denied", "timeout", "offline", "unavailable", "invalid_request", "busy"].map(exitCodeFor))
      .toEqual([3, 4, 5, 5, 6, 6, 6, 2, 1]);
  });
});
