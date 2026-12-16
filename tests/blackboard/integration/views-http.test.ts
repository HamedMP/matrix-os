// Stack A integration test (spec 2797 → Tests that must exist). One real HTTP
// and WebSocket server, started through startBlackboard exactly as server.ts
// starts it, on a real Postgres engine (PGlite). Faults caught: wiring that
// unit tests miss, such as a write that commits but never reaches the
// subscribed client, or a conflict that is not visible over HTTP.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createServer, type AddressInfo } from "node:net";
import { serve, type ServerType } from "@hono/node-server";
import { createNodeWebSocket } from "@hono/node-ws";
import { Hono } from "hono";
import { Kysely } from "kysely";
import { KyselyPGlite } from "kysely-pglite";
import WebSocket from "ws";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startBlackboard } from "../../../packages/gateway/src/blackboard/startup.js";
import { moneyView } from "../fixtures/money-view.js";

async function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const probe = createServer().listen(0, () => {
      const { port } = probe.address() as AddressInfo;
      probe.close(() => resolve(port));
    });
  });
}

describe("blackboard over HTTP and WebSocket", () => {
  let server: ServerType;
  let base: string;
  let home: string;
  let close: () => Promise<void>;

  beforeAll(async () => {
    home = await mkdtemp(join(tmpdir(), "blackboard-integration-"));
    const app = new Hono();
    const { upgradeWebSocket, injectWebSocket } = createNodeWebSocket({ app });
    const kysely = new Kysely<any>({ dialect: (await KyselyPGlite.create()).dialect });
    const handle = await startBlackboard({
      app,
      upgradeWebSocket,
      kysely,
      homePath: home,
      ownerId: "user_a",
      getUserId: () => "user_a",
      env: { MATRIX_BLACKBOARD: "1" },
      log: { warn: () => undefined, error: () => undefined },
    });
    close = handle!.close;
    const port = await freePort();
    server = serve({ fetch: app.fetch, port });
    injectWebSocket(server);
    base = `http://127.0.0.1:${port}`;
  });

  afterAll(async () => {
    await close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(home, { recursive: true, force: true });
  });

  it("creates, patches over HTTP, pushes the revision to a subscribed socket, and mirrors to home/shell", async () => {
    const { id: _id, ...spec } = moneyView();
    const created = await fetch(`${base}/api/blackboard/views`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ kind: "app", name: "Money", spec }) });
    expect(created.status).toBe(201);
    const { id } = (await created.json()) as { id: string };

    const socket = new WebSocket(`${base.replace("http", "ws")}/ws/blackboard`);
    const frames: unknown[] = [];
    await new Promise<void>((resolve, reject) => {
      socket.on("message", (data) => {
        const frame = JSON.parse(String(data));
        frames.push(frame);
        if (frame.type === "ready") socket.send(JSON.stringify({ type: "view.subscribe", viewId: id }));
        if (frame.type === "view.subscribed") resolve();
      });
      socket.on("error", reject);
    });

    const patched = await fetch(`${base}/api/blackboard/views/${id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ baseRevision: 1, mutationId: "m_live", ops: [{ op: "replace", path: "/name", value: "Spending" }], summary: "Renamed" }),
    });
    expect(await patched.json()).toEqual({ revision: 2 });
    await expect.poll(() => frames.find((frame) => (frame as { type: string }).type === "view.patched"), { timeout: 2_000 }).toMatchObject({ viewId: id, revision: 2 });

    const stale = await fetch(`${base}/api/blackboard/views/${id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ baseRevision: 1, mutationId: "m_stale", ops: [{ op: "replace", path: "/name", value: "Late" }], summary: "Late" }),
    });
    expect(stale.status).toBe(409);

    const mirroredName = async () => {
      try {
        return JSON.parse(await readFile(join(home, "shell", "views", `${id}.json`), "utf8")).name;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
        throw error;
      }
    };
    await expect.poll(mirroredName, { timeout: 2_000 }).toBe("Spending");
    socket.close();
  });
});
