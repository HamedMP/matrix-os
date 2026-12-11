import { randomUUID } from "node:crypto";
import type { Kysely } from "kysely";
import { GoalDetailSchema, type BoardGoalCreateRequest } from "@matrix-os/contracts/agents-mission";
import { createBoardService } from "../../../packages/gateway/src/agents/mission/board-service.js";
import { bootstrapMissionDatabase, type MissionDatabase } from "../../../packages/gateway/src/agents/mission/database.js";
import { localFleetSource } from "../../../packages/gateway/src/agents/mission/operations.js";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SpawnResponseSchema, spawnedNodeId } from "@matrix-os/contracts/agents-orchestration";
import { createAgentOrchestrationServices, type AgentOrchestrationServices } from "../../../packages/gateway/src/agents/services.js";
import { createAgentsRouteContext } from "../../../packages/gateway/src/agents/routes/context.js";
import { createAgentsSpawnRoutes } from "../../../packages/gateway/src/agents/routes/spawn.js";
import { createRateLimiter, RATE_LIMIT_MAX_KEYS } from "../../../packages/gateway/src/agents/rate-limit.js";
import type { SpawnRunner } from "../../../packages/gateway/src/agents/spawn-service.js";
import { createAgentsTestDb, OWNER } from "./support.js";

const CALLER = { sessionName: `matrix-w-${"5".repeat(32)}`, paneId: "7" };

/** The terminal runtime boundary: makes a tab at once, delivers the first task later. */
function fakeRunner() {
  let next = 0;
  const runs: Array<Parameters<SpawnRunner["run"]>[0]> = [];
  let releaseFirstMessages!: () => void;
  const firstMessages = new Promise<void>((resolve) => { releaseFirstMessages = resolve; });
  const runner: SpawnRunner = {
    async run(input) {
      runs.push(input);
      next += 1;
      const ref = { workspaceId: "w1", tabId: `t${next}` };
      input.onStarted?.({ ref, tab: { incarnation: `ti_${String(next).padStart(32, "0")}`, name: input.name } });
      if (input.task) await firstMessages;
      return { ref, firstMessage: { sent: true } };
    },
  };
  return { runner, runs, releaseFirstMessages };
}

describe("spawn (SPN-1)", () => {
  let fixture: Awaited<ReturnType<typeof createAgentsTestDb>>;
  let services: AgentOrchestrationServices;
  let fake: ReturnType<typeof fakeRunner>;
  let pauseDatabase: Promise<void> | undefined;
  let spawnReservations: number;
  let callerPane: { workspaceId: string; tabId: string; incarnation?: string };

  function app() {
    const hono = new Hono();
    hono.route("/api/agents", createAgentsSpawnRoutes(createAgentsRouteContext({
      enabled: true, services: async () => services, getPrincipal: () => ({ userId: OWNER, source: "jwt" }), ownerIds: [OWNER],
      resolveCaller: async (caller) => (caller.paneId === CALLER.paneId ? callerPane : undefined),
    })));
    return hono;
  }
  const spawn = (body: Record<string, unknown>) => app().request("/api/agents/spawn", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "ux-pass", harness: "claude", clientRequestId: `req-${Math.random().toString(16).slice(2, 12)}`, ...body }),
  });

  beforeEach(async () => {
    fixture = await createAgentsTestDb();
    fake = fakeRunner();
    pauseDatabase = undefined;
    spawnReservations = 0;
    callerPane = { workspaceId: "w0", tabId: "parent" };
    const db = fixture.db.withPlugin({
      transformQuery({ node }) {
        if (node.kind === "InsertQueryNode" && node.into?.table.identifier.name === "agent_spawn_requests") spawnReservations += 1;
        return node;
      },
      async transformResult({ result }) {
        await pauseDatabase;
        return result;
      },
    });
    services = await createAgentOrchestrationServices({ db, ownerId: OWNER, computerId: "main", runner: fake.runner, homePath: "/home/matrix" });
  });
  afterEach(async () => {
    fake.releaseFirstMessages();
    await services.close();
    await fixture.close();
  });

  it("shows a real goal-labelled spawn once in its Board drawer and counts, subject to the reader's placement", async () => {
    const db = fixture.db as unknown as Kysely<MissionDatabase>;
    await bootstrapMissionDatabase(db);
    const board = createBoardService({ db, fleet: localFleetSource("main") });
    const plan: BoardGoalCreateRequest = {
      clientRequestId: randomUUID(), title: "Test worker", computerIds: ["primary"],
      agentMix: [{ harness: "claude", count: 2 }], needsYouRouting: "inbox", stopAt: { budgetMinor: null, maxHours: 1 },
    };
    const goal = await board.createGoal(OWNER, plan, "local");
    expect(goal.agentCount).toBe(0);
    const request = { name: "Reader", labels: { goal: goal.id }, clientRequestId: "board-worker-one" };
    const { node } = SpawnResponseSchema.parse(await (await spawn(request)).json());
    expect(SpawnResponseSchema.parse(await (await spawn(request)).json()).replayed).toBe(true);
    await spawn({ labels: { goal: randomUUID() } });
    const foreign = SpawnResponseSchema.parse(await (await spawn({ labels: { goal: goal.id } })).json()).node;
    await db.updateTable("agent_nodes").set({ owner_id: "another-owner" }).where("id", "=", foreign.id).execute();
    const detail = async () => GoalDetailSchema.parse(await board.getGoal(OWNER, goal.id, async () => "local"));
    const current = await detail();
    expect(current.children).toMatchObject([{ nodeId: node.id, label: "Reader", computerName: "Main computer", harness: "claude" }]);
    expect(current.goal.agentCount).toBe(1);
    expect((await board.createGoal(OWNER, plan, "local")).agentCount).toBe(1);
    const list = await board.listGoals(OWNER, {}, async () => "local");
    expect([list.goals[0]?.agentCount, list.program?.agentCount]).toEqual([1, 1]);
    expect(await board.getGoal(OWNER, goal.id, async () => [])).toMatchObject({ children: [], goal: { agentCount: 0 } });
    const restricted = await board.listGoals(OWNER, {}, async () => []);
    expect([restricted.goals[0]?.agentCount, restricted.program?.agentCount]).toEqual([0, 0]);
    await db.updateTable("agent_nodes").set({ agent_status: "blocked" }).where("id", "=", node.id).execute();
    expect((await detail()).children[0]?.state).toBe("blocked");
    await db.updateTable("agent_nodes").set({ archived_at: new Date() }).where("id", "=", node.id).execute();
    expect(await detail()).toMatchObject({ children: [], goal: { agentCount: 0 } });
  });

  it("answers as soon as the tab exists, while the first task is still being delivered", async () => {
    const response = await spawn({ task: "fix the flaky test", target: "split_right", labels: { role: "review" } });
    expect(response.status).toBe(200);
    const { node, replayed } = SpawnResponseSchema.parse(await response.json());
    expect(replayed).toBe(false);
    expect(node).toMatchObject({ workspaceId: "w1", tabId: "t1", placement: "split_right", focus: false, createdBy: "user", depth: 0, harness: "claude", state: "live", labels: { role: "review" } });
    expect(fake.runs[0]).toMatchObject({ argv: ["claude"], task: "fix the flaky test", cwd: "/home/matrix", noParent: true, outliveParent: true });
  });

  it("returns 429 before reserving another spawn while the database is stalled", async () => {
    const release = Promise.withResolvers<void>();
    pauseDatabase = release.promise;
    const running = Array.from({ length: 60 }, (_, index) => spawn({ clientRequestId: `stalled-spawn-${index}` }));
    let overflow: Promise<Response> | undefined;
    try {
      await vi.waitFor(() => expect(spawnReservations).toBe(60));
      overflow = spawn({ clientRequestId: "stalled-spawn-overflow" });
      const response = await Promise.race([
        overflow,
        vi.waitFor(() => expect(spawnReservations).toBe(61)).then(() => null, () => null),
      ]);
      expect(response?.status).toBe(429);
      expect(spawnReservations).toBe(60);
    } finally {
      pauseDatabase = undefined;
      release.resolve();
      await Promise.allSettled([...running, overflow]);
    }
  }, 15_000);

  it("is idempotent on clientRequestId", async () => {
    const first = await (await spawn({ clientRequestId: "same-request-1" })).json();
    const again = await (await spawn({ clientRequestId: "same-request-1" })).json();
    expect(again).toMatchObject({ replayed: true, node: { id: first.node.id } });
    expect(fake.runs).toHaveLength(1);
  });

  it("an agent spawning from its pane becomes the parent, never names another parent, and the tree shows depth", async () => {
    const child = SpawnResponseSchema.parse(await (await spawn({ caller: CALLER, lifetime: "end_with_parent" })).json()).node;
    expect(child).toMatchObject({ createdBy: "agent", depth: 1, lifetime: "end_with_parent" });
    expect(fake.runs[0]).toMatchObject({ parent: { workspaceId: "w0", tabId: "parent" }, outliveParent: false });
    expect((await spawn({ caller: CALLER, parentNodeId: child.id })).status).toBe(403);
    const grandchild = SpawnResponseSchema.parse(await (await spawn({ parentNodeId: child.id })).json()).node;
    const tree = await (await app().request(`/api/agents/nodes/${encodeURIComponent(child.parentNodeId!)}/children?tree=1`)).json();
    expect(tree.children.map((node: { id: string }) => node.id)).toEqual([child.id, grandchild.id]);
    const direct = await (await app().request(`/api/agents/nodes/${encodeURIComponent(child.parentNodeId!)}/children`)).json();
    expect(direct.children).toHaveLength(1);
  });

  it("streams the resolved coordinator before the first worker and keeps lineage on the physical pane", async () => {
    const spawned: string[] = [];
    await services.stream.subscribe(OWNER, null, {
      send: (frame) => { if (frame.type === "event" && frame.event.type === "node.spawned") spawned.push(frame.event.subjectId); },
      close() {},
    });
    const ref = { workspaceId: `tws_${"1".repeat(32)}`, tabId: `tt_${"2".repeat(32)}` };
    const firstIncarnation = `ti_${"3".repeat(32)}`;
    const nextIncarnation = `ti_${"4".repeat(32)}`;
    callerPane = { ...ref, incarnation: firstIncarnation };
    const first = SpawnResponseSchema.parse(await (await spawn({ caller: CALLER, name: "Worker" })).json()).node;
    const sibling = SpawnResponseSchema.parse(await (await spawn({ caller: CALLER, name: "Worker" })).json()).node;
    callerPane = { ...ref, incarnation: nextIncarnation };
    const replacement = SpawnResponseSchema.parse(await (await spawn({ caller: CALLER, name: "Worker" })).json()).node;

    const firstParent = spawnedNodeId("main", ref, firstIncarnation);
    const nextParent = spawnedNodeId("main", ref, nextIncarnation);
    expect(first.parentNodeId).toBe(firstParent);
    expect(sibling.parentNodeId).toBe(firstParent);
    expect(replacement.parentNodeId).toBe(nextParent);
    expect(await services.spawn.children(OWNER, firstParent, false)).toEqual([first, sibling]);
    expect(await services.spawn.children(OWNER, nextParent, false)).toEqual([replacement]);
    await services.stream.settled(OWNER);
    expect(spawned).toEqual([firstParent, first.id, sibling.id, nextParent, replacement.id]);
  });

  it("keeps historical workers under their legacy origin when a verified incarnation becomes available", async () => {
    const ref = { workspaceId: `tws_${"1".repeat(32)}`, tabId: `tt_${"2".repeat(32)}` };
    callerPane = ref;
    const old = SpawnResponseSchema.parse(await (await spawn({ caller: CALLER })).json()).node;
    const incarnation = `ti_${"5".repeat(32)}`;
    callerPane = { ...ref, incarnation };
    const current = SpawnResponseSchema.parse(await (await spawn({ caller: CALLER })).json()).node;
    expect(old.parentNodeId).toBe(spawnedNodeId("main", ref, "adopted"));
    expect(current.parentNodeId).toBe(spawnedNodeId("main", ref, incarnation));
    expect(await services.spawn.children(OWNER, old.parentNodeId!, false)).toEqual([old]);
    expect(await services.spawn.children(OWNER, current.parentNodeId!, false)).toEqual([current]);
  });

  it("stops fork loops at depth 4 with 422 too_deep", async () => {
    let parentNodeId: string | undefined;
    for (let depth = 0; depth <= 4; depth += 1) {
      const response = await spawn(parentNodeId ? { parentNodeId } : {});
      expect(response.status).toBe(200);
      parentNodeId = (await response.json()).node.id;
    }
    const tooDeep = await spawn({ parentNodeId });
    expect(tooDeep.status).toBe(422);
    expect(await tooDeep.json()).toEqual({ error: "too_deep" });
  });

  it("rate-limits per parent (burst 20) and frees the clientRequestId of a refused spawn", async () => {
    const parent = (await (await spawn({})).json()).node.id;
    const statuses: number[] = [];
    for (let index = 0; index < 21; index += 1) statuses.push((await spawn({ parentNodeId: parent, clientRequestId: `burst-${index}-xx` })).status);
    expect(statuses.filter((status) => status === 200)).toHaveLength(20);
    expect(statuses.at(-1)).toBe(429);
    // The refused request id can be used again later (not stuck as in-progress).
    expect((await spawn({ parentNodeId: parent, clientRequestId: "burst-20-xx" })).status).toBe(429);
  });

  it("keeps the rate-limit map bounded", () => {
    let clock = 0;
    const limiter = createRateLimiter(() => clock);
    for (let index = 0; index < RATE_LIMIT_MAX_KEYS + 50; index += 1) limiter.take([{ key: `k${index}`, perMinute: 10, burst: 20 }]);
    expect(limiter.size()).toBe(RATE_LIMIT_MAX_KEYS);
    clock += 1;
  });

  it("refuses a cwd outside the home, an unknown parent, and another computer without a link", async () => {
    expect((await spawn({ cwd: "../../etc" })).status).toBe(400);
    expect((await spawn({ parentNodeId: "main:w9:t9:1" })).status).toBe(404);
    expect((await spawn({ target: "computer", computerId: "build-server" })).status).toBe(503);
    expect((await spawn({ harness: "claude", template: "reviewer" })).status).toBe(400);
  });

  it("emits node.spawned on the stream", async () => {
    const frames: string[] = [];
    await services.stream.subscribe(OWNER, 0, { send: (frame) => { if (frame.type === "event") frames.push(frame.event.type); }, close() {} });
    await spawn({});
    await services.stream.settled(OWNER);
    expect(frames).toContain("node.spawned");
  });
});
