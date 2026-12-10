import { Hono } from "hono";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createAgentOrchestrationServices, type AgentOrchestrationServices } from "../../../packages/gateway/src/agents/services";
import { createAgentsRouteContext } from "../../../packages/gateway/src/agents/routes/context";
import { createAgentsInboxRoutes } from "../../../packages/gateway/src/agents/routes/inbox";
import { createAgentsTestDb, OWNER } from "./support";

let db: Awaited<ReturnType<typeof createAgentsTestDb>>;
let service: AgentOrchestrationServices;
let app: Hono;
let human: boolean;
let detailPath: string;
let output: string;
let time: number;
let progressAt: number;
let caller: string;
const ref = { workspaceId: "workspace", tabId: "pane" };
const repingHeaders = { Accept: "application/json; matrix-inbox-reping=1" };
const probe = vi.fn(async () => ({ screen: output, cwd: "projects/ws11" }));

beforeEach(async () => {
  db = await createAgentsTestDb();
  time = progressAt = Date.now();
  caller = OWNER;
  human = true;
  output = "line of output\n".repeat(200) + "frozen last line";
  service = await createAgentOrchestrationServices({ db: db.db, ownerId: OWNER, computerId: "primary",
    now: () => new Date(time), watchdogAutostart: false, progressProbe: probe,
    runner: { async run(input) { input.onStarted?.({ ref, tab: { name: input.name, incarnation: "original" } }); return {ref}; } },
  });
  await service.spawn.spawn(OWNER, { name: "soak", harness: "claude", clientRequestId: "snapshot-check",
    target: "tab", background: true, lifetime: "outlive", keep: true, pinSide: false }, { kind: "user" });
  await service.nodes.track(OWNER, { ref, state: "live", agentStatus: "working" });
  await service.watchdog.tick();
  time += 14 * 60_000;
  await service.watchdog.tick();
  app = new Hono();
  app.route("/api/agents", createAgentsInboxRoutes(createAgentsRouteContext({enabled:true, services: async () => service,
    getPrincipal: () => ({userId: caller, source:"jwt"}), ownerIds:[OWNER], isHuman: () => human})));
  const list = await (await app.request("/api/agents/inbox")).json();
  expect(JSON.stringify(list)).not.toContain("frozen last line");
  detailPath = `/api/agents/inbox/${list.items.find((item: {kind: string}) => item.kind === "stalled").id}/stall`;
});
afterEach(async () => { await service.close(); await db.close(); probe.mockClear(); });

it("returns only a bounded matching snapshot to a human owner and never caches it", async () => {
  human = false;
  const before = probe.mock.calls.length;
  expect((await app.request(detailPath)).status).toBe(403);
  expect(probe).toHaveBeenCalledTimes(before);
  human = true;
  const result = await app.request(detailPath);
  expect(result.headers.get("cache-control")).toBe("no-store");
  const detail = await result.json();
  expect(detail.snapshot).toContain("frozen last line");
  expect(detail.snapshot.split("\n").length).toBeLessThanOrEqual(8);
  expect(probe).toHaveBeenLastCalledWith({workspaceId:"workspace", tabId:"pane"}, "original");
});

it("withholds newer output when the pane changes after the watchdog sample", async () => {
  output = "new work on the pane";
  expect(await (await app.request(detailPath)).json()).toMatchObject({screenState: "changed", snapshot: null});
});


it("returns the verified relative directory only to an owner who requests it", async () => {
  const withDirectory = `${detailPath}?includeCwd=1`;
  human = false;
  expect((await app.request(withDirectory)).status).toBe(403);
  human = true;
  const legacy = await app.request(detailPath);
  expect(await legacy.json()).not.toHaveProperty("cwd");
  const current = await app.request(withDirectory);
  expect(current.status).toBe(200);
  expect(current.headers.get("cache-control")).toBe("no-store");
  expect(await current.json()).toMatchObject({ cwd: "projects/ws11" });
  expect(probe).toHaveBeenLastCalledWith({workspaceId: "workspace", tabId: "pane"}, "original");
  expect((await app.request(`${detailPath}?includeCwd=2`)).status).toBe(400);
});


it("keeps the stall's first deadline across watchdog updates and clears it on owner acknowledgement", async () => {
  const list = (headers?: Record<string, string>) => app.request("/api/agents/inbox", { headers });
  const expected = new Date(progressAt + 30 * 60_000).toISOString();
  const response = await list(repingHeaders);
  expect(response.status).toBe(200);
  const { items: [stall] } = await response.json();
  expect(stall).toMatchObject({ kind: "stalled", readAt: null, nextRepingAt: expected });
  const legacy = await (await list()).json();
  expect(legacy.items[0]).not.toHaveProperty("nextRepingAt");

  caller = "another-owner";
  expect((await list(repingHeaders)).status).toBe(404);
  caller = OWNER;
  time += 6 * 60_000;
  await service.watchdog.tick();
  expect((await (await list(repingHeaders)).json()).items[0]).toMatchObject({
    nextRepingAt: expected, preview: "No progress for 20 min",
  });
  const read = await app.request("/api/agents/inbox/read", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ itemIds: [stall.id], device: "test" }),
  });
  expect(await read.json()).toEqual({ itemIds: [stall.id] });
  time += 10 * 60_000;
  await service.watchdog.tick();
  const acknowledged = (await (await list(repingHeaders)).json()).items[0];
  expect(acknowledged.readAt).toBeTruthy();
  expect(acknowledged).not.toHaveProperty("nextRepingAt");

  output = "New progress";
  time += 60_000;
  await service.watchdog.tick();
  expect((await (await list(repingHeaders)).json()).items).toEqual([]);
  const nextProgress = time;
  time += 14 * 60_000;
  await service.watchdog.tick();
  expect((await (await list(repingHeaders)).json()).items[0]).toMatchObject({
    id: stall.id, readAt: null, nextRepingAt: new Date(nextProgress + 30 * 60_000).toISOString(),
  });
});
