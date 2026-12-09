import { Hono } from "hono";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createMatrixClient, MAX_COMPUTER_CLIENTS, type ClientTransport } from "@matrix-os/client";
import { markAuthContextReady } from "../../packages/gateway/src/request-principal";
import { unbindPublicApi } from "../../packages/gateway/src/public-api/define-route";
import { registerPublicApi } from "../../packages/gateway/src/public-api/register";

function gatewayApp(version: string) {
  unbindPublicApi();
  const app = new Hono();
  app.use("*", async (c, next) => { markAuthContextReady(c); await next(); });
  registerPublicApi(app, { env: { NODE_ENV: "test", MATRIX_FLAGS: "studio_v2,studio_v2_api" }, version, terminal: null, terminalOwnerIds: [] });
  return app;
}
const computer = (handle: string, slot: string) => ({
  handle, runtimeSlot: slot, label: slot === "primary" ? "Main Computer" : "Additional Computer", availability: "available", kind: "customer",
  gatewayPath: slot === "primary" ? `/vm/${handle}` : `/vm/${handle}?runtime=${slot}`, capabilities: ["matrixComputerInventoryV1"],
});

afterEach(() => { unbindPublicApi(); });

describe("client.computer(slot)", () => {
  it("routes each slot to its gateway through the platform's session path", async () => {
    const main = gatewayApp("1.0.0-main");
    const build = gatewayApp("1.0.0-build");
    const urls: string[] = [];
    const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      urls.push(`${url.pathname}${url.search}`);
      const target = url.searchParams.get("runtime") === "build" ? build : main;
      return target.request(url.pathname.replace(/^\/vm\/[a-z0-9-]+/, ""), init);
    }) as typeof globalThis.fetch;
    const platform: ClientTransport = { call: vi.fn(async (_op: string, input: unknown) => computer("alice", (input as { computer: string }).computer)) };
    const client = createMatrixClient({ platformUrl: "https://app.example", auth: { kind: "session" }, fetch, platformTransport: platform });
    expect((await client.computer("primary").describe()).version).toBe("1.0.0-main");
    expect((await client.computer("build").describe()).version).toBe("1.0.0-build");
    expect(urls).toEqual(["/vm/alice/api/v1/system.describe", "/vm/alice/api/v1/system.describe?runtime=build"]);
    // The gateway path is looked up once per slot.
    await client.computer("build").describe();
    expect(platform.call).toHaveBeenCalledTimes(2);
    expect(client.computer("build")).toBe(client.computer("build"));
  });

  it("uses the local gateway for the local slot without a lookup", async () => {
    const local = gatewayApp("local");
    const platform: ClientTransport = { call: vi.fn() };
    const client = createMatrixClient({
      platformUrl: "https://app.example", gatewayUrl: "http://gw", localSlot: "primary", auth: { kind: "session" }, platformTransport: platform,
      fetch: ((input: RequestInfo | URL, init?: RequestInit) => local.request(String(input).replace("http://gw", ""), init)) as typeof globalThis.fetch,
    });
    expect((await client.computer("primary").describe()).version).toBe("local");
    expect(platform.call).not.toHaveBeenCalled();
  });

  it("resumes a computer stream at the gateway path returned by the new inventory lookup", async () => {
    const calls: string[] = [];
    const platform: ClientTransport = { call: vi.fn()
      .mockResolvedValueOnce(computer("first", "build"))
      .mockResolvedValue(computer("replacement", "build")) };
    const client = createMatrixClient({
      platformUrl: "https://app.example", auth: { kind: "session" }, platformTransport: platform,
      fetch: async (input) => {
        const url = new URL(String(input));
        calls.push(url.pathname + url.search);
        if (calls.length > 1) return new Response(null, { status: 404 });
        return new Response('data: {"type":"cursor","cursor":"e1.7"}\n\n', {
          headers: { "content-type": "text/event-stream" },
        });
      },
    });
    const refused = vi.fn();
    const sub = client.computer("build").subscribe("terminal.events", {
      onEvent: vi.fn(), onError: refused, resync: async () => undefined,
    });
    try {
      await vi.waitFor(() => expect(refused).toHaveBeenCalledWith("not_found"));
      expect(calls).toEqual([
        "/vm/first/api/v1/stream/terminal.events?runtime=build",
        "/vm/replacement/api/v1/stream/terminal.events?runtime=build&after=e1.7",
      ]);
    } finally {
      sub.close();
      client.dispose();
    }
  });

  it("retries a failed lookup on the next call and bounds the client cache", async () => {
    let fail = true;
    const platform: ClientTransport = { call: vi.fn(async () => { if (fail) throw new Error("down"); return computer("alice", "x"); }) };
    const client = createMatrixClient({ platformUrl: "https://app.example", auth: { kind: "session" }, platformTransport: platform,
      fetch: (async () => new Response(JSON.stringify({ ok: true, result: { workspaces: [] } }))) as typeof globalThis.fetch });
    await expect(client.computer("x").terminal.tabs.list()).rejects.toThrow();
    fail = false;
    expect(await client.computer("x").terminal.tabs.list()).toEqual({ workspaces: [] });
    const first = client.computer("s0");
    for (let i = 1; i <= MAX_COMPUTER_CLIENTS; i++) client.computer(`s${i}`);
    expect(client.computer("s0")).not.toBe(first);
  });
});
