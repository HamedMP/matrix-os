import { BoardGoalPlanSchema } from "@matrix-os/contracts/agents-mission";
import type { PermittedPlacement } from "@matrix-os/contracts/mission-placements";
import { parseMissionGoalWorkersReply, type MissionGoalWorkersQuery, type ReadMissionGoalWorkers } from "@matrix-os/contracts/mission-goal-workers";
import { AgentsError } from "../errors.js";

export interface BoardWorkerReads {
  read: ReadMissionGoalWorkers;
  signal?: AbortSignal;
}

export type ActiveWorkerReads = Required<BoardWorkerReads>;

type Membership = { id: string; program_id: string; create_plan: unknown; agent_count: number };

function plannedTargets(plan: unknown, placements: readonly PermittedPlacement[]) {
  const parsed = BoardGoalPlanSchema.safeParse(plan);
  if (!parsed.success) throw new AgentsError("unavailable");
  const targets = new Set(parsed.data.computerIds);
  return placements.filter(row => targets.has(row.runtimeSlot));
}

/** The same abort signal covers every batch, including transports that settle after the deadline. */
export async function withinWorkerDeadline<T>(options: BoardWorkerReads | undefined, run: (options?: ActiveWorkerReads) => Promise<T>): Promise<T> {
  if (!options) return run();
  const timeout = AbortSignal.timeout(8_000);
  const controller = new AbortController();
  const signal = AbortSignal.any([timeout, controller.signal, ...(options.signal ? [options.signal] : [])]);
  signal.throwIfAborted();
  let onAbort: (() => void) | undefined;
  try {
    const stopped = new Promise<never>((_, reject) => {
      onAbort = () => reject(new AgentsError("unavailable"));
      signal.addEventListener("abort", onAbort, { once: true });
    });
    return await Promise.race([run({ read: options.read, signal }), stopped]);
  } finally {
    if (onAbort) signal.removeEventListener("abort", onAbort);
    controller.abort();
  }
}

async function verifiedRead(read: ReadMissionGoalWorkers, signal: AbortSignal, query: MissionGoalWorkersQuery) {
  signal.throwIfAborted();
  const payload = await read(query, signal).catch((error: unknown) => {
    console.warn("[agents] Goal worker read unavailable", error instanceof Error ? error.name : "UnknownError");
    throw new AgentsError("unavailable");
  });
  const reply = parseMissionGoalWorkersReply(query, payload);
  if (reply.status !== "ok") throw new AgentsError("unavailable");
  return reply;
}

export async function distributedGoalCounts(rows: readonly Membership[], placements: readonly PermittedPlacement[], { read, signal }: ActiveWorkerReads) {
  const goalCounts = new Map<string, number>();
  const bySlot = new Map<string, string[]>();
  for (const row of rows) {
    goalCounts.set(row.id, row.create_plan ? 0 : row.agent_count);
    if (!row.create_plan) continue;
    for (const placement of plannedTargets(row.create_plan, placements)) {
      if (placement.availability !== "available") throw new AgentsError("unavailable");
      const goals = bySlot.get(placement.runtimeSlot);
      if (goals) goals.push(row.id);
      else bySlot.set(placement.runtimeSlot, [row.id]);
    }
  }
  // At most four outstanding reads, regardless of inventory size or number of pages.
  const batches: MissionGoalWorkersQuery[] = [];
  for (const [runtimeSlot, goals] of bySlot) {
    for (let start = 0; start < goals.length; start += 100) {
      batches.push({ operation: "agents.goals.list", runtimeSlot, goalIds: goals.slice(start, start + 100) });
    }
  }
  const pending = batches.values();
  await Promise.all(Array.from({ length: Math.min(4, batches.length) }, async () => {
    for (const query of pending) {
      const reply = await verifiedRead(read, signal, query);
      if (reply.operation !== "agents.goals.list") throw new AgentsError("unavailable");
      for (const { goalId, count } of reply.counts) goalCounts.set(goalId, goalCounts.get(goalId)! + count);
    }
  }));
  const programCounts = new Map<string, number>();
  for (const row of rows) programCounts.set(row.program_id, (programCounts.get(row.program_id) ?? 0) + goalCounts.get(row.id)!);
  return { goalCounts, programCounts };
}

export async function distributedGoalDetail(goalId: string, plan: unknown, placements: readonly PermittedPlacement[], { read, signal }: ActiveWorkerReads) {
  const targets = plannedTargets(plan, placements);
  const results = await Promise.all(targets.map(async ({ runtimeSlot, label, availability }) => {
    if (availability !== "available") throw new AgentsError("unavailable");
    const reply = await verifiedRead(read, signal, { operation: "agents.goals.get", runtimeSlot, goalId });
    if (reply.operation !== "agents.goals.get") throw new AgentsError("unavailable");
    return { count: reply.count, children: reply.children.map(worker => ({ ...worker, runtimeSlot, computerName: label, lastLine: null })) };
  }));
  const newest = results.flatMap(result => result.children).sort((a, b) =>
    Date.parse(b.lastProgressAt) - Date.parse(a.lastProgressAt) || a.runtimeSlot.localeCompare(b.runtimeSlot) || a.nodeId.localeCompare(b.nodeId)).slice(0, 50);
  return {
    children: newest.map(({ lastProgressAt: _at, ...worker }) => worker),
    count: results.reduce((sum, result) => sum + result.count, 0), observedAt: newest[0]?.lastProgressAt ?? null,
  };
}
