import { randomUUID } from "node:crypto";
import { Kysely } from "kysely";
import { KyselyPGlite } from "kysely-pglite";
import { createTestPGlite } from "../../helpers/pglite-test-helper.js";
import { expect, it, vi } from "vitest";
import type { FleetAccount } from "@matrix-os/contracts/agents-mission";
import { bootstrapAgentsDatabase, type AgentsDatabase } from "../../../packages/gateway/src/agents/database.js";
import { createSpawnService } from "../../../packages/gateway/src/agents/spawn-service.js";
import { checkpointMoveReplacement } from "../../../packages/gateway/src/agents/mission/move-replacement.js";
import { createBoardService } from "../../../packages/gateway/src/agents/mission/board-service.js";
import { bootstrapMissionDatabase, type MissionDatabase } from "../../../packages/gateway/src/agents/mission/database.js";
import { localFleetSource } from "../../../packages/gateway/src/agents/mission/operations.js";
import { OWNER } from "./support.js";

it("reopens the launched member after restart, distinguishes two same-harness accounts, and retains explicit policy consent", async () => {
  const initial = await createTestPGlite();
  const agents = new Kysely<AgentsDatabase>({ dialect: initial.dialect });
  const db = agents.withTables<MissionDatabase>();
  let snapshot: Blob;
  let persistedMoveId: string;
  let persistedNodeId: string;
  const accounts: FleetAccount[] = ["seat-a", "seat-b"].map(accountId => ({
    accountId, harness: "claude", label: accountId, level: "ok", fiveHourPct: null, weeklyPct: null,
    resetsAt: null, weeklyResetsAt: null, agentCount: null, runOutEstimate: null, observedAt: new Date().toISOString(), stale: false,
  }));
  const fleet = { ...localFleetSource("primary"), accounts: async () => accounts };
  const runner = { start: vi.fn(async () => {}), cancel: vi.fn(async () => {}) };
  const reopen = () => createBoardService({ db, fleet, localComputerId: "primary", moveRunner: runner });
  let member: string | null = "seat-b";
  const spawn = createSpawnService({ db: agents, homePath: "/home/matrix", computerId: "primary", runner: {
    async run(input) {
      const ref = { workspaceId: "ws", tabId: input.name };
      input.onStarted?.({ ref, tab: { name: input.name, incarnation: "1" }, poolMemberId: member });
      return { ref };
    },
  } });
  const launch = (name: string) => spawn.spawn(OWNER, { name, harness: "claude", target: "tab", clientRequestId: randomUUID(),
    labels: { pool_member_id: "seat-a" }, background: true, lifetime: "outlive", keep: true, pinSide: false }, { kind: "user" });
  try {
    await bootstrapAgentsDatabase(agents);
    await bootstrapMissionDatabase(db);
    const { node } = await launch("bound");
    const board = reopen();
    expect((await board.fleet(OWNER)).accounts.map(account => account.agentCount)).toEqual([0, 1]);
    expect((await board.moveOptions(OWNER, node.id)).options.map(option => option.target.accountId)).toEqual(["seat-a"]);
    const input = { nodeIds: [node.id], to: { harness: "claude", accountId: "seat-a" }, setPoolPolicyHandOff: true, clientRequestId: randomUUID() };
    const [move] = await board.startMoves(OWNER, input);
    expect((await reopen().getMove(OWNER, move!.id)).from.accountId).toBe("seat-b");
    expect(await db.selectFrom("mission_moves").select("set_pool_policy_hand_off").where("id", "=", move!.id).executeTakeFirstOrThrow())
      .toEqual({ set_pool_policy_hand_off: true });
    await reopen().startMoves(OWNER, { ...input, setPoolPolicyHandOff: false });
    expect(runner.start).toHaveBeenCalledTimes(1);
    expect(runner.start).toHaveBeenCalledWith(OWNER, expect.objectContaining({ setPoolPolicyHandOff: true }));
    await db.updateTable("mission_moves").set({ state: "starting" }).where("id", "=", move!.id).execute();
    member = "seat-a";
    const replacement = await launch("replacement");
    const completeSource = "a".repeat(8183) + "synthetic-sensitive-boundary" + "🧪".repeat(40);
    const redactHandoffText = vi.fn((text: string) => text.replace("synthetic-sensitive-boundary", "[x]"));
    const checkpoint = { db, redactHandoffText };
    const observed = { nodeId: replacement.node.id, poolMemberId: member };
    await expect(checkpointMoveReplacement(checkpoint, OWNER, move!.id, { ...observed, poolMemberId: "seat-b" }, completeSource))
      .rejects.toMatchObject({ code: "conflict" });
    expect((await board.getMove(OWNER, move!.id)).newNodeId).toBeNull();
    const turn = await checkpointMoveReplacement(checkpoint, OWNER, move!.id, observed, completeSource);
    expect(redactHandoffText).toHaveBeenCalledWith(completeSource);
    expect(turn.summary).toContain("[x]");
    expect(turn.summary).not.toMatch(/synthetic|�/);
    expect(Buffer.byteLength(turn.summary)).toBeLessThanOrEqual(8192);
    expect((await reopen().getMove(OWNER, move!.id))).toMatchObject({
      newNodeId: replacement.node.id, state: "verifying", summaryBytes: Buffer.byteLength(turn.summary),
    });
    expect(await checkpointMoveReplacement(checkpoint, OWNER, move!.id, observed, "changed after restart")).toEqual(turn);
    expect((await reopen().fleet(OWNER)).accounts.map(account => account.agentCount)).toEqual([1, 1]);
    await db.updateTable("agent_nodes").set({ state: "finished" }).where("id", "=", node.id).execute();
    expect((await reopen().fleet(OWNER)).accounts.map(account => account.agentCount)).toEqual([1, 0]);
    member = null;
    const legacy = await launch("unattributed");
    expect((await reopen().fleet(OWNER)).accounts.map(account => account.agentCount)).toEqual([null, null]);
    const [unknownSource] = await board.startMoves(OWNER, { ...input, nodeIds: [legacy.node.id], clientRequestId: randomUUID() });
    expect((await reopen().getMove(OWNER, unknownSource!.id)).from.accountId).toBeNull();
    expect((await reopen().moveOptions(OWNER, legacy.node.id)).options).toHaveLength(2);
    const remoteFleet = { ...fleet, computers: async () => [
      ...(await fleet.computers(OWNER)), { ...(await fleet.computers(OWNER))[0]!, computerId: "secondary", state: "offline" as const },
    ] };
    const remote = createBoardService({ db, fleet: remoteFleet, localComputerId: "primary" });
    expect((await remote.fleet("another-owner")).accounts.map(account => account.agentCount)).toEqual([null, null]);
    expect((await reopen().fleet("another-owner")).accounts.map(account => account.agentCount)).toEqual([0, 0]);
    await db.updateTable("agent_nodes").set({ state: "finished" }).where("id", "=", legacy.node.id).execute();
    persistedMoveId = move!.id;
    persistedNodeId = replacement.node.id;
    snapshot = await initial.client.dumpDataDir("none");
  } finally {
    await spawn.close();
    await agents.destroy();
  }

  const restarted = await KyselyPGlite.create({ loadDataDir: snapshot });
  const recoveredAgents = new Kysely<AgentsDatabase>({ dialect: restarted.dialect });
  const restored = recoveredAgents.withTables<MissionDatabase>();
  try {
    expect((await bootstrapAgentsDatabase(recoveredAgents)).applied).toEqual([]);
    expect(await bootstrapMissionDatabase(restored)).toEqual([]);
    const recovered = createBoardService({ db: restored, fleet, localComputerId: "primary" });
    expect((await recovered.fleet(OWNER)).accounts.map(account => account.agentCount)).toEqual([1, 0]);
    expect(await recovered.getMove(OWNER, persistedMoveId)).toMatchObject({
      newNodeId: persistedNodeId, state: "verifying", from: { accountId: "seat-b" }, to: { accountId: "seat-a" },
    });
    const row = await restored.selectFrom("mission_moves").select(["set_pool_policy_hand_off", "handoff_summary"])
      .where("owner_id", "=", OWNER).where("id", "=", persistedMoveId).executeTakeFirstOrThrow();
    expect(row.set_pool_policy_hand_off).toBe(true);
    expect(row.handoff_summary).toContain("[x]");
  } finally {
    await recoveredAgents.destroy();
  }
});
