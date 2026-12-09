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
   * The broker's gate before an effectful step. `riskClass` comes from the broker's classifier, never the
   * model. Returns "allow" only when no approval is needed; otherwise the run pauses with the approval set
   * (`handoff` for credential classes) and the caller waits for the owner. Fails closed on everything else.
   */
  async gateRiskyStep(runId: string, input: RiskyStepInput): Promise<"allow" | "wait"> {
    return this.db.transaction().execute(async (trx) => {
      const row = (await sql<Row>`SELECT * FROM browser_runs WHERE run_id = ${runId} FOR UPDATE`.execute(trx)).rows[0];
      if (!row) throw new BrowserRunsError("not_found");
      const run = toRun(row);
      if (run.state !== "browsing") throw new BrowserRunsError("invalid_action");
      const handoff = HANDOFF_RISK_CLASSES.includes(input.riskClass);
      const chatId = run.actor.kind === "swarm_child" ? null : run.actor.chatId ?? null;
      if (!handoff && chatId && !(NO_CHAT_GRANT_RISK_CLASSES as readonly BrowserRiskClass[]).includes(input.riskClass)) {
        const grant = await sql`SELECT 1 FROM browser_run_chat_grants WHERE chat_id = ${chatId} AND origin = ${input.origin} AND risk_class = ${input.riskClass}`.execute(trx);
        if (grant.rows.length > 0) return "allow";
      }
      if (!handoff && run.actor.kind === "rabbit" && run.actor.routineId && run.actor.routineRevision !== undefined
        && (PREAPPROVABLE_RISK_CLASSES as readonly string[]).includes(input.riskClass)) {
        const pre = await sql<Row>`
          SELECT max_amount_minor, currency FROM browser_routine_preapprovals
          WHERE routine_id = ${run.actor.routineId} AND routine_revision = ${run.actor.routineRevision} AND origin = ${input.origin}
            AND action_class = ${input.riskClass} AND revoked_at IS NULL`.execute(trx);
        const match = pre.rows[0];
        const amountOk = input.riskClass !== "purchase" || (match && input.amountMinor !== undefined && match.max_amount_minor !== null
          && input.amountMinor <= Number(match.max_amount_minor) && match.currency === input.currency);
        if (match && amountOk) return "allow";
      }
      const holdMs = run.actor.kind === "rabbit" && run.actor.routineId ? BROWSER_RUNS_LIMITS.routineHoldMs : BROWSER_RUNS_LIMITS.approvalHoldMs;
      const approval: BrowserApproval = {
        approvalId: `apr_${randomUUID()}`, riskClass: input.riskClass, title: input.title.slice(0, 160), why: input.why?.slice(0, 500) ?? null,
        origin: input.origin.slice(0, 253), expiresAt: new Date(this.now().getTime() + holdMs).toISOString(),
        ...(input.page ? { page: input.page.slice(0, 80) } : {}), ...(input.fields ? { fields: input.fields.slice(0, 8) } : {}),
        ...(input.amountMinor !== undefined && input.currency ? { amountMinor: input.amountMinor, currency: input.currency } : {}),
      };
      await sql`
        UPDATE browser_runs SET state = ${handoff ? "handoff" : "waiting_approval"}, phase = 'paused', approval = ${JSON.stringify(approval)}::jsonb,
          last_step = ${input.lastStep.slice(0, 200)}, revision = revision + 1
        WHERE run_id = ${runId}`.execute(trx);
      return "wait";
    });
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
