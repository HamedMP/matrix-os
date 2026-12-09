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
const probe = vi.fn(async () => ({screen: output}));

beforeEach(async () => {
  db = await createAgentsTestDb();
  let time = Date.now();
  human = true;
  output = "line of output\n".repeat(200) + "frozen last line";
  const ref = { workspaceId: "workspace", tabId: "pane" };
  service = await createAgentOrchestrationServices({ db: db.db, ownerId: OWNER, computerId: "primary",
    now: () => new Date(time), watchdogAutostart: false, progressProbe: probe,
    runner: { async run(input) { input.onStarted?.({ ref, tab: { name: input.name, incarnation: "original" } }); return {ref}; } },
  });
  await service.spawn.spawn(OWNER, { name: "soak", harness: "claude", clientRequestId: "snapshot-check",
    target: "tab", background: true, lifetime: "outlive", keep: true, pinSide: false }, { kind: "user" });
  await service.nodes.track(OWNER, { ref, state: "live", agentStatus: "working" });
  await service.watchdog.tick();
  time += 11 * 60_000;
  await service.watchdog.tick();
  app = new Hono();
  app.route("/api/agents", createAgentsInboxRoutes(createAgentsRouteContext({enabled:true, services: async () => service,
    getPrincipal: () => ({userId: OWNER, source:"jwt"}), ownerIds:[OWNER], isHuman: () => human})));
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
