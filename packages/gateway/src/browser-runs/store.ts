import { randomUUID } from "node:crypto";
import { sql, type Kysely, type RawBuilder } from "kysely";
import {
  BrowserAgentAccessSchema, BrowserRunSchema, BrowserRunStepSchema, MAX_BROWSER_RUN_STEPS, NO_CHAT_GRANT_RISK_CLASSES, PREAPPROVABLE_RISK_CLASSES,
  type BrowserActor, type BrowserAgentAccess, type BrowserAgentAccessListResponse, type BrowserApproval, type BrowserDecision,
  type BrowserPreapprovalGroup, type BrowserRiskClass, type BrowserRun, type BrowserRunsListRequest,
  type BrowserRunStep, type BrowserRunsListResponse,
} from "@matrix-os/contracts/browser-runs";

/** Typed failures; the operation layer maps them to App OS codes (no strings reach clients). */
export class BrowserRunsError extends Error {
  constructor(readonly code: "not_found" | "conflict" | "stale_approval" | "invalid_action" | "no_access" | "rate_limited") {
    super(code);
    this.name = "BrowserRunsError";
  }
}

/** Limits from spec 2787 browser-use §Data model. */
export const BROWSER_RUNS_LIMITS = {
  runsPerOwner: 10_000, queuePerComputer: 32, prunedAfterDays: 30, approvalHoldMs: 5 * 60_000, routineHoldMs: 30 * 60_000,
  preapprovalsPerRoutine: 16, preapprovalsPerOwner: 256, stepsPage: 100,
} as const;

/** Classes that are always a hand-off: the agent may never perform them, whatever the mode or grant. */
export const HANDOFF_RISK_CLASSES: readonly BrowserRiskClass[] = ["sign_in", "credentials", "upload", "permission"];

export const ACTIVE_RUN_STATES = ["first_use", "queued", "browsing", "waiting_approval", "handoff", "owner_control"] as const;
const ACTIVE = ACTIVE_RUN_STATES;

/** The owner's saved approval mode, for rows created before or after it was chosen. */
export const POLICY_MODE = sql`COALESCE((SELECT mode FROM browser_agent_policy WHERE id = 1), 'risky')`;

export type Row = Record<string, unknown>;
const iso = (value: unknown): string => (value instanceof Date ? value : new Date(String(value))).toISOString();
const isoOrNull = (value: unknown): string | null => (value === null || value === undefined ? null : iso(value));
const json = <T>(value: unknown): T => (typeof value === "string" ? JSON.parse(value) as T : value as T);

export function toRun(row: Row): BrowserRun {
  return BrowserRunSchema.parse({
    runId: row.run_id, computerId: row.computer_id, computerName: row.computer_name, actor: json<BrowserActor>(row.actor), actorLabel: row.actor_label,
    windowId: row.window_id ?? null, state: row.state, phase: row.phase, title: row.title, url: row.url ?? null, lastStep: row.last_step ?? null,
    stepCount: Number(row.step_count), queue: row.queue ? json(row.queue) : null, approval: row.approval ? json(row.approval) : null,
    reason: row.reason ?? null, result: row.result ? json(row.result) : null, revision: Number(row.revision),
    startedAt: iso(row.started_at), endedAt: isoOrNull(row.ended_at), controlSince: isoOrNull(row.control_since),
  });
}

export function toStep(row: Row): BrowserRunStep {
  return BrowserRunStepSchema.parse({
    runId: row.run_id, seq: Number(row.seq), verb: row.verb, targetLabel: row.target_label, state: row.state, riskClass: row.risk_class ?? null,
    decisionRef: row.decision_ref ?? null, thumbRef: row.thumb_ref ?? null, durationMs: row.duration_ms === null ? null : Number(row.duration_ms), at: iso(row.at),
  });
}

function toAccess(row: Row, inUse: number, queued: number): BrowserAgentAccess {
  return BrowserAgentAccessSchema.parse({
    computerId: row.computer_id, state: row.state, mode: row.mode, windowsInUse: inUse, windowCap: Number(row.window_cap),
    signedInSites: json<string[]>(row.signed_in_sites), revision: Number(row.revision),
    ...(row.computer_name ? { computerName: row.computer_name } : {}), ...(row.computer_kind ? { computerKind: row.computer_kind } : {}),
    queued: Math.min(queued, 32),
  });
}

export interface StartRunInput {
  computerId: string;
  computerName: string;
  actor: BrowserActor;
  actorLabel: string;
  title: string;
  /** Interactive actors (chat agents, the rabbit) queue ahead of unattended ones. */
  interactive: boolean;
}

export interface RiskyStepInput {
  /**
   * From the broker's rule table, never the model. `null` means the rules found nothing risky: it runs,
   * unless the owner chose "Before every action", where it asks as `unknown`.
   */
  riskClass: BrowserRiskClass | null;
  /** `sha256("matrix-browser-action:v1\0" + JSON(action))`: ties an answer to exactly one action. */
  actionDigest: string;
  title: string;
  why: string | null;
  origin: string;
  page?: string;
  fields?: BrowserApproval["fields"];
  amountMinor?: number;
  currency?: string;
  lastStep: string;
}

/**
 * Owner Postgres store for agent browser runs (spec 2787 browser-use). The gateway is the single writer;
 * every owner write is one revision-checked UPDATE, so a stale screen can never overwrite a newer state.
 * The pool belongs to the gateway; this store never closes it.
 */
export class BrowserRunsStore {
  constructor(private readonly db: Kysely<any>, private readonly now: () => Date = () => new Date()) {}

  async bootstrap(): Promise<void> {
    await sql`
      CREATE TABLE IF NOT EXISTS browser_runs (
        run_id TEXT PRIMARY KEY, computer_id TEXT NOT NULL, computer_name TEXT NOT NULL, actor JSONB NOT NULL, actor_label TEXT NOT NULL,
        chat_id TEXT, window_id TEXT, state TEXT NOT NULL, phase TEXT NOT NULL, title TEXT NOT NULL, url TEXT, last_step TEXT,
        step_count INTEGER NOT NULL DEFAULT 0 CHECK (step_count BETWEEN 0 AND 500), queue JSONB, approval JSONB, reason TEXT, result JSONB,
        interactive BOOLEAN NOT NULL DEFAULT true, revision INTEGER NOT NULL DEFAULT 0,
        started_at TIMESTAMPTZ NOT NULL, ended_at TIMESTAMPTZ, control_since TIMESTAMPTZ,
        approval_digest TEXT,
        decision_approval_id TEXT, decision TEXT CHECK (decision IN ('allow', 'denied')), decision_digest TEXT, decision_risk_class TEXT,
        decision_origin TEXT, decision_consumed BOOLEAN NOT NULL DEFAULT false
      )`.execute(this.db);
    await sql`CREATE INDEX IF NOT EXISTS idx_browser_runs_computer_state ON browser_runs (computer_id, state)`.execute(this.db);
    await sql`CREATE INDEX IF NOT EXISTS idx_browser_runs_chat ON browser_runs (chat_id, started_at)`.execute(this.db);
    await sql`
      CREATE TABLE IF NOT EXISTS browser_run_steps (
        run_id TEXT NOT NULL REFERENCES browser_runs (run_id) ON DELETE CASCADE, seq INTEGER NOT NULL CHECK (seq BETWEEN 1 AND 500),
        verb TEXT NOT NULL, target_label TEXT NOT NULL, state TEXT NOT NULL, risk_class TEXT, decision_ref TEXT, thumb_ref TEXT, duration_ms INTEGER,
        at TIMESTAMPTZ NOT NULL, PRIMARY KEY (run_id, seq)
      )`.execute(this.db);
    await sql`
      CREATE TABLE IF NOT EXISTS browser_agent_access (
        computer_id TEXT PRIMARY KEY, computer_name TEXT, computer_kind TEXT, state TEXT NOT NULL DEFAULT 'unset', mode TEXT NOT NULL DEFAULT 'risky',
        window_cap INTEGER NOT NULL DEFAULT 1 CHECK (window_cap BETWEEN 1 AND 16), signed_in_sites JSONB NOT NULL DEFAULT '[]', revision INTEGER NOT NULL DEFAULT 0
      )`.execute(this.db);
    await sql`
      CREATE TABLE IF NOT EXISTS browser_run_chat_grants (
        chat_id TEXT NOT NULL, origin TEXT NOT NULL, risk_class TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL, PRIMARY KEY (chat_id, origin, risk_class)
      )`.execute(this.db);
    await sql`
      CREATE TABLE IF NOT EXISTS browser_routine_preapprovals (
        id TEXT PRIMARY KEY, rabbit_id TEXT NOT NULL, rabbit_name TEXT NOT NULL, routine_id TEXT NOT NULL, routine_name TEXT NOT NULL,
        routine_revision INTEGER NOT NULL, origin TEXT NOT NULL, action_class TEXT NOT NULL, max_amount_minor BIGINT, currency TEXT,
        created_at TIMESTAMPTZ NOT NULL, revoked_at TIMESTAMPTZ
      )`.execute(this.db);
    await sql`CREATE UNIQUE INDEX IF NOT EXISTS uq_browser_preapprovals_live ON browser_routine_preapprovals (routine_id, origin, action_class) WHERE revoked_at IS NULL`.execute(this.db);
    // The owner's one approval mode; new computers take it, Settings shows it even before any computer exists.
    await sql`CREATE TABLE IF NOT EXISTS browser_agent_policy (id SMALLINT PRIMARY KEY CHECK (id = 1), mode TEXT NOT NULL DEFAULT 'risky')`.execute(this.db);
  }

  /**
   * Queue positions are derived on read from the current order (interactive first, then oldest), so a
   * promotion never leaves a stale "#2 in queue" behind.
   */
  private async withQueues(runs: BrowserRun[]): Promise<BrowserRun[]> {
    const computers = [...new Set(runs.filter((run) => run.state === "queued").map((run) => run.computerId))];
    if (computers.length === 0) return runs;
    const rows = await sql<{ run_id: string; computer_id: string; position: string; busy: string; cap: string | null }>`
      SELECT q.run_id, q.computer_id, q.position,
        (SELECT COUNT(*) FROM browser_runs b WHERE b.computer_id = q.computer_id AND b.state IN ('browsing', 'waiting_approval', 'handoff', 'owner_control')) AS busy,
        (SELECT window_cap FROM browser_agent_access a WHERE a.computer_id = q.computer_id) AS cap
      FROM (
        SELECT run_id, computer_id, ROW_NUMBER() OVER (PARTITION BY computer_id ORDER BY interactive DESC, started_at, run_id) AS position
        FROM browser_runs WHERE state = 'queued' AND computer_id IN (${sql.join(computers)})
      ) q`.execute(this.db);
    const byRun = new Map(rows.rows.map((row) => [row.run_id, row]));
    return runs.map((run) => {
      const row = run.state === "queued" ? byRun.get(run.runId) : undefined;
      if (!row) return run;
      const totalWindows = Math.max(1, Number(row.cap ?? 1));
      return { ...run, queue: { position: Number(row.position), busyWindows: Math.min(Number(row.busy), totalWindows), totalWindows } };
    });
  }

  // ---- owner reads ----

  /**
   * Active runs first (they are bounded by windows plus the 32-run queue per computer), then the newest
   * finished ones, so a screen reading one page never loses a run that still waits for the owner.
   */
  async list(query: BrowserRunsListRequest & { limit: number }): Promise<BrowserRunsListResponse> {
    const offset = query.cursor ? Number.parseInt(query.cursor, 10) : 0;
    if (!Number.isSafeInteger(offset) || offset < 0) throw new BrowserRunsError("not_found");
    const rows = await sql<Row>`
      SELECT * FROM browser_runs
      WHERE (${query.computerId ?? null}::text IS NULL OR computer_id = ${query.computerId ?? null})
        AND (${query.chatId ?? null}::text IS NULL OR chat_id = ${query.chatId ?? null})
        AND (${query.state ?? null}::text IS NULL OR state = ${query.state ?? null})
      ORDER BY (state IN (${sql.join(ACTIVE)})) DESC, started_at DESC, run_id LIMIT ${query.limit + 1} OFFSET ${offset}`.execute(this.db);
    const page = await this.withQueues(rows.rows.slice(0, query.limit).map(toRun));
    return { runs: page, nextCursor: rows.rows.length > query.limit ? String(offset + query.limit) : null };
  }

  async get(runId: string): Promise<BrowserRun> {
    const rows = await sql<Row>`SELECT * FROM browser_runs WHERE run_id = ${runId}`.execute(this.db);
    if (!rows.rows[0]) throw new BrowserRunsError("not_found");
    return (await this.withQueues([toRun(rows.rows[0])]))[0]!;
  }

  /**
   * The newest page of steps (at most 100, in step order); `nextCursor` pages back to older steps
   * (`cursor` = the first seq of the page already shown). Screens read only the first page, so they always
   * show a long run's latest work.
   */
  async steps(runId: string, cursor?: string): Promise<{ steps: BrowserRunStep[]; nextCursor: string | null }> {
    await this.get(runId);
    const before = cursor ? Number.parseInt(cursor, 10) : MAX_BROWSER_RUN_STEPS + 1;
    if (!Number.isSafeInteger(before) || before < 1) throw new BrowserRunsError("not_found");
    const rows = await sql<Row>`
      SELECT * FROM browser_run_steps WHERE run_id = ${runId} AND seq < ${before} ORDER BY seq DESC LIMIT ${BROWSER_RUNS_LIMITS.stepsPage + 1}`.execute(this.db);
    const steps = rows.rows.slice(0, BROWSER_RUNS_LIMITS.stepsPage).map(toStep).reverse();
    return { steps, nextCursor: rows.rows.length > BROWSER_RUNS_LIMITS.stepsPage ? String(steps[0]!.seq) : null };
  }

  // ---- owner writes (revision-checked) ----

  private async update(runId: string, baseRevision: number, states: readonly string[], set: RawBuilder<unknown>): Promise<BrowserRun> {
    const rows = await sql<Row>`
      UPDATE browser_runs SET ${set}, revision = revision + 1
      WHERE run_id = ${runId} AND revision = ${baseRevision} AND state IN (${sql.join(states)})
      RETURNING *`.execute(this.db);
    if (rows.rows[0]) return toRun(rows.rows[0]);
    const current = await this.get(runId);
    throw new BrowserRunsError(current.revision !== baseRevision ? "conflict" : "invalid_action");
  }

  /** Stops the run and hands its window to the next queued run. */
  async stop(runId: string, baseRevision: number): Promise<BrowserRun> {
    const stopped = await this.update(runId, baseRevision, ACTIVE,
      sql`state = 'stopped', phase = 'idle', approval = NULL, window_id = NULL, control_since = NULL, reason = 'Stopped by you', ended_at = ${this.now()}, decision_consumed = true`);
    await this.promoteQueued(stopped.computerId);
    return stopped;
  }

  takeControl(runId: string, baseRevision: number): Promise<BrowserRun> {
    return this.update(runId, baseRevision, ["browsing", "waiting_approval", "handoff"],
      // An unused Approve is void once the owner takes the window.
      sql`state = 'owner_control', phase = 'human', control_since = ${this.now()}, decision_consumed = true`);
  }

  /** The agent resumes from the page the owner left; a pending approval is void (it gets a fresh snapshot). */
  handBack(runId: string, baseRevision: number): Promise<BrowserRun> {
    return this.update(runId, baseRevision, ["owner_control"], sql`state = 'browsing', phase = 'agent', approval = NULL, approval_digest = NULL, control_since = NULL`);
  }

  /**
   * Answers the pending risky step. Fails closed: the approval must be the current one and unexpired, a
   * chat-wide grant is refused for purchase/delete/unknown, and a hand-off class can only be skipped.
   */
  async decide(runId: string, approvalId: string, decision: BrowserDecision): Promise<BrowserRun> {
    const decided = await this.decideInTransaction(runId, approvalId, decision);
    if (decided.state === "stopped") await this.promoteQueued(decided.computerId);
    return decided;
  }

  private decideInTransaction(runId: string, approvalId: string, decision: BrowserDecision): Promise<BrowserRun> {
    return this.db.transaction().execute(async (trx) => {
      const rows = await sql<Row>`SELECT * FROM browser_runs WHERE run_id = ${runId} FOR UPDATE`.execute(trx);
      if (!rows.rows[0]) throw new BrowserRunsError("not_found");
      const run = toRun(rows.rows[0]);
      const approval = run.approval;
      const pending = run.state === "waiting_approval" || run.state === "handoff";
      if (!pending || !approval || approval.approvalId !== approvalId || Date.parse(approval.expiresAt) <= this.now().getTime()) {
        throw new BrowserRunsError("stale_approval");
      }
      const handoff = HANDOFF_RISK_CLASSES.includes(approval.riskClass);
      if (handoff && decision !== "not_now" && decision !== "cancel") throw new BrowserRunsError("invalid_action");
      if (decision === "allow_in_chat" && (NO_CHAT_GRANT_RISK_CLASSES as readonly BrowserRiskClass[]).includes(approval.riskClass)) {
        throw new BrowserRunsError("invalid_action");
      }
      const chatId = run.actor.kind === "swarm_child" ? undefined : run.actor.chatId;
      if (decision === "allow_in_chat") {
        if (!chatId) throw new BrowserRunsError("invalid_action");
        await sql`
          INSERT INTO browser_run_chat_grants (chat_id, origin, risk_class, created_at) VALUES (${chatId}, ${approval.origin}, ${approval.riskClass}, ${this.now()})
          ON CONFLICT DO NOTHING`.execute(trx);
      }
      const set = decision === "cancel"
        ? sql`state = 'stopped', phase = 'idle', approval = NULL, window_id = NULL, reason = 'Stopped by you', ended_at = ${this.now()}`
        : decision === "not_now"
          ? sql`state = 'browsing', phase = 'agent', approval = NULL, last_step = 'Skipped the risky step'`
          : sql`state = 'browsing', phase = 'agent', approval = NULL`;
      // The answer is kept for exactly this action, so the waiting broker (or its retry) can use it once.
      const answer = decision === "allow_once" || decision === "allow_in_chat" ? "allow" : "denied";
      const updated = await sql<Row>`
        UPDATE browser_runs SET ${set}, revision = revision + 1,
          decision_approval_id = ${approvalId}, decision = ${answer}, decision_digest = approval_digest,
          decision_risk_class = ${approval.riskClass}, decision_origin = ${approval.origin}, decision_consumed = false, approval_digest = NULL
        WHERE run_id = ${runId} AND revision = ${run.revision} RETURNING *`.execute(trx);
      if (!updated.rows[0]) throw new BrowserRunsError("conflict");
      await sql`
        UPDATE browser_run_steps SET state = ${decision === "allow_once" || decision === "allow_in_chat" ? "done" : "failed"}, decision_ref = ${approvalId}
        WHERE run_id = ${runId} AND state = 'needs_you'`.execute(trx);
      return toRun(updated.rows[0]);
    });
  }

  // ---- agent access ----

  private async usage(): Promise<Map<string, { inUse: number; queued: number }>> {
    const rows = await sql<{ computer_id: string; in_use: string; queued: string }>`
      SELECT computer_id,
        COUNT(*) FILTER (WHERE state IN ('browsing', 'waiting_approval', 'handoff', 'owner_control')) AS in_use,
        COUNT(*) FILTER (WHERE state = 'queued') AS queued
      FROM browser_runs GROUP BY computer_id`.execute(this.db);
    return new Map(rows.rows.map((row) => [row.computer_id, { inUse: Number(row.in_use), queued: Number(row.queued) }]));
  }

  /** Registers a computer the owner has (from the computers list); keeps the owner's answers. */
  async upsertComputer(input: { computerId: string; computerName: string; computerKind?: string; windowCap: number }): Promise<void> {
    await sql`
      INSERT INTO browser_agent_access (computer_id, computer_name, computer_kind, window_cap, mode)
      VALUES (${input.computerId}, ${input.computerName}, ${input.computerKind ?? null}, ${input.windowCap}, ${POLICY_MODE})
      ON CONFLICT (computer_id) DO UPDATE SET computer_name = EXCLUDED.computer_name, computer_kind = EXCLUDED.computer_kind, window_cap = EXCLUDED.window_cap`.execute(this.db);
  }

  async access(computerId: string): Promise<BrowserAgentAccess> {
    const rows = await sql<Row>`SELECT * FROM browser_agent_access WHERE computer_id = ${computerId}`.execute(this.db);
    const usage = (await this.usage()).get(computerId) ?? { inUse: 0, queued: 0 };
    const row = rows.rows[0] ?? { computer_id: computerId, state: "unset", mode: await this.policyMode(), window_cap: 1, signed_in_sites: [], revision: 0 };
    return toAccess(row, usage.inUse, usage.queued);
  }

  private async policyMode(): Promise<"risky" | "every_action"> {
    const rows = await sql<{ mode: string }>`SELECT ${POLICY_MODE} AS mode`.execute(this.db);
    return rows.rows[0]?.mode === "every_action" ? "every_action" : "risky";
  }

  async listAccess(): Promise<BrowserAgentAccessListResponse> {
    const rows = await sql<Row>`SELECT * FROM browser_agent_access ORDER BY computer_name NULLS LAST, computer_id LIMIT 64`.execute(this.db);
    const usage = await this.usage();
    const computers = rows.rows.map((row) => {
      const used = usage.get(String(row.computer_id)) ?? { inUse: 0, queued: 0 };
      return toAccess(row, used.inUse, used.queued);
    });
    return { computers, mode: await this.policyMode() };
  }

  /**
   * Owner answer for one computer. The first answer creates the row (revision 0 → 1); answering also
   * settles that computer's `first_use` runs in the same transaction: Allow queues them, Deny stops them.
   */
  async setAccess(input: { computerId: string; state: "allowed" | "denied"; mode: "risky" | "every_action"; baseRevision: number }): Promise<BrowserAgentAccess> {
    await this.db.transaction().execute(async (trx) => {
      await sql`INSERT INTO browser_agent_access (computer_id, mode) VALUES (${input.computerId}, ${POLICY_MODE}) ON CONFLICT DO NOTHING`.execute(trx);
      const updated = await sql`
        UPDATE browser_agent_access SET state = ${input.state}, mode = ${input.mode}, revision = revision + 1
        WHERE computer_id = ${input.computerId} AND revision = ${input.baseRevision} RETURNING computer_id`.execute(trx);
      if (updated.rows.length === 0) throw new BrowserRunsError("conflict");
      if (input.state === "allowed") {
        await sql`UPDATE browser_runs SET state = 'queued', queue = NULL, revision = revision + 1 WHERE computer_id = ${input.computerId} AND state = 'first_use'`.execute(trx);
      } else {
        // Turning access off ends every run on the computer, not only the ones still asking first use.
        await sql`
          UPDATE browser_runs SET state = 'stopped', phase = 'idle', approval = NULL, approval_digest = NULL, window_id = NULL, control_since = NULL,
            decision_consumed = true, ended_at = ${this.now()}, revision = revision + 1,
            reason = CASE WHEN state = 'first_use' THEN 'Not allowed on this computer' ELSE 'Agent access turned off' END
          WHERE computer_id = ${input.computerId} AND state IN (${sql.join(ACTIVE)})`.execute(trx);
      }
    });
    if (input.state === "allowed") await this.promoteQueued(input.computerId);
    return this.access(input.computerId);
  }

  /**
   * Gives free windows to queued runs: interactive actors first, then oldest. One statement per window under
   * the access row lock, so two finishing runs cannot lease the same window twice.
   */
  async promoteQueued(computerId: string): Promise<number> {
    return this.db.transaction().execute(async (trx) => {
      const access = (await sql<Row>`SELECT window_cap, state FROM browser_agent_access WHERE computer_id = ${computerId} FOR UPDATE`.execute(trx)).rows[0];
      if (!access || access.state !== "allowed") return 0;
      const inUse = Number((await sql<{ n: string }>`
        SELECT COUNT(*) AS n FROM browser_runs WHERE computer_id = ${computerId} AND state IN ('browsing', 'waiting_approval', 'handoff', 'owner_control')`.execute(trx)).rows[0]!.n);
      const free = Math.max(0, Number(access.window_cap) - inUse);
      if (free === 0) return 0;
      const next = await sql<{ run_id: string }>`
        SELECT run_id FROM browser_runs WHERE computer_id = ${computerId} AND state = 'queued'
        ORDER BY interactive DESC, started_at, run_id LIMIT ${free}`.execute(trx);
      for (const { run_id } of next.rows) {
        await sql`
          UPDATE browser_runs SET state = 'browsing', phase = 'agent', queue = NULL, window_id = ${`w_${randomUUID().slice(0, 8)}`}, revision = revision + 1
          WHERE run_id = ${run_id} AND state = 'queued'`.execute(trx);
      }
      return next.rows.length;
    });
  }

  /** Saves the owner's one approval mode and applies it to every computer, in one transaction. */
  async setMode(mode: "risky" | "every_action"): Promise<BrowserAgentAccessListResponse> {
    await this.db.transaction().execute(async (trx) => {
      await sql`INSERT INTO browser_agent_policy (id, mode) VALUES (1, ${mode}) ON CONFLICT (id) DO UPDATE SET mode = EXCLUDED.mode`.execute(trx);
      await sql`UPDATE browser_agent_access SET mode = ${mode}, revision = revision + 1 WHERE mode <> ${mode}`.execute(trx);
    });
    return this.listAccess();
  }

  // ---- routine pre-approvals ----

  async listPreapprovals(): Promise<{ groups: BrowserPreapprovalGroup[] }> {
    const rows = await sql<Row>`
      SELECT * FROM browser_routine_preapprovals WHERE revoked_at IS NULL ORDER BY rabbit_name, routine_name, created_at LIMIT ${BROWSER_RUNS_LIMITS.preapprovalsPerOwner}`.execute(this.db);
    const groups = new Map<string, BrowserPreapprovalGroup>();
    for (const row of rows.rows) {
      const key = `${row.rabbit_id}:${row.routine_id}`;
      const group = groups.get(key) ?? { rabbitId: String(row.rabbit_id), routineId: String(row.routine_id), rabbitName: String(row.rabbit_name), routineName: String(row.routine_name), items: [] };
      if (group.items.length >= BROWSER_RUNS_LIMITS.preapprovalsPerRoutine) continue;
      group.items.push({
        id: String(row.id), rabbitId: group.rabbitId, routineId: group.routineId, routineRevision: Number(row.routine_revision), origin: String(row.origin),
        actionClass: row.action_class as (typeof PREAPPROVABLE_RISK_CLASSES)[number],
        ...(row.max_amount_minor !== null ? { maxAmountMinor: Number(row.max_amount_minor) } : {}), ...(row.currency ? { currency: String(row.currency) } : {}),
        createdAt: iso(row.created_at), revokedAt: null,
      });
      groups.set(key, group);
    }
    return { groups: [...groups.values()] };
  }

  async revokePreapprovals(rabbitId: string, routineId: string): Promise<{ groups: BrowserPreapprovalGroup[] }> {
    await sql`UPDATE browser_routine_preapprovals SET revoked_at = ${this.now()} WHERE rabbit_id = ${rabbitId} AND routine_id = ${routineId} AND revoked_at IS NULL`.execute(this.db);
    return this.listPreapprovals();
  }

  /**
   * Expired holds stop cleanly and free their windows for queued runs; finished runs older than 30 days are
   * pruned (steps cascade).
   */
  async sweep(): Promise<number> {
    const expired = await sql<{ computer_id: string }>`
      UPDATE browser_runs SET state = 'expired', phase = 'idle', window_id = NULL, ended_at = ${this.now()}, revision = revision + 1,
        reason = CASE WHEN interactive THEN 'Waited 5 min for you' ELSE 'Waited 30 min for you' END, approval = NULL
      WHERE state IN ('waiting_approval', 'handoff') AND (approval->>'expiresAt')::timestamptz <= ${this.now()}
      RETURNING computer_id`.execute(this.db);
    for (const computerId of new Set(expired.rows.map((row) => row.computer_id))) await this.promoteQueued(computerId);
    await sql`DELETE FROM browser_runs WHERE ended_at IS NOT NULL AND ended_at < ${this.now()}::timestamptz - make_interval(days => ${BROWSER_RUNS_LIMITS.prunedAfterDays})`.execute(this.db);
    return expired.rows.length;
  }
}
