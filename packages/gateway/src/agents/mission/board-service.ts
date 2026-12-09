import { randomUUID } from "node:crypto";
import { sql, type Kysely, type Selectable } from "kysely";
import {
  GOAL_ROW_STATES, GoalLayerSchema, type CapacityOverview, type FleetAccount, type FleetComputer, type FleetSnapshot, type GoalDetail, type GoalRowState,
  type GoalSummary, type GoalsListRequest, type GoalsListResponse, type HeavyQueueItem, type JobComputer, type JobComputerQuote, type Move,
  type MoveOptionsResponse, type MoveRequest, type ReclaimProposal,
} from "@matrix-os/contracts/agents-mission";
import { AgentsError } from "../errors.js";
import { poolHarnessId } from "./pool-harness.js";
import type { MissionDatabase, MissionGoalsTable, MissionHeavyJobsTable, MissionMovesTable, MissionReclaimTable } from "./database.js";

/** GitHub columns older than this are dimmed and never shown as passing (MC-1.6). */
export const GITHUB_STALE_MS = 10 * 60_000;
/** Heavy jobs one computer runs at once while saturated, including "Start anyway" (MC-6.2). */
export const DEFAULT_HEAVY_SLOTS = 2;
/** A started heavy job holds its slot this long without a finish signal (the held-hook timeout). */
export const HEAVY_SLOT_HOLD_MS = 10 * 60_000;
const MOVE_TERMINAL = ["done", "failed", "cancelled"] as const;
const MOVE_CANCELLABLE = ["requested", "summarizing", "approvals_cancelled", "starting", "verifying"];
const QUOTE_TTL_MS = 15 * 60_000;

/** Where computer health and account usage come from (WS-3 computers, WS-15 `system.capacity` and `usage.summary`). */
export interface FleetSource {
  computers(ownerId: string): Promise<FleetComputer[]>;
  accounts(ownerId: string): Promise<FleetAccount[]>;
}

/** Runs a move's steps (MC-4.5) through WS-1 tabs and WS-15 accounts. Absent: Move answers `unavailable`, nothing starts. */
export interface MoveRunner {
  start(ownerId: string, move: Move & { setPoolPolicyHandOff: boolean }): Promise<void>;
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

function toSummary(row: Selectable<MissionGoalsTable>, now: Date): GoalSummary {
  const layers = (row.layers as Array<{ state: string }>) ?? [];
  const observed = row.github_observed_at ? new Date(row.github_observed_at) : null;
  const stale = observed === null || now.getTime() - observed.getTime() > GITHUB_STALE_MS;
  return {
    id: row.id, title: row.title, subtitle: row.subtitle, state: deriveGoalState(row), specPath: row.spec_path,
    specState: (row.spec_path ? row.spec_state : "missing") as GoalSummary["specState"], specChangedAt: iso(row.spec_changed_at),
    layersDone: layers.filter((layer) => layer.state === "merged").length, layersPlanned: row.planned_layers,
    prLine: row.pr_line && stale ? row.pr_line.replace("CI ✓", "CI —") : row.pr_line, ci: stale && row.ci === "pass" ? "unknown" : row.ci as GoalSummary["ci"],
    findingsLine: summarizeFindings(row.findings as Array<{ severity: string }>), qa: qaSummary(row.qa as Array<{ result: string }>), lastActivity: row.last_activity,
    needsYouCount: row.needs_you_count, agentCount: row.agent_count,
    stamp: { source: "github", observedAt: (observed ?? new Date(row.updated_at)).toISOString(), stale }, revision: row.revision,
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

async function fleetAccountCounts(
  db: Kysely<MissionDatabase>, ownerId: string, localComputerId: string | null | undefined,
  computers: FleetComputer[], accounts: FleetAccount[],
): Promise<FleetAccount[]> {
  const unknown = accounts.filter((account) => account.agentCount === null);
  const local = computers[0];
  if (unknown.length === 0 || localComputerId === undefined || computers.length !== 1 || !local
      || local.computerId !== (localComputerId ?? "local") || local.state === "offline") return accounts;

  const counts = await db.selectFrom("agent_nodes")
    .select(["pool_member_id", "harness", sql<number>`count(*)::int`.as("count")])
    .where("owner_id", "=", ownerId).where("deleted_at", "is", null).where("state", "in", ["starting", "live"])
    .where("computer_id", localComputerId === null ? "is" : "=", localComputerId)
    .where((eb) => eb.or([eb("pool_member_id", "is", null), eb("pool_member_id", "in", unknown.map((a) => a.accountId))]))
    .groupBy(["pool_member_id", "harness"]).execute();
  return accounts.map((account) => {
    if (account.agentCount !== null) return account;
    const uncertain = counts.some((row) => row.pool_member_id === null && (row.harness === null || poolHarnessId(row.harness) === poolHarnessId(account.harness)));
    if (uncertain) return account;
    return { ...account, agentCount: counts.reduce((total, row) => total + (row.pool_member_id === account.accountId ? row.count : 0), 0) };
  });
}

export interface BoardServiceDeps {
  db: Kysely<MissionDatabase>;
  fleet: FleetSource;
  localComputerId?: string | null;
  moveRunner?: MoveRunner | null;
  pricer?: JobComputerPricer | null;
  heavySlots?: number;
  now?: () => Date;
}

export function createBoardService(deps: BoardServiceDeps) {
  const { db } = deps;
  const now = deps.now ?? (() => new Date());
  const slots = deps.heavySlots ?? DEFAULT_HEAVY_SLOTS;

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

  return {
    async listGoals(ownerId: string, input: GoalsListRequest): Promise<GoalsListResponse> {
      const programs = await db.selectFrom("mission_goals").select(["program_id", "program_name", sql<number>`count(*)::int`.as("goals"), sql<number>`sum(agent_count)::int`.as("agents"), sql<number>`count(DISTINCT computer_id)::int`.as("computers")])
        .where("owner_id", "=", ownerId).where("archived_at", "is", null).groupBy(["program_id", "program_name"]).orderBy("program_name").limit(50).execute();
      const programId = input.programId ?? programs[0]?.program_id;
      if (!programId) return { programs: [], program: null, goals: [], nextCursor: null };
      const limit = Math.min(input.limit ?? 50, 100);
      const after = input.cursor ? decodeGoalCursor(input.cursor) : null;
      let page = db.selectFrom("mission_goals").selectAll().where("owner_id", "=", ownerId).where("program_id", "=", programId).where("archived_at", "is", null);
      // Keyset paging on (updated_at, id), newest first, so no goal is skipped or repeated between pages.
      if (after) page = page.where(sql<boolean>`(updated_at, id) < (${after.updatedAt}::timestamptz, ${after.id})`);
      const rows = await page.orderBy("updated_at", "desc").orderBy("id", "desc").limit(limit + 1).execute();
      const at = now();
      const goals = rows.slice(0, limit).map((row) => toSummary(row, at));
      const last = rows.length > limit ? rows[limit - 1]! : null;
      // Program totals cover every active goal, not just this page (bounded read of the fields the state needs).
      const all = await db.selectFrom("mission_goals").select(["program_id", "ci", "findings", "needs_you_count", "stall", "layers", "planned_layers", "github_observed_at"])
        .where("owner_id", "=", ownerId).where("archived_at", "is", null).limit(PROGRAM_TOTALS_MAX).execute();
      const toProgram = (entry: (typeof programs)[number]) => {
        const mine = all.filter((row) => row.program_id === entry.program_id);
        const counts = Object.fromEntries(GOAL_ROW_STATES.map((state) => [state, 0])) as Record<GoalRowState, number>;
        for (const row of mine) counts[deriveGoalState(row)] += 1;
        return {
          id: entry.program_id, name: entry.program_name, goalCount: entry.goals, agentCount: entry.agents ?? 0, computerCount: entry.computers, counts,
          githubConnected: mine.length === 0 || mine.some((row) => row.github_observed_at !== null),
        };
      };
      return {
        programs: programs.map(toProgram), program: programs.filter((entry) => entry.program_id === programId).map(toProgram)[0] ?? null, goals,
        nextCursor: last ? encodeGoalCursor({ updatedAt: new Date(last.updated_at).toISOString(), id: last.id }) : null,
      };
    },

    async getGoal(ownerId: string, goalId: string): Promise<GoalDetail> {
      const row = await goalRow(ownerId, goalId);
      const goal = toSummary(row, now());
      const stall = row.stall as GoalDetail["stall"];
      return {
        goal, context: `${row.program_name} · ${row.subtitle}`.slice(0, 160), stall,
        // MC-1.6: a stale GitHub read never shows a layer as passing.
        layers: GoalLayerSchema.array().max(20).parse(row.layers).map((layer) => (goal.stamp.stale && layer.ci === "pass" ? { ...layer, ci: "unknown" as const } : layer)), findings: (row.findings as GoalDetail["findings"]).slice(0, 20), qa: (row.qa as GoalDetail["qa"]).slice(0, 4),
        children: (row.children as GoalDetail["children"]).slice(0, 50),
        sources: { layers: goal.stamp, findings: "review", qa: null, agentsAt: iso(row.updated_at) },
        // The verified archive manifest comes from the WS-15 job-computer lifecycle; until it exists none is claimed.
        archive: null,
      };
    },

    async fleet(ownerId: string): Promise<FleetSnapshot> {
      const [computers, accounts] = await Promise.all([deps.fleet.computers(ownerId), deps.fleet.accounts(ownerId)]);
      const queuedCounts = await db.selectFrom("mission_heavy_jobs").select(["computer_id", sql<number>`count(*)::int`.as("n")]).where("owner_id", "=", ownerId).where("state", "=", "queued").groupBy("computer_id").execute();
      const accountRows = await fleetAccountCounts(db, ownerId, deps.localComputerId, computers, accounts.slice(0, 32));
      return {
        computers: computers.slice(0, 64).map((computer) => ({ ...computer, queuedCount: queuedCounts.find((entry) => entry.computer_id === computer.computerId)?.n ?? 0 })),
        accounts: accountRows, creditMinor: null, creditLimitMinor: null, agents: [], limits: [],
        warning: accounts.some((account) => account.level !== "ok") || computers.some((computer) => computer.state === "saturated"), observedAt: now().toISOString(),
      };
    },

    async listMoves(ownerId: string): Promise<Move[]> {
      return (await db.selectFrom("mission_moves").selectAll().where("owner_id", "=", ownerId).orderBy("created_at", "desc").limit(50).execute()).map(toMove);
    },

    async moveOptions(ownerId: string, nodeId: string): Promise<MoveOptionsResponse> {
      const node = await db.selectFrom("agent_nodes").select(["id", "name", "harness", "pool_member_id"]).where("owner_id", "=", ownerId).where("id", "=", nodeId).where("deleted_at", "is", null).executeTakeFirst();
      if (!node) throw new AgentsError("not_found");
      const accounts = await deps.fleet.accounts(ownerId);
      const current = accounts.find((account) => account.accountId === node.pool_member_id);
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
      const fresh = new Map<string, boolean>();
      const created = await db.transaction().execute(async (trx) => {
        const nodes = await trx.selectFrom("agent_nodes").select(["id", "name", "harness", "pool_member_id"])
          .where("owner_id", "=", ownerId).where("id", "in", input.nodeIds).where("deleted_at", "is", null)
          .orderBy("id").forUpdate().execute();
        if (nodes.length !== new Set(input.nodeIds).size) throw new AgentsError("not_found");
        const out: Move[] = [];
        for (const node of nodes) {
          // Idempotent on (clientRequestId, node); the partial unique index refuses a second live move for the node.
          const inserted = await trx.insertInto("mission_moves").values({
            id: `move-${randomUUID()}`, owner_id: ownerId, client_request_id: input.clientRequestId, node_id: node.id, new_node_id: null,
            from_target: JSON.stringify({ harness: node.harness ?? "agent", accountId: node.pool_member_id }), to_target: JSON.stringify(input.to),
            set_pool_policy_hand_off: input.setPoolPolicyHandOff ?? false, initiator: "owner",
            agent_label: node.name, from_label: node.harness ?? "agent", to_label: input.to.harness, to_computer_name: "This computer", summary_bytes: null,
            approvals_reset: 0, state: "requested", error: null, revision: 0, created_at: now(), finished_at: null,
          }).onConflict((oc) => oc.doNothing()).returningAll().executeTakeFirst();
          const row = inserted ?? await trx.selectFrom("mission_moves").selectAll().where("owner_id", "=", ownerId).where("client_request_id", "=", input.clientRequestId).where("node_id", "=", node.id).executeTakeFirst();
          if (!row) throw new AgentsError("conflict");
          if (inserted) fresh.set(row.id, row.set_pool_policy_hand_off);
          out.push(toMove(row));
        }
        return out;
      });
      for (const move of created) {
        // A replay of the same request returns the stored move and starts nothing twice.
        const setPoolPolicyHandOff = fresh.get(move.id);
        if (setPoolPolicyHandOff === undefined) continue;
        // Network work stays outside the transaction; a runner failure marks the move failed with nothing moved.
        await runner.start(ownerId, { ...move, setPoolPolicyHandOff }).catch(async (error: unknown) => {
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
      const [reclaim, jobs] = await Promise.all([
        db.selectFrom("mission_reclaim").selectAll().where("owner_id", "=", ownerId).where("state", "in", ["proposed", "approved"]).orderBy("created_at", "desc").limit(64).execute(),
        db.selectFrom("mission_job_computers").selectAll().where("owner_id", "=", ownerId).orderBy("created_at", "desc").limit(32).execute(),
      ]);
      return {
        reclaim: reclaim.map(toReclaim), jobComputers: jobs.map((job) => ({ id: job.id, goalId: job.goal_id, label: job.label, state: job.state as JobComputer["state"], archiveExpiresAt: iso(job.archive_expires_at) })),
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
      if (!deps.pricer) throw new AgentsError("unavailable");
      await goalRow(ownerId, input.goalId);
      const priced = await deps.pricer.quote(ownerId, input);
      const quote: JobComputerQuote = { ...priced, quoteId: `quote-${randomUUID()}`, expiresAt: new Date(now().getTime() + QUOTE_TTL_MS).toISOString() };
      await db.insertInto("mission_job_quotes").values({ id: quote.quoteId, owner_id: ownerId, goal_id: input.goalId, quote: JSON.stringify(quote), expires_at: quote.expiresAt, created_at: now() }).execute();
      return quote;
    },

    async createJobComputer(ownerId: string, input: { quoteId: string; clientRequestId: string }): Promise<JobComputer> {
      const quote = await db.selectFrom("mission_job_quotes").selectAll().where("owner_id", "=", ownerId).where("id", "=", input.quoteId).where("expires_at", ">", now()).executeTakeFirst();
      if (!quote) throw new AgentsError("not_found");
      const priced = quote.quote as JobComputerQuote;
      if (priced.estimateMinor > priced.budgetCapMinor || priced.budgetCapMinor > priced.budgetLeftMinor) throw new AgentsError("conflict");
      // Records the owner's approval only; WS-15 provisions from `requested` rows under its own budget checks.
      const inserted = await db.insertInto("mission_job_computers").values({
        id: `job-${randomUUID()}`, owner_id: ownerId, goal_id: quote.goal_id, quote_id: quote.id, client_request_id: input.clientRequestId,
        label: `job · ${priced.jobLabel}`.slice(0, 64), state: "requested", archive_expires_at: null, resume: "null", created_at: now(),
      }).onConflict((oc) => oc.columns(["owner_id", "client_request_id"]).doNothing()).returningAll().executeTakeFirst();
      const row = inserted ?? await db.selectFrom("mission_job_computers").selectAll().where("owner_id", "=", ownerId).where("client_request_id", "=", input.clientRequestId).executeTakeFirstOrThrow();
      return { id: row.id, goalId: row.goal_id, label: row.label, state: row.state as JobComputer["state"], archiveExpiresAt: iso(row.archive_expires_at) };
    },

    async resumeArchive(ownerId: string, input: { jobComputerId: string; computerId: string; clientRequestId: string }): Promise<{ queued: true }> {
      const computers = await deps.fleet.computers(ownerId);
      // Bounded to the owner's own computers that are online.
      if (!computers.some((computer) => computer.computerId === input.computerId && computer.state !== "offline")) throw new AgentsError("not_found");
      const row = await db.updateTable("mission_job_computers").set({ resume: JSON.stringify({ computerId: input.computerId, clientRequestId: input.clientRequestId, requestedAt: now().toISOString() }) })
        .where("owner_id", "=", ownerId).where("id", "=", input.jobComputerId).where("state", "=", "destroyed").returning("id").executeTakeFirst();
      if (!row) throw new AgentsError("not_found");
      return { queued: true };
    },

    async keepArchive(ownerId: string, jobComputerId: string): Promise<JobComputer> {
      const row = await db.updateTable("mission_job_computers").set({ archive_expires_at: null }).where("owner_id", "=", ownerId).where("id", "=", jobComputerId).returningAll().executeTakeFirst();
      if (!row) throw new AgentsError("not_found");
      return { id: row.id, goalId: row.goal_id, label: row.label, state: row.state as JobComputer["state"], archiveExpiresAt: null };
    },

    terminalMoveStates: MOVE_TERMINAL,
  };
}

export type BoardService = ReturnType<typeof createBoardService>;
