import { rm } from "node:fs/promises";
import { join } from "node:path";
import { Hono } from "hono";
import { afterEach, describe, expect, it } from "vitest";
import { createTerminalEngineRoutes, terminalEngineRuntimeFromSocket } from "../../packages/gateway/src/terminal/engine-routes.js";
import { studioV2TerminalsEnabled } from "../../packages/gateway/src/terminal/studio-v2-flag.js";
import { TerminalRuntimeSocketClient } from "../../packages/terminal-runtime/src/socket-client.js";
import { TerminalRuntimeSocketServer } from "../../packages/terminal-runtime/src/socket-server.js";
import { TerminalRuntimeError } from "../../packages/terminal-runtime/src/errors.js";
import { createUnixSocketTempDir } from "../helpers/unix-socket-temp.js";

const directories: string[] = [];
const servers: TerminalRuntimeSocketServer[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.close()));
  await Promise.all(directories.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

const READY = {
  engine: "zellij",
  herdr: { ready: true, version: "0.1.23", managed: true },
  observedAt: "2026-12-08T01:00:00.000Z",
};

async function runtimeClient(engineStatus?: { status(): Promise<unknown> }) {
  const directory = await createUnixSocketTempDir();
  directories.push(directory);
  const socketPath = join(directory, "terminal-runtime.sock");
  const server = new TerminalRuntimeSocketServer({
    socketPath,
    runtime: { listWorkspaces: async () => [] } as never,
    ...(engineStatus ? { engineStatus } : {}),
  });
  servers.push(server);
  await server.start();
  return new TerminalRuntimeSocketClient({ socketPath, timeoutMs: 2_000 });
}

function app(options: {
  runtime: { engineStatus(): Promise<unknown> };
  userId?: string;
  enabled?: boolean;
  owners?: string[];
}) {
  const hono = new Hono();
  hono.route("/api/terminal/engine", createTerminalEngineRoutes({
    runtime: options.runtime as never,
    getPrincipal: () => ({ userId: options.userId ?? "owner", source: "jwt" }),
    terminalOwnerIds: options.owners ?? ["owner"],
    enabled: () => options.enabled ?? true,
  }));
  return hono;
}

describe("GET /api/terminal/engine", () => {
  it('returns {engine:"zellij", herdr:{ready:true, version:"0.1.23"}} from the runtime', async () => {
    const client = await runtimeClient({ status: async () => READY });
    const res = await app({ runtime: client }).request("/api/terminal/engine");
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual(READY);
  });

  it("403 for a collaborator", async () => {
    const client = await runtimeClient({ status: async () => READY });
    const res = await app({ runtime: client, userId: "someone-else" }).request("/api/terminal/engine");
    expect(res.status).toBe(403);
    await expect(res.json()).resolves.toEqual({ error: "forbidden" });
  });

  it("503 runtime_unavailable when the runtime socket is down", async () => {
    const client = await runtimeClient({ status: async () => READY });
    await servers.splice(0)[0]!.close();
    const res = await app({ runtime: client }).request("/api/terminal/engine");
    expect(res.status).toBe(503);
    await expect(res.json()).resolves.toEqual({ error: "runtime_unavailable" });
  });

  it("reports a runtime without engine status as zellij with herdr not installed", async () => {
    const client = await runtimeClient();
    const res = await app({ runtime: client }).request("/api/terminal/engine");
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({ engine: "zellij", herdr: { ready: false, reason: "not_installed" } });
  });

  it("reads a pre-2772 runtime that refuses the op as herdr not installed, other failures stay 503", async () => {
    const legacy = terminalEngineRuntimeFromSocket({ engineStatus: async () => { throw new TerminalRuntimeError("invalid_request"); } });
    const ok = await app({ runtime: legacy }).request("/api/terminal/engine");
    expect(ok.status).toBe(200);
    await expect(ok.json()).resolves.toMatchObject({ herdr: { ready: false, reason: "not_installed" } });
    const broken = terminalEngineRuntimeFromSocket({ engineStatus: async () => { throw new TerminalRuntimeError("unavailable"); } });
    expect((await app({ runtime: broken }).request("/api/terminal/engine")).status).toBe(503);
  });

  it("503 unavailable while studio_v2_terminals is off, before touching the runtime", async () => {
    let touched = false;
    const res = await app({ runtime: { engineStatus: async () => { touched = true; return READY; } }, enabled: false })
      .request("/api/terminal/engine");
    expect(res.status).toBe(503);
    await expect(res.json()).resolves.toEqual({ error: "unavailable" });
    expect(touched).toBe(false);
  });

  it("503 misconfigured when the computer has no single owner", async () => {
    const client = await runtimeClient({ status: async () => READY });
    const res = await app({ runtime: client, owners: [] }).request("/api/terminal/engine");
    expect(res.status).toBe(503);
  });
});

describe("studio_v2_terminals dev flag", () => {
  it("needs both the umbrella flag and the workstream flag, or all", () => {
    expect(studioV2TerminalsEnabled({})).toBe(false);
    expect(studioV2TerminalsEnabled({ MATRIX_FLAGS: "studio_v2" })).toBe(false);
    expect(studioV2TerminalsEnabled({ MATRIX_FLAGS: "studio_v2, studio_v2_terminals" })).toBe(true);
    expect(studioV2TerminalsEnabled({ MATRIX_FLAGS: "all" })).toBe(true);
  });
});
