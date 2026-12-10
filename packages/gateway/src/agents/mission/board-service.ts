import { fleetAccountCounts } from "./fleet-accounts.js";
import { createJobComputerService } from "./job-computers.js";
import { distributedGoalCounts, distributedGoalDetail, withinWorkerDeadline, type ActiveWorkerReads, type BoardWorkerReads } from "./distributed-goal-workers.js";
import { createGoalWorkerTarget, goalWorkerCount, goalWorkerCounts, localWorkerComputer, readGoalWorkers } from "./goal-workers.js";
import { createBoardProgram, listBoardPrograms, programGoalSpec, resolveBoardProgram } from "./board-program.js";
import { boardComputers, type BoardPlacements } from "./placement-inventory.js";
import type { WorkComputerProvisioner } from "@matrix-os/contracts/work-computers";
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { sql, type Kysely, type Selectable } from "kysely";
import {
  BoardGoalCreateRequestSchema, BoardGoalPlanSchema, plannedGoalSubtitle, GOAL_ROW_STATES, GoalLayerSchema, type BoardGoalCreateRequest, type BoardProgramCreateRequest, type CapacityOverview, type FleetAccount, type FleetComputer, type FleetSnapshot, type GoalDetail, type GoalRowState,
  type GoalSummary, type GoalsListRequest, type GoalsListResponse, type HeavyQueueItem, type JobComputer, type JobComputerQuote, type Move,
  type MoveOptionsResponse, type MoveRequest, type ReclaimProposal,
} from "@matrix-os/contracts/agents-mission";
import { AgentsError } from "../errors.js";
import type { MissionDatabase, MissionGoalsTable, MissionHeavyJobsTable, MissionMovesTable, MissionReclaimTable } from "./database.js";

/** GitHub columns older than this are dimmed and never shown as passing (MC-1.6). */
export const GITHUB_STALE_MS = 10 * 60_000;
/** Heavy jobs one computer runs at once while saturated, including "Start anyway" (MC-6.2). */
export const DEFAULT_HEAVY_SLOTS = 2;
/** A started heavy job holds its slot this long without a finish signal (the held-hook timeout). */
export const HEAVY_SLOT_HOLD_MS = 10 * 60_000;
const MOVE_TERMINAL = ["done", "failed", "cancelled"] as const;
const MOVE_CANCELLABLE = ["requested", "summarizing", "approvals_cancelled", "starting", "verifying"];


/** Where computer health and account usage come from (WS-3 computers, WS-15 `system.capacity` and `usage.summary`). */
export interface FleetSource {
  local?: { computerId: string; runtimeSlot: string };
  computers(ownerId: string): Promise<FleetComputer[]>;
  /** Null when the account inventory is unavailable, an empty array after a successful read. */
  accounts(ownerId: string): Promise<FleetAccount[] | null>;
}

/** Runs a move's steps (MC-4.5) through WS-1 tabs and WS-15 accounts. Absent: Move answers `unavailable`, nothing starts. */
export interface MoveRunner {
  start(ownerId: string, move: Move): Promise<void>;
  cancel(ownerId: string, moveId: string): Promise<void>;
}

/** Prices a temporary job computer with WS-15 sizes and the owner's budget; never provisions. */
export interface JobComputerPricer {
  quote(ownerId: string, input: { goalId: string; jobLabel: string }): Promise<Omit<JobComputerQuote, "quoteId" | "expiresAt">>;
}

/** Upper bound for the program-totals read (state counts across all active goals). */
const PROGRAM_TOTALS_MAX = 5_000;

function encodeGoalCursor(cursor: { updatedAt: string; id: string }): string {
  return Buffer.from(JSON.stringify(cursor), "utf8").toString("base64url");
}

/** An opaque Board cursor; anything else is `invalid_request`, never a silent first page. */
function decodeGoalCursor(cursor: string): { updatedAt: string; id: string } {
  try {
    const value = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")) as { updatedAt?: unknown; id?: unknown };
    if (typeof value.updatedAt === "string" && !Number.isNaN(Date.parse(value.updatedAt)) && typeof value.id === "string" && value.id.length <= 128) {
      return { updatedAt: value.updatedAt, id: value.id };
    }
  } catch (error: unknown) {
    if (!(error instanceof SyntaxError)) throw error;
  }
  throw new AgentsError("invalid_request");
}

function iso(value: Date | string | null): string | null {
  return value === null ? null : new Date(value).toISOString();
}

/** MC-1.2: row state on the server, highest priority wins. */
export function deriveGoalState(row: Pick<Selectable<MissionGoalsTable>, "ci" | "findings" | "needs_you_count" | "stall" | "layers" | "planned_layers">): GoalRowState {
  const findings = (row.findings as Array<{ severity: string }>) ?? [];
  if (row.ci === "fail" || findings.some((finding) => finding.severity === "P0" || finding.severity === "P1")) return "failed";
  if (row.needs_you_count > 0) return "needs_you";
  if (row.stall) return "stalled";
  const layers = (row.layers as Array<{ state: string }>) ?? [];
  if (row.planned_layers > 0 && layers.length >= row.planned_layers && layers.every((layer) => layer.state === "merged")) return "done";
  return "on_track";
}

function toSummary(row: Selectable<MissionGoalsTable>, now: Date, computers: readonly FleetComputer[]): GoalSummary {
  const plan = !row.subtitle && row.create_plan ? BoardGoalPlanSchema.safeParse(row.create_plan) : null;
  const layers = (row.layers as Array<{ state: string }>) ?? [];
  const observed = row.github_observed_at ? new Date(row.github_observed_at) : null;
  const stale = observed === null || now.getTime() - observed.getTime() > GITHUB_STALE_MS;
  return {
    id: row.id, title: row.title, subtitle: plan?.success ? plannedGoalSubtitle(plan.data, computers) : row.subtitle, state: deriveGoalState(row), specPath: row.spec_path,
    specState: (row.spec_path ? row.spec_state : "missing") as GoalSummary["specState"], specChangedAt: iso(row.spec_changed_at),
    layersDone: layers.filter((layer) => layer.state === "merged").length, layersPlanned: row.planned_layers,
    prLine: row.pr_line && stale ? row.pr_line.replace("CI ✓", "CI —") : row.pr_line, ci: stale && row.ci === "pass" ? "unknown" : row.ci as GoalSummary["ci"],
    findingsLine: summarizeFindings(row.findings as Array<{ severity: string }>), qa: qaSummary(row.qa as Array<{ result: string }>), lastActivity: row.last_activity,
    needsYouCount: row.needs_you_count, agentCount: row.agent_count,
    stamp: !observed && row.create_plan ? { source: "owner", observedAt: new Date(row.created_at).toISOString(), stale: false }
      : { source: "github", observedAt: (observed ?? new Date(row.updated_at)).toISOString(), stale }, revision: row.revision,
  };
}

function summarizeFindings(findings: Array<{ severity: string }>): string | null {
  if (!findings?.length) return null;
  const counts = new Map<string, number>();
  for (const finding of findings) counts.set(finding.severity, (counts.get(finding.severity) ?? 0) + 1);
  return [...counts].sort(([a], [b]) => a.localeCompare(b)).map(([sev, n]) => `${n} ${sev}`).join(" · ");
}

function qaSummary(qa: Array<{ result: string }>): GoalSummary["qa"] {
  if (!qa?.length || qa.every((entry) => entry.result === "not_reported")) return "not_reported";
  return qa.some((entry) => entry.result === "fail") ? "fail" : qa.some((entry) => entry.result === "pass") ? "pass" : "not_reported";
}

function toMove(row: Selectable<MissionMovesTable>): Move {
  return {
    id: row.id, nodeId: row.node_id, newNodeId: row.new_node_id, from: row.from_target as Move["from"], to: row.to_target as Move["to"],
    initiator: row.initiator as Move["initiator"], agentLabel: row.agent_label, fromLabel: row.from_label, toLabel: row.to_label, toComputerName: row.to_computer_name,
    summaryBytes: row.summary_bytes, approvalsReset: row.approvals_reset, state: row.state as Move["state"], error: row.error, revision: row.revision,
    createdAt: new Date(row.created_at).toISOString(), finishedAt: iso(row.finished_at),
  };
}

function toQueueItem(row: Selectable<MissionHeavyJobsTable>, position: number): HeavyQueueItem {
  return {
    id: row.id, computerId: row.computer_id, kind: row.kind as HeavyQueueItem["kind"], label: row.label, detail: row.detail,
    runOnComputerName: row.kind === "spawn" ? row.run_on_computer_name : null, position, estimate: row.estimate, state: row.state as HeavyQueueItem["state"],
    queuedAt: new Date(row.queued_at).toISOString(),
  };
}

function toReclaim(row: Selectable<MissionReclaimTable>): ReclaimProposal {
  return {
    id: row.id, computerId: row.computer_id, computerName: row.computer_name, pressure: row.pressure as ReclaimProposal["pressure"], signal: row.signal,
    items: row.items as ReclaimProposal["items"], neverTouched: row.never_touched as string[], state: row.state as ReclaimProposal["state"], revision: row.revision,
  };
}

export interface BoardServiceDeps {
  db: Kysely<MissionDatabase>;
  fleet: FleetSource;
  moveRunner?: MoveRunner | null;
  pricer?: JobComputerPricer | null;
  provisioner?: WorkComputerProvisioner | null;
  heavySlots?: number;
  now?: () => Date;
}

type GoalWorkerScope = { placements?: BoardPlacements; workers?: ActiveWorkerReads };
type ResolveGoalWorkerScope = () => Promise<GoalWorkerScope>;

export function createBoardService(deps: BoardServiceDeps) {
  const { db } = deps;
  const now = deps.now ?? (() => new Date());
  const jobs = createJobComputerService(db, now, deps.provisioner, deps.pricer);
  const slots = deps.heavySlots ?? DEFAULT_HEAVY_SLOTS;

  async function goalComputers(ownerId: string, placements?: BoardPlacements) {
    try {
      return await boardComputers(ownerId, deps.fleet, placements);
    } catch (error) {
      // Computer labels are optional. The stored plan still supplies the target count.
      console.warn("[agents] Board computer labels unavailable", error instanceof Error ? error.name : "unknown");
      return [];
    }
  }

  function withGoalWorkerScope<T>(ownerId: string, readPlacements: (() => Promise<BoardPlacements>) | undefined,
    remote: BoardWorkerReads | undefined, run: (resolve: ResolveGoalWorkerScope) => Promise<T>): Promise<T> {
    let source = remote;
    if (!source && readPlacements) {
      // The local database can answer only for this exact slot, even if a sibling shares its handle.
      const target = deps.fleet.local && createGoalWorkerTarget(db, { ownerId, ...deps.fleet.local });
      source = { read: async (query, signal) => target ? target(ownerId, query, signal) : { status: "unavailable" } };
    }
    return withinWorkerDeadline(source, workers => run(async () => {
      const placements = await readPlacements?.();
      if (placements !== undefined && placements !== "local") return { placements, workers };
      if (remote) throw new AgentsError("unavailable");
      return { placements };
    }));
  }

  async function goalRow(ownerId: string, goalId: string) {
    const row = await db.selectFrom("mission_goals").selectAll().where("owner_id", "=", ownerId).where("id", "=", goalId).where("archived_at", "is", null).executeTakeFirst();
    if (!row) throw new AgentsError("not_found");
    return row;
  }

  async function queued(ownerId: string, computerId?: string): Promise<HeavyQueueItem[]> {
    let query = db.selectFrom("mission_heavy_jobs").selectAll().where("owner_id", "=", ownerId).where("state", "=", "queued");
    if (computerId) query = query.where("computer_id", "=", computerId);
    const rows = await query.orderBy("computer_id").orderBy("queued_at", "asc").limit(200).execute();
    const positions = new Map<string, number>();
    return rows.map((row) => {
      const position = (positions.get(row.computer_id) ?? 0) + 1;
      positions.set(row.computer_id, position);
      return toQueueItem(row, position);
    });
  }

  async function listGoals(ownerId: string, input: GoalsListRequest, scope: GoalWorkerScope): Promise<GoalsListResponse> {
    const { placements, workers: workerReads } = scope;
    const permitted = placements === "local" ? undefined : placements;
    const computers = permitted ? await boardComputers(ownerId, deps.fleet, permitted) : await goalComputers(ownerId, placements);
    const local = localWorkerComputer(deps.fleet, computers, placements !== undefined);
    const programs = await listBoardPrograms(db, ownerId, local, input.programId);
    const programId = input.programId ?? programs[0]?.program_id;
    if (!programId) return { programs: [], program: null, goals: [], nextCursor: null };
    const limit = Math.min(input.limit ?? 50, 100);
    const after = input.cursor ? decodeGoalCursor(input.cursor) : null;
    let page = db.selectFrom("mission_goals").leftJoin(goalWorkerCounts(ownerId, local).as("workers"), "workers.goal_key", "mission_goals.id")
      .selectAll("mission_goals").select(goalWorkerCount.as("observed_count")).where("owner_id", "=", ownerId).where("program_id", "=", programId).where("archived_at", "is", null);
    // Keyset paging on (updated_at, id), newest first, so no goal is skipped or repeated between pages.
    if (after) page = page.where(sql<boolean>`(updated_at, id) < (${after.updatedAt}::timestamptz, ${after.id})`);
    const rows = await page.orderBy("updated_at", "desc").orderBy("id", "desc").limit(limit + 1).execute();
    const at = now();
    const visible = rows.slice(0, limit);

    const last = rows.length > limit ? rows[limit - 1]! : null;
    // Program totals cover every active goal, not just this page (bounded read of the fields the state needs).
    const all = await db.selectFrom("mission_goals").select(["id", "create_plan", "agent_count", "program_id", "ci", "findings", "needs_you_count", "stall", "layers", "planned_layers", "github_observed_at"])
      .where("owner_id", "=", ownerId).where("archived_at", "is", null)
      .where("program_id", "in", Array.from(new Set([...programs.map(p => p.program_id), programId])))
      .limit(PROGRAM_TOTALS_MAX + 1).execute();
    if (workerReads && all.length > PROGRAM_TOTALS_MAX) throw new AgentsError("unavailable");
    const counts = workerReads && permitted ? await distributedGoalCounts(all, permitted, workerReads) : null;
    const goals = visible.map(row => {
      const observed = counts ? counts.goalCounts.get(row.id) : row.observed_count;
      if (observed === undefined) throw new AgentsError("unavailable");
      return toSummary({ ...row, agent_count: observed }, at, computers);
    });
    const countsByProgram = counts?.programCounts;
    const toProgram = (entry: (typeof programs)[number]) => {
      const mine = all.filter((row) => row.program_id === entry.program_id);
      let agentCount = entry.agents ?? 0;
      if (countsByProgram) {
        const observed = countsByProgram.get(entry.program_id);
        if (mine.length !== entry.goals || (entry.goals > 0 && observed === undefined)) throw new AgentsError("unavailable");
        agentCount = observed ?? 0;
      }
      const counts = Object.fromEntries(GOAL_ROW_STATES.map((state) => [state, 0])) as Record<GoalRowState, number>;
      for (const row of mine) counts[deriveGoalState(row)] += 1;
      return {
        id: entry.program_id, name: entry.program_name, goalCount: entry.goals, agentCount, computerCount: entry.computers, counts,
        githubConnected: mine.length === 0 || mine.some((row) => row.github_observed_at !== null),
      };
    };
    return {
      programs: programs.map(toProgram), program: programs.filter((entry) => entry.program_id === programId).map(toProgram)[0] ?? null, goals,
      nextCursor: last ? encodeGoalCursor({ updatedAt: new Date(last.updated_at).toISOString(), id: last.id }) : null,
    };
  }

  async function getGoal(ownerId: string, goalId: string, resolve: ResolveGoalWorkerScope): Promise<GoalDetail> {
    const row = await goalRow(ownerId, goalId);
    const { placements, workers: workerReads } = row.create_plan ? await resolve() : {};
    const permitted = placements === "local" ? undefined : placements;
    // Without an authoritative inventory, a reported subtitle needs a label only for a local worker.
    const needsComputer = row.create_plan && !permitted && (!row.subtitle || await db.selectFrom("agent_nodes").select("id")
      .where("owner_id", "=", ownerId).where("archived_at", "is", null).where("deleted_at", "is", null)
      .where("state", "!=", "removed").where(sql<boolean>`labels->>'goal' = ${goalId}`).limit(1).executeTakeFirst());
    const computers = permitted ? await boardComputers(ownerId, deps.fleet, permitted)
      : needsComputer ? await goalComputers(ownerId, placements) : [];
    const workers = permitted && workerReads ? await distributedGoalDetail(goalId, row.create_plan, permitted, workerReads)
      : row.create_plan ? await readGoalWorkers(db, ownerId, goalId, localWorkerComputer(deps.fleet, computers, placements !== undefined)) : null;
    const goal = toSummary({ ...row, agent_count: workers?.count ?? row.agent_count }, now(), computers);
    const stall = row.stall as GoalDetail["stall"];
    return {
      goal, ...(row.create_plan ? { plan: BoardGoalPlanSchema.parse(row.create_plan) } : {}),
      context: [row.program_name, goal.subtitle].filter(Boolean).join(" · ").slice(0, 160), stall,
      // MC-1.6: a stale GitHub read never shows a layer as passing.
      layers: GoalLayerSchema.array().max(20).parse(row.layers).map((layer) => (goal.stamp.stale && layer.ci === "pass" ? { ...layer, ci: "unknown" as const } : layer)), findings: (row.findings as GoalDetail["findings"]).slice(0, 20), qa: (row.qa as GoalDetail["qa"]).slice(0, 4),
      children: workers?.children ?? (row.children as GoalDetail["children"]).slice(0, 50),
      sources: { layers: goal.stamp, findings: "review", qa: null, agentsAt: workers ? workers.observedAt : iso(row.updated_at) },
      archive: await jobs.archive(ownerId, goalId),
    };
  }

  return {
    createProgram(ownerId: string, input: BoardProgramCreateRequest) {
      return createBoardProgram(db, ownerId, input, deps.fleet.local?.runtimeSlot, now());
    },
    async createGoal(ownerId: string, input: BoardGoalCreateRequest, placements?: BoardPlacements): Promise<GoalSummary> {
      const parsed = BoardGoalCreateRequestSchema.safeParse(input);
      if (!parsed.success) throw new AgentsError("invalid_request");
      const plan = parsed.data.specPath ? parsed.data : { ...parsed.data, ...await programGoalSpec(db, ownerId, parsed.data.programId) };
      const prior = (reader: Kysely<MissionDatabase>) => reader.selectFrom("mission_goals").selectAll().where("owner_id", "=", ownerId)
        .where("id", "=", plan.clientRequestId).executeTakeFirst();
      const replay = async (reader: Kysely<MissionDatabase>, row: Selectable<MissionGoalsTable>, targets?: FleetComputer[]) => {
        if (row.archived_at || !isDeepStrictEqual(row.create_plan, { ...plan, programId: plan.programId ?? row.program_id })) throw new AgentsError("conflict");
        if (!plan.programId) {
          const wasDefault = await reader.selectFrom("agent_spaces").select("id").where("owner_id", "=", ownerId)
            .where(sql<boolean>`id::text = ${row.program_id}`).where("board_default", "=", true).executeTakeFirst();
          if (!wasDefault) throw new AgentsError("conflict");
        }
        const computers = targets ?? await goalComputers(ownerId);
        const local = localWorkerComputer(deps.fleet, computers, placements !== undefined);
        const count = await reader.selectFrom(goalWorkerCounts(ownerId, local).as("workers")).select("worker_count")
          .where("goal_key", "=", row.id).executeTakeFirst();
        return toSummary({ ...row, agent_count: count?.worker_count ?? 0 }, now(), computers);
      };
      const existing = await prior(db);
      if (existing && placements === undefined) return replay(db, existing);
      const targets = await boardComputers(ownerId, deps.fleet, placements);
      const computers = new Set(targets.map(computer => computer.computerId));
      if (plan.computerIds.some(id => !computers.has(id)) || (plan.specComputerId && !computers.has(plan.specComputerId))) throw new AgentsError("not_found");
      if (existing) return replay(db, existing, targets);
      return db.transaction().execute(async trx => {
        const program = await resolveBoardProgram(trx, ownerId, plan.programId, now());
        const result = await sql<Selectable<MissionGoalsTable>>`
          INSERT INTO mission_goals (owner_id, id, program_id, program_name, title, spec_path, computer_id, planned_layers, last_activity, create_plan)
          VALUES (${ownerId}, ${plan.clientRequestId}, ${program.id}, ${program.name}, ${plan.title}, ${plan.specPath ?? null},
            ${plan.computerIds[0]}, ${plan.plannedLayers}, 'Goal created', ${JSON.stringify({ ...plan, programId: program.id })}::jsonb)
          ON CONFLICT (owner_id, id) DO NOTHING RETURNING *
        `.execute(trx);
        if (result.rows[0]) return toSummary(result.rows[0], now(), targets);
        const winner = await prior(trx);
        if (!winner) throw new AgentsError("conflict");
        return replay(trx, winner, targets);
      });
    },

    async listGoals(ownerId: string, input: GoalsListRequest, readPlacements?: () => Promise<BoardPlacements>, workerReads?: BoardWorkerReads): Promise<GoalsListResponse> {
      return withGoalWorkerScope(ownerId, readPlacements, workerReads, async resolve => listGoals(ownerId, input, await resolve()));
    },

    async getGoal(ownerId: string, goalId: string, readPlacements?: () => Promise<BoardPlacements>, workerReads?: BoardWorkerReads): Promise<GoalDetail> {
      return withGoalWorkerScope(ownerId, readPlacements, workerReads, resolve => getGoal(ownerId, goalId, resolve));
    },

    async fleet(ownerId: string, placements?: BoardPlacements, readAccounts?: () => Promise<FleetAccount[] | null>): Promise<FleetSnapshot> {
      const [computers, inventory] = await Promise.all([boardComputers(ownerId, deps.fleet, placements), readAccounts ? readAccounts() : deps.fleet.accounts(ownerId)]);
      const accounts = await fleetAccountCounts(db, ownerId, deps.fleet.local, placements, computers, inventory ?? []);
      const queuedCounts = await db.selectFrom("mission_heavy_jobs").select(["computer_id", sql<number>`count(*)::int`.as("n")]).where("owner_id", "=", ownerId).where("state", "=", "queued").groupBy("computer_id").execute();
      return {
        computers: computers.slice(0, 64).map((computer) => ({ ...computer, queuedCount: queuedCounts.find((entry) => entry.computer_id === computer.computerId)?.n ?? 0 })),
        accountsSource: inventory === null ? "unavailable" : "ok", accounts: accounts.slice(0, 32), creditMinor: null, creditLimitMinor: null, agents: [], limits: [],
        warning: accounts.some((account) => account.level !== "ok") || computers.some((computer) => computer.state === "saturated"), observedAt: now().toISOString(),
      };
    },

    async listMoves(ownerId: string): Promise<Move[]> {
      return (await db.selectFrom("mission_moves").selectAll().where("owner_id", "=", ownerId).orderBy("created_at", "desc").limit(50).execute()).map(toMove);
    },

    async moveOptions(ownerId: string, nodeId: string): Promise<MoveOptionsResponse> {
      const node = await db.selectFrom("agent_nodes").select(["id", "name", "harness"]).where("owner_id", "=", ownerId).where("id", "=", nodeId).where("deleted_at", "is", null).executeTakeFirst();
      if (!node) throw new AgentsError("not_found");
      const accounts = (await deps.fleet.accounts(ownerId)) ?? [];
      const current = accounts.find((account) => account.harness === node.harness);
      const options = accounts.filter((account) => account !== current).map((account) => {
        const left = account.fiveHourPct === null ? null : 100 - account.fiveHourPct;
        return {
          target: { harness: account.harness, accountId: account.accountId }, label: account.label, computerName: "This computer", usageLeftPct: left,
          recommended: false, detail: left === null ? "usage unknown" : `${100 - left}% used`, disabledReason: account.level === "out" ? "Out of usage" : null,
        };
      }).sort((a, b) => (b.usageLeftPct ?? -1) - (a.usageLeftPct ?? -1));
      const best = options.find((option) => !option.disabledReason);
      if (best) best.recommended = true;
      return {
        agentLabel: node.name, current: { harness: node.harness ?? "agent", label: current?.label ?? (node.harness ?? "agent"), level: current?.level ?? "ok", detail: current ? `${current.fiveHourPct ?? "—"}% used` : "usage unknown" },
        options: options.slice(0, 16), carries: [
          { kind: "worktree", text: "Worktree · branch + uncommitted" }, { kind: "brief", text: "Brief, status file, labels" },
          { kind: "handoff", text: "Handoff summary (auto-generated)" }, { kind: "children", text: "Children · tree position" }, { kind: "rules", text: "Rules keep · open approvals re-asked" },
        ],
      };
    },

    async startMoves(ownerId: string, input: MoveRequest & { clientRequestId: string }): Promise<Move[]> {
      const runner = deps.moveRunner;
      if (!runner) throw new AgentsError("unavailable");
      const nodes = await db.selectFrom("agent_nodes").select(["id", "name", "harness", "state"]).where("owner_id", "=", ownerId).where("id", "in", input.nodeIds).where("deleted_at", "is", null).execute();
      if (nodes.length !== new Set(input.nodeIds).size) throw new AgentsError("not_found");
      const fresh = new Set<string>();
      const created = await db.transaction().execute(async (trx) => {
        const out: Move[] = [];
        for (const node of nodes) {
          // Idempotent on (clientRequestId, node); the partial unique index refuses a second live move for the node.
          const inserted = await trx.insertInto("mission_moves").values({
            id: `move-${randomUUID()}`, owner_id: ownerId, client_request_id: input.clientRequestId, node_id: node.id, new_node_id: null,
            from_target: JSON.stringify({ harness: node.harness ?? "agent", accountId: "current" }), to_target: JSON.stringify(input.to), initiator: "owner",
            agent_label: node.name, from_label: node.harness ?? "agent", to_label: input.to.harness, to_computer_name: "This computer", summary_bytes: null,
            approvals_reset: 0, state: "requested", error: null, revision: 0, created_at: now(), finished_at: null,
          }).onConflict((oc) => oc.doNothing()).returningAll().executeTakeFirst();
          const row = inserted ?? await trx.selectFrom("mission_moves").selectAll().where("owner_id", "=", ownerId).where("client_request_id", "=", input.clientRequestId).where("node_id", "=", node.id).executeTakeFirst();
          if (!row) throw new AgentsError("conflict");
          if (inserted) fresh.add(row.id);
          out.push(toMove(row));
        }
        return out;
      });
      for (const move of created) {
        // A replay of the same request returns the stored move and starts nothing twice.
        if (!fresh.has(move.id)) continue;
        // Network work stays outside the transaction; a runner failure marks the move failed with nothing moved.
        await runner.start(ownerId, move).catch(async (error: unknown) => {
          console.warn("[mission] move start failed", error instanceof Error ? error.name : "unknown_error");
          await db.updateTable("mission_moves").set({ state: "failed", error: "The new harness didn't start. Nothing moved.", finished_at: now(), revision: sql`revision + 1` })
            .where("owner_id", "=", ownerId).where("id", "=", move.id).where("state", "=", "requested").execute();
        });
      }
      return created;
    },

    async getMove(ownerId: string, moveId: string): Promise<Move> {
      const row = await db.selectFrom("mission_moves").selectAll().where("owner_id", "=", ownerId).where("id", "=", moveId).executeTakeFirst();
      if (!row) throw new AgentsError("not_found");
      return toMove(row);
    },

    async cancelMove(ownerId: string, moveId: string, baseRevision: number): Promise<Move> {
      // MC-4.7: cancel only before stopping_old, and only at the revision the caller saw.
      const row = await db.updateTable("mission_moves").set({ state: "cancelled", finished_at: now(), revision: sql`revision + 1` })
        .where("owner_id", "=", ownerId).where("id", "=", moveId).where("revision", "=", baseRevision).where("state", "in", MOVE_CANCELLABLE)
        .returningAll().executeTakeFirst();
      if (!row) {
        const exists = await db.selectFrom("mission_moves").select("state").where("owner_id", "=", ownerId).where("id", "=", moveId).executeTakeFirst();
        throw new AgentsError(exists ? "conflict" : "not_found");
      }
      await deps.moveRunner?.cancel(ownerId, moveId).catch((error: unknown) => console.warn("[mission] move cancel signal failed", error instanceof Error ? error.name : "unknown_error"));
      return toMove(row);
    },

    queued,

    async enqueueHeavy(ownerId: string, job: { computerId: string; kind: HeavyQueueItem["kind"]; label: string; detail: string; estimate: string | null; runOn: { computerId: string; name: string } | null }): Promise<HeavyQueueItem> {
      const row = await db.insertInto("mission_heavy_jobs").values({
        id: `hq-${randomUUID()}`, owner_id: ownerId, computer_id: job.computerId, kind: job.kind, label: job.label.slice(0, 120), detail: job.detail.slice(0, 160),
        run_on_computer_id: job.kind === "spawn" ? job.runOn?.computerId ?? null : null, run_on_computer_name: job.kind === "spawn" ? job.runOn?.name ?? null : null,
        estimate: job.estimate, state: "queued", queued_at: now(), started_at: null,
      }).returningAll().executeTakeFirstOrThrow();
      return toQueueItem(row, (await queued(ownerId, job.computerId)).findIndex((item) => item.id === row.id) + 1);
    },

    async startAnyway(ownerId: string, id: string): Promise<HeavyQueueItem> {
      return db.transaction().execute(async (trx) => {
        const job = await trx.selectFrom("mission_heavy_jobs").selectAll().where("owner_id", "=", ownerId).where("id", "=", id).forUpdate().executeTakeFirst();
        if (!job) throw new AgentsError("not_found");
        if (job.state !== "queued") throw new AgentsError("conflict");
        // Serialize admissions per computer so two "Start anyway" taps cannot both take the last slot.
        await sql`SELECT pg_advisory_xact_lock(hashtext(${`mission_heavy:${ownerId}:${job.computer_id}`}))`.execute(trx);
        const running = await trx.selectFrom("mission_heavy_jobs").select(sql<number>`count(*)::int`.as("n")).where("owner_id", "=", ownerId).where("computer_id", "=", job.computer_id)
          .where("state", "in", ["admitted", "started_anyway"]).where("started_at", ">", new Date(now().getTime() - HEAVY_SLOT_HOLD_MS)).executeTakeFirstOrThrow();
        if (running.n >= slots) throw new AgentsError("rate_limited");
        const row = await trx.updateTable("mission_heavy_jobs").set({ state: "started_anyway", started_at: now() }).where("owner_id", "=", ownerId).where("id", "=", id).where("state", "=", "queued")
          .returningAll().executeTakeFirstOrThrow();
        return toQueueItem(row, 1);
      });
    },

    async runElsewhere(ownerId: string, id: string): Promise<HeavyQueueItem> {
      const row = await db.updateTable("mission_heavy_jobs").set({ state: "moved" }).where("owner_id", "=", ownerId).where("id", "=", id).where("state", "=", "queued")
        .where("kind", "=", "spawn").where("run_on_computer_id", "is not", null).returningAll().executeTakeFirst();
      if (!row) throw new AgentsError("conflict");
      return toQueueItem(row, 1);
    },

    async capacity(ownerId: string): Promise<CapacityOverview> {
      await jobs.expire(ownerId);
      const [reclaim, jobRows] = await Promise.all([
        db.selectFrom("mission_reclaim").selectAll().where("owner_id", "=", ownerId).where("state", "in", ["proposed", "approved"]).orderBy("created_at", "desc").limit(64).execute(),
        db.selectFrom("mission_job_computers").selectAll().where("owner_id", "=", ownerId).orderBy("created_at", "desc").limit(32).execute(),
      ]);
      return {
        reclaim: reclaim.map(toReclaim), jobComputers: jobRows.map((job) => ({ id: job.id, goalId: job.goal_id, label: job.label, state: job.state as JobComputer["state"], archiveExpiresAt: iso(job.archive_expires_at) })),
        pausedComputerIds: [...new Set(reclaim.filter((row) => row.pressure === "critical").map((row) => row.computer_id))], plan: null,
      };
    },

    async reclaim(ownerId: string, input: { proposalId: string; itemIds: string[]; baseRevision: number }): Promise<ReclaimProposal> {
      return db.transaction().execute(async (trx) => {
        const proposal = await trx.selectFrom("mission_reclaim").selectAll().where("owner_id", "=", ownerId).where("id", "=", input.proposalId).forUpdate().executeTakeFirst();
        if (!proposal) throw new AgentsError("not_found");
        const known = new Set((proposal.items as Array<{ id: string }>).map((item) => item.id));
        // Only items the sampler proved idle can be approved; anything else is refused, never guessed.
        if (input.itemIds.some((id) => !known.has(id))) throw new AgentsError("invalid_request");
        const row = await trx.updateTable("mission_reclaim").set({ state: "approved", approved_item_ids: JSON.stringify(input.itemIds), revision: sql`revision + 1` })
          .where("owner_id", "=", ownerId).where("id", "=", input.proposalId).where("revision", "=", input.baseRevision).where("state", "=", "proposed").returningAll().executeTakeFirst();
        if (!row) throw new AgentsError("conflict");
        return toReclaim(row);
      });
    },

    async dismissReclaim(ownerId: string, proposalId: string, baseRevision: number): Promise<ReclaimProposal> {
      const row = await db.updateTable("mission_reclaim").set({ state: "dismissed", revision: sql`revision + 1` })
        .where("owner_id", "=", ownerId).where("id", "=", proposalId).where("revision", "=", baseRevision).where("state", "=", "proposed").returningAll().executeTakeFirst();
      if (!row) throw new AgentsError("conflict");
      return toReclaim(row);
    },

    async quoteJobComputer(ownerId: string, input: { goalId: string; jobLabel: string }): Promise<JobComputerQuote> {
      await goalRow(ownerId, input.goalId);
      return jobs.quote(ownerId, input);
    },

    createJobComputer: jobs.create,

    async resumeArchive(ownerId: string, input: { jobComputerId: string; computerId: string; clientRequestId: string }): Promise<{ queued: true }> {
      const computers = await deps.fleet.computers(ownerId);
      // Bounded to the owner's own computers that are online.
      if (!computers.some((computer) => computer.computerId === input.computerId && computer.state !== "offline")) throw new AgentsError("not_found");
      const row = await db.updateTable("mission_job_computers").set({ resume: JSON.stringify({ computerId: input.computerId, clientRequestId: input.clientRequestId, requestedAt: now().toISOString() }) })
        .where("owner_id", "=", ownerId).where("id", "=", input.jobComputerId).where("state", "=", "destroyed").where(sql<boolean>`approved_terms ->> 'provider' IS DISTINCT FROM 'development'`).returning("id").executeTakeFirst();
      if (!row) throw new AgentsError("not_found");
      return { queued: true };
    },

    async keepArchive(ownerId: string, jobComputerId: string): Promise<JobComputer> {
      const row = await db.updateTable("mission_job_computers").set({ archive_expires_at: null }).where("owner_id", "=", ownerId).where("id", "=", jobComputerId)
        .where(eb => eb.or([eb("archive_expires_at", "is", null), eb("archive_expires_at", ">", now())])).returningAll().executeTakeFirst();
      if (!row) throw new AgentsError("not_found");
      return { id: row.id, goalId: row.goal_id, label: row.label, state: row.state as JobComputer["state"], archiveExpiresAt: null };
    },

    terminalMoveStates: MOVE_TERMINAL,
  };
}

export type BoardService = ReturnType<typeof createBoardService>;
