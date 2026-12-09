import type { Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAgentsMissionClient } from "../../../packages/client/src/agents/mission-client.js";
import { bootstrapAgentsDatabase } from "../../../packages/gateway/src/agents/database.js";
import { createBoardService } from "../../../packages/gateway/src/agents/mission/board-service.js";
import { bootstrapMissionDatabase, type MissionDatabase } from "../../../packages/gateway/src/agents/mission/database.js";
import { localFleetSource, registerMissionOperations, type MissionServices } from "../../../packages/gateway/src/agents/mission/operations.js";
import { createPagesService } from "../../../packages/gateway/src/agents/mission/pages-service.js";
import { createRulesService } from "../../../packages/gateway/src/agents/mission/rules-service.js";
import { clearOperationHandlers, createOperationHandlerLookup } from "../../../packages/gateway/src/public-api/operation-handlers.js";
import { createAgentsTestDb, OWNER } from "./support.js";

// Fault detected: mission control reachable without both flags or the owner gate, or an app/token
// starting work on another computer, spending money or approving a prompt.
describe("agents mission App OS operations", () => {
  let fixture: Awaited<ReturnType<typeof createAgentsTestDb>>;
  let flags = new Set(["studio_v2_agents", "agents_mission_control"]);
  const call = (operation: string, input: unknown, principal: { userId: string; source: string } = { userId: OWNER, source: "jwt" }) =>
    createOperationHandlerLookup({ isEnabled: async (flag) => flags.has(flag) })(operation as never)!(principal as never, input);

  beforeEach(async () => {
    fixture = await createAgentsTestDb();
    flags = new Set(["studio_v2_agents", "agents_mission_control"]);
    const db = fixture.db as unknown as Kysely<MissionDatabase>;
    await bootstrapAgentsDatabase(fixture.db);
    await bootstrapMissionDatabase(db);
    const decisions = { decide: vi.fn() };
    const services: MissionServices = {
      ownerId: OWNER,
      board: createBoardService({ db, fleet: localFleetSource("primary") }),
      rules: createRulesService({ db, decisions }),
      pages: createPagesService({ db, decisions, send: vi.fn() }),
    };
    clearOperationHandlers();
    registerMissionOperations({ services: async () => services, ownerIds: [OWNER], env: { NODE_ENV: "production" } });
  });
  afterEach(async () => {
    clearOperationHandlers();
    await fixture.close();
  });

  it("serves the owner, refuses everyone else, and is unavailable unless both flags are on", async () => {
    expect(await call("agents.goals.list", {})).toMatchObject({ ok: true, result: { program: null, goals: [] } });
    expect(await call("agents.fleet.get", {})).toMatchObject({ ok: true, result: { computers: [{ name: "This computer" }] } });
    expect(await call("agents.goals.list", {}, { userId: "someone_else", source: "jwt" })).toMatchObject({ ok: false, error: { code: "not_found" } });
    flags.delete("agents_mission_control");
    expect(await call("agents.goals.list", {})).toMatchObject({ ok: false, error: { code: "unavailable" } });
  });

  it("creates a durable Board goal, preserves its complete plan, and binds retries to that intent", async () => {
    const programId = "30fa9f49-fce7-498c-843e-c1cbabadc808";
    await fixture.db.insertInto("agent_spaces").values({ id: programId, owner_id: OWNER, name: "Release",
      project_id: null, archived_at: null, created_at: new Date(), revision: 1 }).execute();
    const input = {
      programId, clientRequestId: "ee7807f0-846c-4bfd-ab59-48511c596166", title: "Verify launch",
      specPath: "specs/launch.md", specComputerId: "primary", computerIds: ["primary"], plannedLayers: 2,
      repo: "owner/repo", agentMix: [{ harness: "codex", count: 2 }], needsYouRouting: "inbox_phone", stopAt: { budgetMinor: 2500, maxHours: 4 },
    };
    const create = (body: typeof input) => call("agents.goals.create", body);
    expect(await call("agents.goals.create", input, { userId: "elsewhere", source: "jwt" })).toMatchObject({ ok: false });
    expect(await create({ ...input, computerIds: ["other"] })).toMatchObject({ ok: false, error: { code: "not_found" } });
    expect(await create({ ...input, specComputerId: "other" })).toMatchObject({ ok: false, error: { code: "not_found" } });
    expect(await create({ ...input, programId: "unknown" })).toMatchObject({ ok: false, error: { code: "not_found" } });
    const [first, retry] = await Promise.all([create(input), create(input)]);
    expect(first).toMatchObject({ ok: true, result: { id: input.clientRequestId, agentCount: 0, layersPlanned: 2 } });
    expect(retry).toEqual(first);
    expect(await call("agents.goals.create", { ...input, programId: undefined })).toMatchObject({ ok: false, error: { code: "conflict" } });
    expect(await create({ ...input, stopAt: { budgetMinor: 5000, maxHours: 8 } })).toMatchObject({ ok: false, error: { code: "conflict" } });
    expect(await call("agents.goals.list", { programId })).toMatchObject({ result: { program: { name: "Release", goalCount: 1 } } });
    expect(await call("agents.goals.get", { goalId: input.clientRequestId })).toMatchObject({ result: { plan: input, children: [] } });
  });

  it("files concurrent first goals under one private My goals program and replays a lost reply", async () => {
    const input = {
      clientRequestId: "ee7807f0-846c-4bfd-ab59-48511c596166", title: "Verify launch",
      computerIds: ["primary"], agentMix: [{ harness: "codex" as const, count: 1 }],
      needsYouRouting: "inbox" as const, stopAt: { budgetMinor: null, maxHours: 1 },
    };
    const create = (body: typeof input) => call("agents.goals.create", body);
    expect(await create({ ...input, computerIds: ["missing"] })).toMatchObject({ ok: false });
    expect(await fixture.db.selectFrom("agent_spaces").select("id").execute()).toHaveLength(0);
    const second = { ...input, clientRequestId: "006303da-d869-4fec-ab0d-2ae504950c4c", title: "Check docs" };
    const [first, retry, another] = await Promise.all([create(input), create(input), create(second)]);
    expect(first).toMatchObject({ ok: true, result: { id: input.clientRequestId } });
    expect(retry).toEqual(first);
    expect(another).toMatchObject({ ok: true });
    const [space] = await fixture.db.selectFrom("agent_spaces").selectAll().where("owner_id", "=", OWNER).execute();
    expect(space).toMatchObject({ name: "My goals" });
    expect(await call("agents.goals.list", {})).toMatchObject({ result: {
      programs: [{ id: space!.id, name: "My goals", goalCount: 2 }], program: { id: space!.id },
    } });
    expect(await call("agents.goals.get", { goalId: input.clientRequestId })).toMatchObject({ result: { plan: { ...input, programId: space!.id } } });
    expect(await create({ ...input, title: "Changed after submission" })).toMatchObject({ ok: false, error: { code: "conflict" } });

    const fleet = localFleetSource("primary");
    const [primary] = await fleet.computers(OWNER);
    const reopened = createBoardService({ db: fixture.db as unknown as Kysely<MissionDatabase>,
      fleet: { ...fleet, computers: async () => [primary!, { ...primary!, computerId: "build" }] } });
    expect((await reopened.createGoal(OWNER, input)).id).toBe(input.clientRequestId);
    await expect(reopened.createGoal("another_owner", { ...input, programId: space!.id })).rejects.toMatchObject({ code: "not_found" });
    await reopened.createGoal("another_owner", { ...input, computerIds: ["primary", "build"] });
    await reopened.createGoal("another_owner", second);
    const other = await reopened.listGoals("another_owner", {});
    expect(other.program).toMatchObject({ name: "My goals", goalCount: 2, computerCount: 2 });
    expect(other.program!.id).not.toBe(space!.id);
    expect(await fixture.db.selectFrom("agent_spaces").select("id").execute()).toHaveLength(2);
  });

  it("keeps approve-scoped operations to an interactive owner session and maps errors to App OS codes", async () => {
    const token = { userId: OWNER, source: "api-token" };
    const move = { nodeIds: ["n1"], to: { harness: "codex", accountId: "a" }, clientRequestId: "6f1c3b9e-2b7a-4c1e-9d55-1b2a3c4d5e6f" };
    expect(await call("agents.moves.start", move, token)).toMatchObject({ ok: false, error: { code: "denied" } });
    expect(await call("agents.capacity.createJobComputer", { quoteId: "q", clientRequestId: move.clientRequestId }, token)).toMatchObject({ ok: false, error: { code: "denied" } });
    // No move runner wired yet: nothing starts.
    expect(await call("agents.moves.start", move)).toMatchObject({ ok: false, error: { code: "unavailable" } });
    expect(await call("agents.goals.get", { goalId: "nope" })).toMatchObject({ ok: false, error: { code: "not_found" } });
  });
});

describe("createAgentsMissionClient", () => {
  it("adapts the generated agents namespace, unwrapping list results, once per client", async () => {
    const agents = {
      moves: { list: vi.fn().mockResolvedValue({ moves: [{ id: "m1" }] }) },
      refs: { search: vi.fn().mockResolvedValue({ targets: [{ label: "x" }] }) },
      heavyQueue: { list: vi.fn().mockResolvedValue({ items: [] }) },
    };
    const computer = { agents } as never;
    const client = createAgentsMissionClient(computer);
    expect(createAgentsMissionClient(computer)).toBe(client);
    expect(await client.moves.list()).toEqual([{ id: "m1" }]);
    expect(await client.refs.search({ q: "ws9" })).toEqual([{ label: "x" }]);
    expect(agents.refs.search).toHaveBeenCalledWith({ q: "ws9" }, undefined);
  });
});
