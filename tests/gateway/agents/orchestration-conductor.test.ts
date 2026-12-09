import { afterEach, beforeEach, expect, it } from "vitest";
import { sql, type Kysely } from "kysely";
import { createAgentsTestDb, OWNER } from "./support.js";
import { bootstrapAgentsDatabase } from "../../../packages/gateway/src/agents/database.js";
import { bootstrapMissionDatabase, type MissionDatabase } from "../../../packages/gateway/src/agents/mission/database.js";
import { missionServicesFactory } from "../../../packages/gateway/src/agents/mission/operations.js";
import type { AgentOrchestrationServices } from "../../../packages/gateway/src/agents/services.js";
import { BotRuntimeRegistry, type ManagedPiRuntimeBinding } from "../../../packages/gateway/src/bots/runtime-registry.js";
import { resolveOrchestratorTurn } from "../../../packages/gateway/src/funded-ai/orchestrator-turn.js";

let fixture: Awaited<ReturnType<typeof createAgentsTestDb>>;
let db: Kysely<MissionDatabase>;
const identity = { ownerId: OWNER, machineId: "machine-1", runtimeSlot: "primary" };
const run = { ownerId: OWNER, runId: "run-1", chatId: "chat-1", executionGeneration: "1", runtimeHandle: "runtime-1" };
const goal = "g1";
const services = () => missionServicesFactory({ db, agents: async () => ({ ownerId: OWNER, computerId: "primary" } as AgentOrchestrationServices) })();
beforeEach(async () => {
  fixture = await createAgentsTestDb();
  db = fixture.db as unknown as Kysely<MissionDatabase>;
  await bootstrapAgentsDatabase(fixture.db);
  await bootstrapMissionDatabase(db);
  await sql`INSERT INTO mission_goals (id,owner_id,program_id,program_name,title,computer_id,create_plan)
    VALUES ('g1',${OWNER},'p','Program','Run tests','primary','{"stopAt":{"budgetMinor":20,"maxHours":1}}')`.execute(db);
});
afterEach(() => fixture.close());

it("resolves the registered Pi run through the elected Mission driver until its lease, approved revision or pause state changes", async () => {
  const conductor = (await services())!.conductor!;
  const registry = new BotRuntimeRegistry();
  const driver: ManagedPiRuntimeBinding = {
    kind: "managed_chat", workspace: { kind: "chat_workspace" },
    ownerId: OWNER, chatId: "chat_goal", runId: "run_driver",
    runtimeHandle: "runtime_00000000000000000000000000000001", executionGeneration: "4", rootFingerprint: "a".repeat(64),
    route: { api: "anthropic-messages", modelId: "claude-sonnet-5", input: ["text"], contextWindow: 200000, maxOutputTokens: 4096 },
    accessSourceId: "matrix_included", requestClass: "interactive", capabilities: [],
  };
  registry.bind(driver);
  const resolve = (target = identity) => resolveOrchestratorTurn(registry, target, driver, "turn_1", conductor.readDriver);
  expect(await resolve()).toBeNull();
  await conductor.approve(OWNER, goal, 0, 1000, 20);
  expect(await resolve()).toBeNull();
  const first = await conductor.elect(goal, identity, driver);
  expect(await resolve()).toEqual({ ...identity, goalId: goal, driverEpoch: first.epoch, chatId: driver.chatId,
    runId: driver.runId, runtimeHandle: driver.runtimeHandle, executionGeneration: driver.executionGeneration, turnId: "turn_1" });
  expect(await resolve({ ...identity, runtimeSlot: "preview" })).toBeNull();
  await db.updateTable("mission_conductor").set({ lease_until: new Date(0) }).where("owner_id", "=", OWNER).where("goal_id", "=", goal).execute();
  expect(await resolve()).toBeNull();
  const renewed = await conductor.elect(goal, identity, driver);
  expect(renewed.epoch).toBeGreaterThan(first.epoch);
  expect(await resolve()).toMatchObject({ driverEpoch: renewed.epoch });
  await db.updateTable("mission_goals").set({ revision: 1 }).where("owner_id", "=", OWNER).where("id", "=", goal).execute();
  expect(await resolve()).toBeNull();
  await conductor.approve(OWNER, goal, 1, 1000, 20);
  await conductor.elect(goal, identity, driver);
  expect(await resolve()).not.toBeNull();
  await conductor.pauseAll(OWNER);
  expect(await resolve()).toBeNull();
});

it("elects one live generation after approval, fences a takeover and invalidates funding liveness on Pause all", async () => {
  const conductor = (await services())!.conductor!;
  await expect(conductor.elect(goal, identity, run)).rejects.toMatchObject({ code: "conflict" });
  await expect(conductor.approve(OWNER, goal, 2, 1000, 20)).rejects.toMatchObject({ code: "stale_revision" });
  await conductor.approve(OWNER, goal, 0, 1000, 20);
  const first = await conductor.elect(goal, identity, run);
  expect(first).toMatchObject({ elected: true });
  const other = { ...run, runId: "run-2" };
  expect(await conductor.elect(goal, identity, other)).toMatchObject({ elected: false });
  expect(await conductor.readDriver(identity, other)).toBeNull();
  expect(await (await services())!.conductor!.readDriver(identity, run)).toMatchObject({ goalId: goal, driverEpoch: first.epoch });
  await conductor.pauseAll(OWNER);
  expect(await conductor.readDriver(identity, run)).toBeNull();
  await expect(conductor.elect(goal, identity, other)).rejects.toMatchObject({ code: "conflict" });
});

it("persists admission and loop counters, pauses on cap and never admits the same event twice", async () => {
  const conductor = (await services())!.conductor!;
  await conductor.approve(OWNER, goal, 0, 1000, 20);
  const lease = await conductor.elect(goal, identity, run);
  const action = { kind: "send" as const, target: "test-worker", text: "Check test results", tokens: 200, costMinor: 5 };
  const submit = (event: string) => conductor.reserve(goal, identity, run, lease.epoch, event, action);
  expect(await submit("event-1")).toBe("admitted");
  expect(await submit("event-1")).toBe("duplicate");
  expect(await submit("event-2")).toBe("admitted");
  expect(await submit("event-3")).toBe("paused");
  expect(await conductor.readDriver(identity, run)).toBeNull();
});

it("only an interactive owner approves the recorded plan or resumes admission", async () => {
  const { createMissionHumanRoutes } = await import("../../../packages/gateway/src/agents/mission/human-routes.js");
  let human = false;
  const app = createMissionHumanRoutes({ services, missionEnabled: async () => true,
    context: { authorize: async () => ({ ownerId: OWNER } as AgentOrchestrationServices), isHuman: () => human } });
  const post = (act: string, value: unknown) => app.request("/mission/" + act, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(value),
  });
  const input = { goalId: goal, revision: 0, tokenCap: 500, costMinor: 15 };
  expect((await post("goals/approve-plan", input)).status).toBe(403);
  human = true;
  expect((await post("goals/approve-plan", input)).status).toBe(200);
  expect((await post("conductor/pause-all", { paused: true })).status).toBe(200);
  await expect((await services())!.conductor!.elect(goal, identity, run)).rejects.toMatchObject({ code: "conflict" });
  human = false;
  expect((await post("conductor/pause-all", { paused: false })).status).toBe(403);
});

it.each([
  ["budget", { tokens: 501, costMinor: 0, parentDepth: 0 }],
  ["cost", { tokens: 0, costMinor: 21, parentDepth: 0 }],
  ["depth", { tokens: 0, costMinor: 0, parentDepth: 4 }],
])("pauses before a spawn exceeds the %s limit", async (_name, limits) => {
  const conductor = (await services())!.conductor!;
  await conductor.approve(OWNER, goal, 0, 500, 20);
  const { epoch } = await conductor.elect(goal, identity, run);
  expect(await conductor.reserve(goal, identity, run, epoch, "new-spawn", {
    kind: "spawn", target: "approved-verifier", ...limits,
  })).toBe("paused");
});

it("expires the exact plan deadline even while the driver's independent lease remains live", async () => {
  const { createConductor } = await import("../../../packages/gateway/src/agents/mission/conductor.js");
  let time = Date.UTC(2026, 11, 9);
  const c = createConductor(db, () => new Date(time));
  await c.approve(OWNER, goal, 0, 40, 20);
  time += 3_590_000;
  await c.approve(OWNER, goal, 0, 40, 20);
  const { epoch } = await c.elect(goal, identity, run);
  expect(await c.readDriver(identity, run)).toMatchObject({ driverEpoch: epoch });
  time += 10_000;
  expect(await c.readDriver(identity, run)).toBeNull();
  await expect(c.reserve(goal, identity, run, epoch, "n1", { kind: "notify", target: "owner", tokens: 0, costMinor: 0 })).rejects.toMatchObject({ code: "conflict" });
  await expect(c.elect(goal, identity, run)).rejects.toMatchObject({ code: "conflict" });
});
