import { once } from "node:events";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Hono, type Context } from "hono";
import { serve } from "@hono/node-server";
import { createNodeWebSocket } from "@hono/node-ws";
import { WebSocket } from "ws";
import { createBrowserViewRelay, type ScreencastFrame } from "../../packages/gateway/src/browser-runs/view-relay.js";
import { BROWSER_VIEW_WS_PATH_PATTERN, registerBrowserViewWebSocket } from "../../packages/gateway/src/browser-runs/view-route.js";
import { authMiddleware } from "../../packages/gateway/src/auth.js";

/**
 * Spec 2787 browser-use: `WS /ws/browser/runs/:runId/view` is owner-only plus a single-use ticket bound to
 * the owner and run. A bad id, missing/spent/foreign ticket or non-owner never upgrades. Viewers get meta,
 * state and binary frames; client frames are schema-checked and anything else closes the socket.
 */
const OWNER = "owner";
const RUN = "brun_abc";
const cleanup: Array<() => Promise<void> | void> = [];
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); });

async function gateway() {
  let emit: ((frame: ScreencastFrame) => void) | null = null;
  const stop = vi.fn();
  const relay = createBrowserViewRelay({
    sourceFor: (runId) => runId === RUN ? { windowId: "win_1", start: (onFrame) => { emit = onFrame; return stop; } } : null,
    stateFor: () => ({ state: "browsing", phase: "agent" }),
  });
  cleanup.push(() => relay.close());
  const app = new Hono();
  const ws = createNodeWebSocket({ app });
  registerBrowserViewWebSocket({ app, upgradeWebSocket: ws.upgradeWebSocket, relay, ownerId: OWNER,
    isOwner: (c: Context) => new URL(c.req.url).searchParams.get("as") !== "app" });
  const server = serve({ fetch: app.fetch, port: 0, hostname: "127.0.0.1" });
  ws.injectWebSocket(server);
  if (!server.listening) await once(server, "listening");
  cleanup.push(() => new Promise<void>((resolve) => { server.close(() => resolve()); }));
  const port = (server.address() as { port: number }).port;
  function connect(runId: string, query: string) {
    const socket = new WebSocket(`ws://127.0.0.1:${port}/ws/browser/runs/${runId}/view?${query}`);
    cleanup.push(() => socket.terminate());
    const json: Array<Record<string, unknown>> = [];
    const binary: Buffer[] = [];
    socket.on("message", (data, isBinary) => { if (isBinary) binary.push(data as Buffer); else json.push(JSON.parse(String(data))); });
    return { socket, json, binary };
  }
  /** Resolves with the HTTP status when the upgrade is refused, or "open". */
  const outcome = (socket: WebSocket) => new Promise<number | "open">((resolve) => {
    socket.on("open", () => resolve("open"));
    socket.on("unexpected-response", (_req, res) => resolve(res.statusCode ?? 0));
    socket.on("error", () => resolve(0));
  });
  return { relay, connect, outcome, emit: (frame: ScreencastFrame) => emit?.(frame), stop };
}

describe("browser view socket", () => {
  it("keeps the path pattern in step with the query-token allowlist", () => {
    expect(BROWSER_VIEW_WS_PATH_PATTERN.test(`/ws/browser/runs/${RUN}/view`)).toBe(true);
    expect(BROWSER_VIEW_WS_PATH_PATTERN.test("/ws/browser/runs/../view")).toBe(false);
    expect(BROWSER_VIEW_WS_PATH_PATTERN.test("/ws/browser/runs/a/b/view")).toBe(false);
  });

  // Fault: the browser can't authenticate the view socket (no headers on a WebSocket upgrade).
  it("lets the shared auth middleware accept the owner's query token on the view path only", async () => {
    const middleware = authMiddleware("secret-token");
    const context = (path: string) => {
      const url = `http://localhost${path}?token=secret-token`;
      return { req: { path, url, raw: new Request(url), method: "GET", header: () => undefined },
        json: (body: unknown, status: number) => ({ body, status }), set: () => undefined };
    };
    const passed: string[] = [];
    await middleware(context(`/ws/browser/runs/${RUN}/view`) as never, async () => { passed.push("view"); });
    const other = await middleware(context(`/ws/browser/runs/${RUN}/other`) as never, async () => { passed.push("other"); });
    expect(passed).toEqual(["view"]);
    expect(other).toEqual({ body: { error: "Unauthorized" }, status: 401 });
  });

  it("streams meta, state and frames to the owner with a valid ticket, once", async () => {
    const g = await gateway();
    const ticket = g.relay.issueTicket(OWNER, RUN);
    const viewer = g.connect(RUN, `ticket=${ticket}`);
    expect(await g.outcome(viewer.socket)).toBe("open");
    await vi.waitFor(() => expect(viewer.json.map((m) => m.t)).toEqual(["meta", "state"]));
    expect(viewer.json[0]).toEqual({ t: "meta", runId: RUN, windowId: "win_1" });
    g.emit({ data: new Uint8Array([0xff, 0xd8, 0xff]), cssWidth: 1280, cssHeight: 800, scrollX: 0, scrollY: 0, ts: 1 });
    await vi.waitFor(() => expect(viewer.binary).toHaveLength(1));
    expect(viewer.json.at(-1)).toMatchObject({ t: "frame", cssWidth: 1280 });
    // The ticket is spent.
    expect(await g.outcome(g.connect(RUN, `ticket=${ticket}`).socket)).toBe(403);
  });

  it.each([
    ["no ticket", RUN, ""],
    ["a malformed ticket", RUN, "ticket=short"],
    ["another run's ticket", "brun_other", "use-run-ticket"],
    ["a non-owner caller", RUN, "as=app"],
  ])("refuses %s before the upgrade", async (_name, runId, query) => {
    const g = await gateway();
    const ticket = g.relay.issueTicket(OWNER, RUN);
    const search = query === "use-run-ticket" ? `ticket=${ticket}` : query === "as=app" ? `ticket=${ticket}&as=app` : query;
    expect(await g.outcome(g.connect(runId, search).socket)).toBe(403);
  });

  it("closes the socket on a frame outside the schema, and stops the screencast when the last viewer leaves", async () => {
    const g = await gateway();
    const viewer = g.connect(RUN, `ticket=${g.relay.issueTicket(OWNER, RUN)}`);
    expect(await g.outcome(viewer.socket)).toBe("open");
    viewer.socket.send(JSON.stringify({ t: "tap", seq: 1, x: 0.5, y: 0.5 }));
    viewer.socket.send(JSON.stringify({ t: "eval", code: "alert(1)" }));
    const [code] = await once(viewer.socket, "close");
    expect(code).toBe(1008);
    await vi.waitFor(() => expect(g.stop).toHaveBeenCalledOnce());
  });
});
