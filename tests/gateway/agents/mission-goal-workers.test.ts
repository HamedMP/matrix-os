import { randomUUID } from "node:crypto";
import { sql } from "kysely";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { BoardGoalCreateRequest } from "@matrix-os/contracts/agents-mission";
import type { ReadMissionGoalWorkers } from "@matrix-os/contracts/mission-goal-workers";
import { createBoardService } from "../../../packages/gateway/src/agents/mission/board-service.js";
import { bootstrapAgentsDatabase } from "../../../packages/gateway/src/agents/database.js";
import { bootstrapMissionDatabase, type MissionDatabase } from "../../../packages/gateway/src/agents/mission/database.js";
import { localFleetSource } from "../../../packages/gateway/src/agents/mission/operations.js";
import { createGoalWorkerTarget } from "../../../packages/gateway/src/agents/mission/goal-workers.js";
import { createAgentsTestDb, OWNER } from "./support.js";

const inventory = ["primary", "preview"].map(runtimeSlot => ({ runtimeSlot, label: runtimeSlot, availability: "available" as const }));
let main: Awaited<ReturnType<typeof createAgentsTestDb>>;
let other: typeof main;
beforeEach(async () => {
  main = await createAgentsTestDb();
  other = await createAgentsTestDb();
  await bootstrapAgentsDatabase(main.db);
  await bootstrapAgentsDatabase(other.db);
  await bootstrapMissionDatabase(main.db.withTables<MissionDatabase>());
});
afterEach(async () => { await main.close(); await other.close(); });

it("lists a new named program with zero workers before its first goal", async () => {
  const board = createBoardService({ db: main.db.withTables<MissionDatabase>(), fleet: localFleetSource("same-handle") });
  const program = await board.createProgram(OWNER, { clientRequestId: randomUUID(), name: "Release" });
  const read = vi.fn<ReadMissionGoalWorkers>();
  const result = await board.listGoals(OWNER, { programId: program.id }, async () => inventory,
    { read, signal: new AbortController().signal });
  expect(result).toMatchObject({ program: { id: program.id, goalCount: 0, agentCount: 0 }, goals: [] });
  expect(read).not.toHaveBeenCalled();
});

it("counts every active program goal on the authorized gateways, even past the visible page, and limits the merged drawer", async () => {
  const db = main.db.withTables<MissionDatabase>();
  const board = createBoardService({ db, fleet: localFleetSource("same-handle") });
  const plan: BoardGoalCreateRequest = { clientRequestId: randomUUID(), title: "First goal", computerIds: ["primary", "preview"],
    agentMix: [{ harness: "claude", count: 1 }], needsYouRouting: "inbox", stopAt: { budgetMinor: null, maxHours: 1 } };
  const first = await board.createGoal(OWNER, plan, inventory);
  const { program_id: programId, create_plan: firstPlan } = await db.selectFrom("mission_goals").select(["program_id", "create_plan"])
    .where("owner_id", "=", OWNER).where("id", "=", first.id).executeTakeFirstOrThrow();
  await sql`INSERT INTO mission_goals (owner_id,id,program_id,program_name,title,computer_id,create_plan,updated_at)
    SELECT ${OWNER}, 'later-' || i, ${programId}, 'My goals', 'Later', 'primary', ${JSON.stringify(firstPlan)}::jsonb,
    now() + interval '1 minute' FROM generate_series(1,100) i`.execute(db);
  await sql`INSERT INTO mission_goals (owner_id,id,program_id,program_name,title,computer_id,agent_count)
    VALUES (${OWNER}, 'imported', ${programId}, 'My goals', 'Imported worker snapshot', 'primary', 2)`.execute(db);
  for (const fixture of [main, other]) {
    await sql`INSERT INTO agent_nodes (id,owner_id,computer_id,workspace_id,tab_id,incarnation,name,labels,harness,
      placement,focus,pin_side,lifetime,keep,state,created_by,depth,revision,last_progress_at,created_at)
      SELECT 'node-' || i, ${OWNER}, 'same-handle', 'ws', 't' || i, '1', 'Worker', jsonb_build_object('goal', ${first.id}::text),
      'claude','tab',false,false,'outlive',true,'live','user',0,1,now(),now() FROM generate_series(1,31) i`.execute(fixture.db);
  }
  const target = (runtimeSlot: string) => createGoalWorkerTarget(runtimeSlot === "primary" ? main.db : other.db, { ownerId: OWNER, computerId: "same-handle", runtimeSlot });
  const read = vi.fn<ReadMissionGoalWorkers>((query, signal) => target(query.runtimeSlot)(OWNER, query, signal));
  const options = { read, signal: new AbortController().signal };
  const full = () => Promise.resolve(inventory);
  const list = await board.listGoals(OWNER, { limit: 1 }, full, options);
  expect(list.goals[0]?.id).not.toBe(first.id);
  expect(list.program?.agentCount).toBe(64);
  expect(read.mock.calls.map(([q]) => q.operation === "agents.goals.list" ? q.goalIds.length : 0).sort((a,b) => a-b)).toEqual([1, 1, 100, 100]);
  const detail = await board.getGoal(OWNER, first.id, full, options);
  expect(detail.goal.agentCount).toBe(62);
  expect(detail.children).toHaveLength(50);
  expect(new Set(detail.children.map(child => child.runtimeSlot))).toEqual(new Set(["primary", "preview"]));
  read.mockClear();
  const restricted = await board.getGoal(OWNER, first.id, async () => [inventory[0]!], options);
  expect(restricted.goal.agentCount).toBe(31);
  expect(read.mock.calls.map(([q]) => q.runtimeSlot)).toEqual(["primary"]);
  expect(await target("preview")(OWNER, { operation: "agents.goals.get", goalId: first.id, runtimeSlot: "primary" }, options.signal)).toEqual({ status: "denied" });
  const excluded = await board.getGoal(OWNER, first.id, async () => [], options);
  expect(excluded).toMatchObject({ children: [], goal: { agentCount: 0 } });
  expect(read).toHaveBeenCalledTimes(1);
  const offline = async () => [inventory[0]!, { ...inventory[1]!, availability: "unavailable" as const }];
  await expect(board.getGoal(OWNER, first.id, offline, options)).rejects.toMatchObject({ code: "unavailable" });
  read.mockResolvedValue({ status: "denied" });
  await expect(board.getGoal(OWNER, first.id, full, options)).rejects.toMatchObject({ code: "unavailable" });
  read.mockResolvedValue({ status: "unavailable" });
  await expect(board.listGoals(OWNER, { limit: 1 }, full, options)).rejects.toMatchObject({ code: "unavailable" });
  read.mockResolvedValue({ status: "ok", operation: "agents.goals.get", goalId: "wrong", count: 0, children: [] });
  await expect(board.getGoal(OWNER, first.id, full, options)).rejects.toMatchObject({ code: "unavailable" });
});


it("aborts one overdue read without returning a successful partial count", async () => {
  const board = createBoardService({ db: main.db.withTables<MissionDatabase>(), fleet: localFleetSource("same-handle") });
  const goal = await board.createGoal(OWNER, { clientRequestId: randomUUID(), title: "Stop waiting", computerIds: ["primary", "preview"],
    agentMix: [{ harness: "claude", count: 1 }], needsYouRouting: "inbox", stopAt: { budgetMinor: null, maxHours: 1 } }, inventory);
  const cancel = new AbortController();
  const read = vi.fn<ReadMissionGoalWorkers>((query) => query.runtimeSlot === "preview" ? new Promise(() => {}) :
    Promise.resolve({ status: "ok", operation: "agents.goals.get", goalId: goal.id, count: 0, children: [] }));
  const detail = board.getGoal(OWNER, goal.id, async () => inventory, { read, signal: cancel.signal });
  await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(2));
  cancel.abort();
  await expect(detail).rejects.toMatchObject({ code: "unavailable" });
  expect(read.mock.calls.every(([, signal]) => signal.aborted)).toBe(true);
});
