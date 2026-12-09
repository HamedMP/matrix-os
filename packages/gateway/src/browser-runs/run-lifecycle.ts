import { randomUUID } from "node:crypto";
import { sql, type Kysely } from "kysely";
import {
  MAX_BROWSER_RUN_STEPS, NO_CHAT_GRANT_RISK_CLASSES, PREAPPROVABLE_RISK_CLASSES, type BrowserApproval, type BrowserRiskClass, type BrowserRun,
  type BrowserRunResult, type BrowserRunStep,
} from "@matrix-os/contracts/browser-runs";
import {
  ACTIVE_RUN_STATES, BROWSER_RUNS_LIMITS, BrowserRunsError, HANDOFF_RISK_CLASSES, POLICY_MODE, toRun, toStep, type BrowserRunsStore,
  type RiskyStepInput, type Row, type StartRunInput,
} from "./store.js";

/** Serialises run starts across computers so the owner-wide cap cannot be raced past. */
const START_LOCK = "matrix_browser_runs_start";

/** How long one broker call waits for the owner before answering "waiting for the owner" (retryable). */
export const DEFAULT_WAIT_MS = 30_000;
const MAX_WAIT_MS = 60_000;

export interface WaitOptions {
  timeoutMs?: number;
  pollMs?: number;
  signal?: AbortSignal;
}

export type GateVerdict = { kind: "allow" } | { kind: "wait"; approvalId: string } | { kind: "denied" };
export type DecisionOutcome =
  | { kind: "allow" } | { kind: "denied" } | { kind: "pending" } | { kind: "owner_control" } | { kind: "handed_back" } | { kind: "stopped" };

const json = <T>(value: unknown): T => (typeof value === "string" ? JSON.parse(value) as T : value as T);

/**
 * The agent side of a browser run (broker, bot runtime): start, steps, the risky-step gate and finish.
 * Never reachable from the public API; the owner side lives in `BrowserRunsStore`.
 */
export class BrowserRunLifecycle {
  constructor(private readonly db: Kysely<any>, private readonly store: BrowserRunsStore, private readonly now: () => Date = () => new Date()) {}

  /**
   * Opens a run for an actor. Denied computers refuse (`no_access`); an unanswered computer parks the run in
   * `first_use`; a full computer queues it; otherwise it leases a window and browses. Waiting runs
   * (first use and queued) share the 32-per-computer cap; all runs share the owner-wide cap.
   */
  async startRun(input: StartRunInput): Promise<BrowserRun> {
    return this.db.transaction().execute(async (trx) => {
      await sql`SELECT pg_advisory_xact_lock(hashtext(${START_LOCK}))`.execute(trx);
      await sql`INSERT INTO browser_agent_access (computer_id, computer_name, mode) VALUES (${input.computerId}, ${input.computerName}, ${POLICY_MODE}) ON CONFLICT DO NOTHING`.execute(trx);
      const access = (await sql<Row>`SELECT * FROM browser_agent_access WHERE computer_id = ${input.computerId} FOR UPDATE`.execute(trx)).rows[0]!;
      if (access.state === "denied") throw new BrowserRunsError("no_access");
      const total = Number((await sql<{ n: string }>`SELECT COUNT(*) AS n FROM browser_runs`.execute(trx)).rows[0]!.n);
      if (total >= BROWSER_RUNS_LIMITS.runsPerOwner) throw new BrowserRunsError("rate_limited");
      const counts = (await sql<{ in_use: string; waiting: string }>`
        SELECT COUNT(*) FILTER (WHERE state IN ('browsing', 'waiting_approval', 'handoff', 'owner_control')) AS in_use,
          COUNT(*) FILTER (WHERE state IN ('queued', 'first_use')) AS waiting
        FROM browser_runs WHERE computer_id = ${input.computerId}`.execute(trx)).rows[0]!;
      let state: "first_use" | "queued" | "browsing" = "browsing";
      if (access.state === "unset") state = "first_use";
      else if (Number(counts.in_use) >= Number(access.window_cap)) state = "queued";
      if (state !== "browsing" && Number(counts.waiting) >= BROWSER_RUNS_LIMITS.queuePerComputer) throw new BrowserRunsError("rate_limited");
      const chatId = input.actor.kind === "swarm_child" ? null : input.actor.chatId ?? null;
      const rows = await sql<Row>`
        INSERT INTO browser_runs (run_id, computer_id, computer_name, actor, actor_label, chat_id, window_id, state, phase, title, interactive, revision, started_at)
        VALUES (${`run_${randomUUID()}`}, ${input.computerId}, ${input.computerName}, ${JSON.stringify(input.actor)}::jsonb, ${input.actorLabel}, ${chatId},
          ${state === "browsing" ? `w_${randomUUID().slice(0, 8)}` : null}, ${state}, ${state === "browsing" ? "agent" : "idle"}, ${input.title},
          ${input.interactive}, 0, ${this.now()})
        RETURNING *`.execute(trx);
      return toRun(rows.rows[0]!);
    }).then((run) => (run.state === "queued" ? this.store.get(run.runId) : run));
  }

  /**
   * Appends a step. Reaching the 500-step cap fails the run and frees its window (committed), then
   * refuses the step with `rate_limited`.
   */
  async appendStep(runId: string, step: Pick<BrowserRunStep, "verb" | "targetLabel" | "state" | "riskClass" | "durationMs">, url?: string): Promise<BrowserRunStep> {
    type Outcome = { kind: "capped"; computerId: string } | { kind: "appended"; step: BrowserRunStep };
    const outcome = await this.db.transaction().execute(async (trx): Promise<Outcome> => {
      const run = (await sql<Row>`SELECT step_count, state, computer_id FROM browser_runs WHERE run_id = ${runId} FOR UPDATE`.execute(trx)).rows[0];
      if (!run) throw new BrowserRunsError("not_found");
      if (!(ACTIVE_RUN_STATES as readonly string[]).includes(String(run.state))) throw new BrowserRunsError("invalid_action");
      const seq = Number(run.step_count) + 1;
      if (seq > MAX_BROWSER_RUN_STEPS) {
        await sql`
          UPDATE browser_runs SET state = 'failed', phase = 'idle', approval = NULL, window_id = NULL, control_since = NULL,
            reason = ${`Stopped at ${MAX_BROWSER_RUN_STEPS} steps`}, ended_at = ${this.now()}, revision = revision + 1
          WHERE run_id = ${runId}`.execute(trx);
        return { kind: "capped", computerId: String(run.computer_id) };
      }
      const row = (await sql<Row>`
        INSERT INTO browser_run_steps (run_id, seq, verb, target_label, state, risk_class, duration_ms, at)
        VALUES (${runId}, ${seq}, ${step.verb.slice(0, 32)}, ${step.targetLabel.slice(0, 200)}, ${step.state}, ${step.riskClass}, ${step.durationMs}, ${this.now()})
        RETURNING *`.execute(trx)).rows[0]!;
      await sql`
        UPDATE browser_runs SET step_count = ${seq}, last_step = ${`Step ${seq} · ${step.verb.toLowerCase()} ${step.targetLabel}`.slice(0, 200)},
          url = COALESCE(${url ?? null}, url), revision = revision + 1 WHERE run_id = ${runId}`.execute(trx);
      return { kind: "appended", step: toStep(row) };
    });
    if (outcome.kind === "capped") {
      await this.store.promoteQueued(outcome.computerId);
      throw new BrowserRunsError("rate_limited");
    }
    return outcome.step;
  }

  /**
   * The one gate in front of every effectful broker action (requests/ws9-cloud84-risky-step-gate.md).
   * `riskClass` comes from the broker's rule table, never the model; `null` runs unless the owner chose
   * "Before every action". Fails closed:
   * - `allow`: no approval needed (chat grant, exact routine pre-approval), or the owner's answer for this
   *   exact action (digest, class and site), used once;
   * - `wait`: the run now waits on `approvalId` (a retry of the same action gets the same id; any other
   *   action while one is pending is refused with `invalid_action`);
   * - `denied`: the owner said Not now to this action.
   */
  async gateRiskyStep(runId: string, input: RiskyStepInput): Promise<GateVerdict> {
    return this.db.transaction().execute(async (trx): Promise<GateVerdict> => {
      // Lock order matches setAccess (access row, then runs), so an action check never deadlocks with
      // the owner turning access off. A run's computer never changes, so the unlocked read is safe.
      const computer = (await sql<{ computer_id: string }>`SELECT computer_id FROM browser_runs WHERE run_id = ${runId}`.execute(trx)).rows[0];
      if (!computer) throw new BrowserRunsError("not_found");
      // Every action re-reads the computer's access: once it is off (or the row is gone) nothing runs.
      const access = (await sql<{ state: string; mode: string }>`
        SELECT state, mode FROM browser_agent_access WHERE computer_id = ${computer.computer_id} FOR SHARE`.execute(trx)).rows[0];
      const row = (await sql<Row>`SELECT * FROM browser_runs WHERE run_id = ${runId} FOR UPDATE`.execute(trx)).rows[0];
      if (!row) throw new BrowserRunsError("not_found");
      const run = toRun(row);
      if ((run.state === "waiting_approval" || run.state === "handoff") && run.approval) {
        if (row.approval_digest === input.actionDigest) return { kind: "wait", approvalId: run.approval.approvalId };
        throw new BrowserRunsError("invalid_action");
      }
      if (run.state !== "browsing") throw new BrowserRunsError("invalid_action");
      if (access?.state !== "allowed") throw new BrowserRunsError("no_access");
      let riskClass = input.riskClass;
      if (riskClass === null) {
        if (access.mode !== "every_action") return { kind: "allow" };
        riskClass = "unknown";
      }
      if (row.decision_digest === input.actionDigest && row.decision_consumed === false
        && row.decision_risk_class === riskClass && row.decision_origin === input.origin) {
        await sql`UPDATE browser_runs SET decision_consumed = true WHERE run_id = ${runId}`.execute(trx);
        return row.decision === "allow" ? { kind: "allow" } : { kind: "denied" };
      }
      const handoff = HANDOFF_RISK_CLASSES.includes(riskClass);
      // "Before every action": standing grants and pre-approvals don't apply; every action is asked.
      const standing = !handoff && access.mode !== "every_action";
      const chatId = run.actor.kind === "swarm_child" ? null : run.actor.chatId ?? null;
      if (standing && chatId && !(NO_CHAT_GRANT_RISK_CLASSES as readonly BrowserRiskClass[]).includes(riskClass)) {
        const grant = await sql`SELECT 1 FROM browser_run_chat_grants WHERE chat_id = ${chatId} AND origin = ${input.origin} AND risk_class = ${riskClass}`.execute(trx);
        if (grant.rows.length > 0) return { kind: "allow" };
      }
      if (standing && run.actor.kind === "rabbit" && run.actor.routineId && run.actor.routineRevision !== undefined
        && (PREAPPROVABLE_RISK_CLASSES as readonly string[]).includes(riskClass)) {
        const pre = await sql<Row>`
          SELECT max_amount_minor, currency FROM browser_routine_preapprovals
          WHERE routine_id = ${run.actor.routineId} AND routine_revision = ${run.actor.routineRevision} AND origin = ${input.origin}
            AND action_class = ${riskClass} AND revoked_at IS NULL`.execute(trx);
        const match = pre.rows[0];
        const amountOk = riskClass !== "purchase" || (match && input.amountMinor !== undefined && match.max_amount_minor !== null
          && input.amountMinor <= Number(match.max_amount_minor) && match.currency === input.currency);
        if (match && amountOk) return { kind: "allow" };
      }
      const holdMs = run.actor.kind === "rabbit" && run.actor.routineId ? BROWSER_RUNS_LIMITS.routineHoldMs : BROWSER_RUNS_LIMITS.approvalHoldMs;
      const approval: BrowserApproval = {
        approvalId: `apr_${randomUUID()}`, riskClass, title: input.title.slice(0, 160), why: input.why?.slice(0, 500) ?? null,
        origin: input.origin.slice(0, 253), expiresAt: new Date(this.now().getTime() + holdMs).toISOString(),
        ...(input.page ? { page: input.page.slice(0, 80) } : {}), ...(input.fields ? { fields: input.fields.slice(0, 8) } : {}),
        ...(input.amountMinor !== undefined && input.currency ? { amountMinor: input.amountMinor, currency: input.currency } : {}),
      };
      await sql`
        UPDATE browser_runs SET state = ${handoff ? "handoff" : "waiting_approval"}, phase = 'paused', approval = ${JSON.stringify(approval)}::jsonb,
          approval_digest = ${input.actionDigest.slice(0, 128)}, last_step = ${input.lastStep.slice(0, 200)}, revision = revision + 1
        WHERE run_id = ${runId}`.execute(trx);
      return { kind: "wait", approvalId: approval.approvalId };
    });
  }

  /**
   * After `wait`: polls (bounded) until the owner answers this approval. `allow` is consumed here, so the
   * action runs once. `pending` means the bound passed with no answer: the broker returns a retryable
   * "waiting for the owner" result and the approval stays open until its hold expires.
   */
  async awaitDecision(runId: string, approvalId: string, options: WaitOptions = {}): Promise<DecisionOutcome> {
    return this.poll(options, async (): Promise<DecisionOutcome | null> => {
      const row = (await sql<Row>`SELECT * FROM browser_runs WHERE run_id = ${runId}`.execute(this.db)).rows[0];
      if (!row) throw new BrowserRunsError("not_found");
      const state = String(row.state);
      if (row.decision_approval_id === approvalId && state === "browsing") {
        // Consumed only while the run is still the agent's: a later Stop or Take control wins.
        const consumed = await sql`
          UPDATE browser_runs SET decision_consumed = true
          WHERE run_id = ${runId} AND decision_approval_id = ${approvalId} AND decision_consumed = false AND state = 'browsing'
          RETURNING run_id`.execute(this.db);
        // An answer a retry already used never runs the action a second time.
        return row.decision === "allow" && consumed.rows.length > 0 ? { kind: "allow" } : { kind: "denied" };
      }
      if (state === "owner_control") return { kind: "owner_control" };
      const pending = (state === "waiting_approval" || state === "handoff") && json<{ approvalId?: string } | null>(row.approval)?.approvalId === approvalId;
      if (pending) return null;
      if (state === "browsing" && !row.approval) return { kind: "handed_back" };
      return { kind: "stopped" };
    });
  }

  /** After `startRun`: waits (bounded) while the run is in first use or queued. */
  async awaitBrowsing(runId: string, options: WaitOptions = {}): Promise<{ kind: "browsing" | "pending" | "stopped" }> {
    return this.poll(options, async () => {
      const row = (await sql<Row>`SELECT state FROM browser_runs WHERE run_id = ${runId}`.execute(this.db)).rows[0];
      if (!row) throw new BrowserRunsError("not_found");
      const state = String(row.state);
      if (state === "first_use" || state === "queued") return null;
      return { kind: (ACTIVE_RUN_STATES as readonly string[]).includes(state) ? "browsing" as const : "stopped" as const };
    });
  }

  private async poll<T>(options: WaitOptions, check: () => Promise<T | null>): Promise<T | { kind: "pending" }> {
    const timeoutMs = Math.min(Math.max(options.timeoutMs ?? DEFAULT_WAIT_MS, 0), MAX_WAIT_MS);
    const pollMs = Math.min(Math.max(options.pollMs ?? 500, 10), 5_000);
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      if (options.signal?.aborted) return { kind: "pending" };
      const result = await check();
      if (result !== null) return result;
      if (Date.now() + pollMs > deadline) return { kind: "pending" };
      await new Promise<void>((resolve) => {
        const onAbort = () => { clearTimeout(timer); resolve(); };
        const timer = setTimeout(() => { options.signal?.removeEventListener("abort", onAbort); resolve(); }, pollMs);
        options.signal?.addEventListener("abort", onAbort, { once: true });
      });
    }
  }

  /** Ends the run with its result or failure and hands its window to the next queued run. */
  async finish(runId: string, outcome: { result: BrowserRunResult } | { failed: string }): Promise<BrowserRun> {
    const set = "result" in outcome
      ? sql`state = 'done', result = ${JSON.stringify(outcome.result)}::jsonb`
      : sql`state = 'failed', reason = ${outcome.failed.slice(0, 200)}`;
    const rows = await sql<Row>`
      UPDATE browser_runs SET ${set}, phase = 'idle', approval = NULL, window_id = NULL, control_since = NULL, ended_at = ${this.now()}, revision = revision + 1
      WHERE run_id = ${runId} AND state IN ('browsing', 'owner_control') RETURNING *`.execute(this.db);
    if (!rows.rows[0]) throw new BrowserRunsError("invalid_action");
    const finished = toRun(rows.rows[0]);
    await this.store.promoteQueued(finished.computerId);
    return finished;
  }
}
