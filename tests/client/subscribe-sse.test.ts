import { serve, type ServerType } from "@hono/node-server";
import { Hono } from "hono";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createMatrixClient, MatrixClientError } from "@matrix-os/client";
import { createStreamReplayLog, type PublicSseEvent } from "@matrix-os/contracts/public-api";
import { markAuthContextReady } from "../../packages/gateway/src/request-principal";
import { unbindPublicApi } from "../../packages/gateway/src/public-api/define-route";
import { registerPublicApi } from "../../packages/gateway/src/public-api/register";
import { registerStreamSource } from "../../packages/gateway/src/public-api/streams";

let server: ServerType | null = null;
let stopApi: (() => Promise<void>) | undefined;
afterEach(async () => {
  await stopApi?.();
  stopApi = undefined;
  unbindPublicApi();
  await new Promise<void>((resolve) => { if (server) server.close(() => resolve()); else resolve(); });
  server = null;
});

async function start() {
  unbindPublicApi();
  const app = new Hono();
  app.use("*", async (c, next) => { markAuthContextReady(c); await next(); });
  const api = registerPublicApi(app, { env: { NODE_ENV: "test", MATRIX_FLAGS: "studio_v2,studio_v2_api" }, terminal: null, terminalOwnerIds: [] });
  stopApi = () => api.close();
  const log = createStreamReplayLog<PublicSseEvent<"terminal.events">>({ epoch: "e1" });
  const listeners = new Set<(frame: ReturnType<typeof log.append>) => void>();
  registerStreamSource("terminal.events", {
    log: () => log,
    subscribe: (_principal, listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
  });
  const ref = { workspaceId: `tws_${"a".repeat(32)}`, tabId: `tt_${"b".repeat(32)}` };
  const append = (n: number) => {
    const frame = log.append({ kind: "title", ref, name: String(n) });
    for (const listener of listeners) listener(frame);
  };
  const url: string = await new Promise((resolve) => { server = serve({ fetch: app.fetch, port: 0, hostname: "127.0.0.1" }, (info) => resolve(`http://127.0.0.1:${info.port}`)); });
  const disconnect = () => {
    if (server && "closeAllConnections" in server) server.closeAllConnections();
  };
  return { url, append, log, disconnect, listeners };
}

describe("client.subscribe over SSE (S5)", () => {
  // Fault: a stream drop loses or repeats events, or never reconnects.
  it("replays from the cursor, goes live, and resumes after the server drops every stream", async () => {
    const world = await start();
    world.append(1);
    const after = world.log.head();
    world.append(2);
    const seen: number[] = [];
    const client = createMatrixClient({ platformUrl: "", gatewayUrl: world.url, auth: { kind: "session" } });
    const sub = client.subscribe("terminal.events", { after, onEvent: (event) => { if (event.kind === "title") seen.push(Number(event.name)); }, resync: vi.fn(async () => world.log.head()) });
    await vi.waitFor(() => expect(seen).toEqual([2]));
    await vi.waitFor(() => expect(world.listeners.size).toBe(1));
    world.append(3);
    await vi.waitFor(() => expect(seen).toEqual([2, 3]));
    world.disconnect();
    world.append(4);
    await vi.waitFor(() => expect(seen).toEqual([2, 3, 4]), { timeout: 5_000 });
    expect(sub.cursor()).toBe("e1.4");
    sub.close();
  });

  it("records the idle stream head before receiving any domain events", async () => {
    const world = await start();
    world.append(1);
    const onEvent = vi.fn();
    const client = createMatrixClient({ platformUrl: "", gatewayUrl: world.url, auth: { kind: "session" } });
    const sub = client.subscribe("terminal.events", { onEvent, resync: async () => world.log.head() });
    try {
      await vi.waitFor(() => expect(sub.cursor()).toBe("e1.1"));
      expect(onEvent).not.toHaveBeenCalled();
    } finally {
      sub.close();
      client.dispose();
    }
  });

  it("refreshes the snapshot and resumes after a drop before the first frame", async () => {
    const world = await start();
    const seen: string[] = [];
    let snapshot = "";
    let request = 0;
    const fetcher: typeof fetch = async (url, init) => {
      const response = await fetch(url, init);
      if (++request !== 1) return response;
      await response.body?.cancel();
      world.append(1);
      snapshot = "1";
      return new Response(new Uint8Array(), { headers: response.headers });
    };
    const resync = vi.fn(async () => { seen.push(snapshot); return world.log.head(); });
    const client = createMatrixClient({ platformUrl: "", gatewayUrl: world.url, auth: { kind: "session" }, fetch: fetcher });
    const sub = client.subscribe("terminal.events", {
      onEvent: (event) => { if (event.kind === "title") seen.push(event.name); }, resync,
    });
    try {
      await vi.waitFor(() => expect(seen).toEqual(["1"]));
      await vi.waitFor(() => expect(world.listeners.size).toBe(1));
      world.append(2);
      await vi.waitFor(() => expect(seen).toEqual(["1", "2"]));
      expect(resync).toHaveBeenCalledOnce();
    } finally {
      sub.close();
      client.dispose();
    }
  });

  it("asks for a snapshot when the cursor is from another epoch", async () => {
    const world = await start();
    world.append(1);
    const resync = vi.fn(async () => world.log.head());
    const client = createMatrixClient({ platformUrl: "", gatewayUrl: world.url, auth: { kind: "session" } });
    const sub = client.subscribe("terminal.events", { after: "old.7", onEvent: () => undefined, resync });
    await vi.waitFor(() => expect(resync).toHaveBeenCalledTimes(1));
    sub.close();
  });

  it("rejects invalid operation input before connecting", () => {
    const fetcher = vi.fn<typeof fetch>();
    const client = createMatrixClient({ platformUrl: "", gatewayUrl: "http://localhost", auth: { kind: "session" }, fetch: fetcher });
    expect(() => client.subscribe("terminal.events", { tabId: "../other", onEvent() {}, resync: async () => undefined }))
      .toThrow(MatrixClientError);
    expect(fetcher).not.toHaveBeenCalled();
    client.dispose();
  });

  it("answers 404 for an operation without a stream and 400 for a bad cursor", async () => {
    const world = await start();
    expect((await fetch(`${world.url}/api/v1/stream/terminal.tab.attach`)).status).toBe(404);
    expect((await fetch(`${world.url}/api/v1/stream/terminal.events?after=../../x`)).status).toBe(400);
  });
});
