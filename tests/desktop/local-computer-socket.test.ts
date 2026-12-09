import { chmod, mkdir, mkdtemp, rm } from "node:fs/promises";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { createLocalComputerSocket } from "../../desktop/src/main/computers/local-computer-socket";

const binding = { ownerId: "owner-fixture", machineId: "0b9f3c1e-7a52-4d6f-9c3a-5e8b1f2a4d77",
  runtimeSlot: "owned-3fa91c07", revision: 1, connectionEpoch: 42, origin: "http://127.0.0.1:53817", gatewayVersion: "0.9.0" };
let home: string | undefined;
let server: Server | undefined;
afterEach(async () => {
  if (server) await new Promise<void>(resolve => server!.close(() => resolve()));
  if (home) await rm(home, { recursive: true, force: true });
  server = undefined;
  home = undefined;
});

async function nodeFixture(reply: (request: Record<string, unknown>) => string) {
  home = await mkdtemp(join(tmpdir(), "ws15-node-"));
  const dir = join(home, ".config/matrix-node");
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const socketPath = join(dir, "computer.sock");
  const requests: Record<string, unknown>[] = [];
  server = createServer(socket => {
    let line = "";
    socket.on("data", chunk => {
      line += chunk.toString();
      if (!line.endsWith("\n")) return;
      const request = JSON.parse(line);
      requests.push(request);
      socket.end(reply(request));
    });
  });
  await new Promise<void>(resolve => server!.listen(socketPath, resolve));
  await chmod(socketPath, 0o600);
  return { client: createLocalComputerSocket(home), requests, socketPath };
}

it("gets the verified session for the selected epoch and projects only public identity from status", async () => {
  const { client, requests } = await nodeFixture(({ op }) => JSON.stringify(op === "status"
    ? { v: 1, ok: true, state: "ready", ...binding, extra: "future-field" }
    : { v: 1, ok: true, binding, token: "fixture-token", expiresAt: new Date(Date.now() + 590_000).toISOString() }) + "\n");
  const identity = await client.status(binding.ownerId);
  expect(identity).toEqual({ ownerId: binding.ownerId, machineId: binding.machineId, runtimeSlot: binding.runtimeSlot,
    revision: 1, connectionEpoch: 42, gatewayVersion: "0.9.0" });
  expect(await client.session(identity!)).toMatchObject({ origin: binding.origin, token: "fixture-token" });
  expect(requests[1]).toEqual({ v: 1, op: "session", expect: { ownerId: binding.ownerId, machineId: binding.machineId,
    runtimeSlot: binding.runtimeSlot, connectionEpoch: 42 } });
});

it("refuses a session from a changed node or a non-loopback origin", async () => {
  let override = {};
  const { client } = await nodeFixture(() => JSON.stringify({ v: 1, ok: true, binding: { ...binding, ...override },
    expiresAt: new Date(Date.now() + 590_000).toISOString(), token: "fixture-token" }) + "\n");
  for (override of [{ connectionEpoch: 43 }, { revision: 2 }, { ownerId: "other-owner" }, { origin: "https://example.test" }]) {
    await expect(client.session(binding)).rejects.toThrow("Local computer unavailable");
  }
});

it("refuses another owner's status, an oversized reply and a socket accessible to other users", async () => {
  let reply = JSON.stringify({ v: 1, ok: true, state: "ready", ...binding }) + "\n";
  const { client, requests, socketPath } = await nodeFixture(() => reply);
  expect(await client.status("other-owner")).toBeNull();
  reply = "x".repeat(9000);
  await expect(client.status(binding.ownerId)).rejects.toThrow("Local computer unavailable");
  await chmod(socketPath, 0o666);
  await expect(client.status(binding.ownerId)).rejects.toThrow("Local computer unavailable");
  expect(requests).toHaveLength(2);
});
