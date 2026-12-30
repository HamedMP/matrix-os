import { createUnixSocketTempDir } from "../helpers/unix-socket-temp.js";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { TerminalRuntimeSocketClient } from "../../packages/terminal-runtime/src/socket-client.js";
import { TerminalRuntimeSocketServer } from "../../packages/terminal-runtime/src/socket-server.js";

const directories: string[] = [];
const servers: TerminalRuntimeSocketServer[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.close()));
  await Promise.all(directories.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

async function serve(engineStatus?: { status(): Promise<unknown> }) {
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
  return new TerminalRuntimeSocketClient({ socketPath });
}

const ready = {
  engine: "zellij",
  herdr: { ready: true, version: "0.1.23", managed: true },
  observedAt: "2026-12-08T01:00:00.000Z",
};

// Fault detected: the gateway cannot report which engine runs or whether herdr-core is ready.
describe("terminal runtime engine status over the socket", () => {
  it("returns the runtime's engine status", async () => {
    const client = await serve({ status: async () => ready });
    await expect(client.engineStatus()).resolves.toEqual(ready);
  });

  it("answers null from a runtime without an engine reporter", async () => {
    const client = await serve();
    await expect(client.engineStatus()).resolves.toBeNull();
  });

  it("rejects a malformed status instead of passing it to clients", async () => {
    const client = await serve({ status: async () => ({ ...ready, herdr: { ready: false, reason: "/etc/shadow" } }) });
    await expect(client.engineStatus()).rejects.toThrow();
  });
});
