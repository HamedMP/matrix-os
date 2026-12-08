import { serve, type ServerType } from "@hono/node-server";
import { Hono } from "hono";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createMatrixClient } from "@matrix-os/client";
import { createStreamReplayLog, type StreamFrame } from "@matrix-os/contracts/public-api";
import { markAuthContextReady } from "../../packages/gateway/src/request-principal";
import { unbindPublicApi } from "../../packages/gateway/src/public-api/define-route";
import { registerPublicApi } from "../../packages/gateway/src/public-api/register";
import { registerStreamSource } from "../../packages/gateway/src/public-api/streams";

let server: ServerType | null = null;
afterEach(async () => {
  unbindPublicApi();
  await new Promise<void>((resolve) => { if (server) server.close(() => resolve()); else resolve(); });
  server = null;
});

async function start() {
  unbindPublicApi();
  const app = new Hono();
  app.use("*", async (c, next) => { markAuthContextReady(c); await next(); });
  const api = registerPublicApi(app, { env: { NODE_ENV: "test", MATRIX_FLAGS: "studio_v2,studio_v2_api" }, terminal: null, terminalOwnerIds: [] });
  const log = createStreamReplayLog<{ n: number }>({ epoch: "e1" });
  const listeners = new Set<(frame: StreamFrame<{ n: number }> & { type: "event" }) => void>();
  registerStreamSource("terminal.events", {
    log: () => log as never,
    subscribe: (_principal, listener) => { listeners.add(listener as never); return () => listeners.delete(listener as never); },
  });
  const append = (n: number) => { const frame = log.append({ n }); for (const listener of listeners) listener(frame); };
  const url: string = await new Promise((resolve) => { server = serve({ fetch: app.fetch, port: 0, hostname: "127.0.0.1" }, (info) => resolve(`http://127.0.0.1:${info.port}`)); });
  return { url, append, log, closeStreams: () => api.handle.closeStreams(), listeners };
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
    const sub = client.subscribe<{ n: number }>("terminal.events", { after, onEvent: (event) => seen.push(event.n), resync: vi.fn(async () => world.log.head()) });
    await vi.waitFor(() => expect(seen).toEqual([2]));
    await vi.waitFor(() => expect(world.listeners.size).toBe(1));
    world.append(3);
    await vi.waitFor(() => expect(seen).toEqual([2, 3]));
    world.closeStreams();
    world.append(4);
    await vi.waitFor(() => expect(seen).toEqual([2, 3, 4]), { timeout: 5_000 });
    expect(sub.cursor()).toBe("e1.4");
    sub.close();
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

  it("answers 404 for an operation without a stream and 400 for a bad cursor", async () => {
    const world = await start();
    expect((await fetch(`${world.url}/api/v1/stream/terminal.tab.attach`)).status).toBe(404);
    expect((await fetch(`${world.url}/api/v1/stream/terminal.events?after=../../x`)).status).toBe(400);
  });
});
