import { recordMemberLimit } from "./member-limit.js";
import { randomUUID } from "node:crypto";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { sql, type Kysely } from "kysely";
import { z } from "zod/v4";
import {
  AccountSwitchEventSchema,
  HarnessLimitSignalSchema,
  decideSwitch,
  nextPoolMember,
  RUN_POLICY_MEDIA_TYPE,
  type AccountResumeRequest,
  type SwitchDecision,
  type AccountSwitchEvent,
  type HarnessLimitSignal,
} from "@matrix-os/contracts/ai-accounts";
import type { AccountPoolRepository } from "./repository.js";
import { lifecycleFlagOn, type FlagReader } from "../lifecycle/gate.js";
import { resolveHarnessAccountEnv } from "./profile-dirs.js";
import type { ExhaustedPromptRepository } from "./exhausted.js";

/**
 * Account switching at a limit (spec 2792 LC-19). The switch event row is
 * the source of truth, unique on (session_ref, limit_event_id): a replayed
 * signal (gateway restart, retry) returns the first decision. Undo marks the
 * row; WS-4 reads the binding for the next turn. Rows are kept 90 days or
 * 10,000 rows, swept daily.
 */
const RETAIN_DAYS = 90;
const RETAIN_ROWS = 10_000;

interface SwitchRow {
  id: string; session_ref: string; limit_event_id: string; harness: string; from_member: string | null; to_member: string | null;
  to_label: string | null; model: string; outcome: string; resets_at: Date | string | null; decided_at: Date | string; undone_at: Date | string | null;
  from_label: string | null; limit_window: string | null; resumed_at: Date | string | null;
}

const iso = (value: Date | string | null) => (value === null ? null : new Date(value).toISOString());
function toEvent(row: SwitchRow): AccountSwitchEvent {
  return AccountSwitchEventSchema.parse({
    id: row.id, sessionRef: row.session_ref, limitEventId: row.limit_event_id, harness: row.harness,
    fromMemberId: row.from_member, toMemberId: row.to_member, toLabel: row.to_label, model: row.model,
    outcome: row.outcome, resetsAt: iso(row.resets_at), decidedAt: iso(row.decided_at), undoneAt: iso(row.undone_at),
    ...(row.limit_window ? { fromLabel: row.from_label, window: row.limit_window, resumedAt: iso(row.resumed_at) } : {}),
  });
}

export class SwitchEventRepository {
  constructor(readonly db: Kysely<any>) {}

  async bootstrap(): Promise<void> {
    await sql`
      CREATE TABLE IF NOT EXISTS ai_account_switch_events (
        id UUID PRIMARY KEY,
        session_ref TEXT NOT NULL,
        limit_event_id UUID NOT NULL,
        harness TEXT NOT NULL,
        from_member UUID,
        to_member UUID,
        to_label TEXT,
        model TEXT NOT NULL,
        outcome TEXT NOT NULL CHECK (outcome IN ('switched', 'exhausted', 'asked', 'handoff')),
        resets_at TIMESTAMPTZ,
        decided_at TIMESTAMPTZ NOT NULL,
        undone_at TIMESTAMPTZ,
        UNIQUE (session_ref, limit_event_id)
      )`.execute(this.db);
    await sql`ALTER TABLE ai_account_switch_events
      ADD COLUMN IF NOT EXISTS from_label TEXT,
      ADD COLUMN IF NOT EXISTS limit_window TEXT,
      ADD COLUMN IF NOT EXISTS resumed_at TIMESTAMPTZ`.execute(this.db);
    await sql`CREATE INDEX IF NOT EXISTS ai_account_switch_events_decided ON ai_account_switch_events (decided_at DESC)`.execute(this.db);
  }

  /** Inserts the decision once; a replay returns the stored one. */
  async record(event: Omit<AccountSwitchEvent, "id" | "undoneAt">): Promise<AccountSwitchEvent> {
    return (await this.recordDecision(event)).event;
  }

  /** As `record`, and says whether this call made the decision (false for a replay). */
  async recordDecision(event: Omit<AccountSwitchEvent, "id" | "undoneAt">, signal?: HarnessLimitSignal): Promise<{ event: AccountSwitchEvent; created: boolean }> {
    const id = randomUUID();
    return this.db.transaction().execute(async (tx) => {
      await sql`
        INSERT INTO ai_account_switch_events (id, session_ref, limit_event_id, harness, from_member, to_member, to_label, model, outcome, resets_at, decided_at, from_label, limit_window)
        VALUES (${id}, ${event.sessionRef}, ${event.limitEventId}, ${event.harness}, ${event.fromMemberId}, ${event.toMemberId},
                ${event.toLabel}, ${event.model}, ${event.outcome}, ${event.resetsAt}, ${event.decidedAt}, ${event.fromLabel ?? null}, ${event.window ?? null})
        ON CONFLICT (session_ref, limit_event_id) DO NOTHING`.execute(tx);
      const row = await tx.selectFrom("ai_account_switch_events").selectAll()
        .where("session_ref", "=", event.sessionRef).where("limit_event_id", "=", event.limitEventId).executeTakeFirstOrThrow();
      const stored = toEvent(row as SwitchRow);
      if (stored.id === id && signal?.memberId) await recordMemberLimit(tx, id, signal, event.decidedAt);
      return { event: stored, created: stored.id === id };
    });
  }

  async undo(id: string, at: Date): Promise<AccountSwitchEvent | null> {
    const row = await this.db.updateTable("ai_account_switch_events").set({ undone_at: at })
      .where("id", "=", id).where("outcome", "=", "switched").where("undone_at", "is", null)
      .returningAll().executeTakeFirst();
    return row ? toEvent(row as SwitchRow) : null;
  }

  async recent(limit = 20): Promise<AccountSwitchEvent[]> {
    const rows = await this.db.selectFrom("ai_account_switch_events").selectAll().orderBy("decided_at", "desc").limit(Math.min(50, limit)).execute();
    return (rows as SwitchRow[]).map(toEvent);
  }

  async currentOffer(id: string): Promise<AccountSwitchEvent | null> {
    const row = await sql<SwitchRow>`SELECT e.* FROM ai_account_switch_events e
      WHERE e.id = ${id} AND e.outcome = 'asked' AND e.to_member IS NOT NULL AND e.limit_window IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM ai_account_switch_events later WHERE later.session_ref = e.session_ref
        AND later.id <> e.id AND later.decided_at >= e.decided_at)`.execute(this.db);
    return row.rows[0] ? toEvent(row.rows[0]) : null;
  }

  async recordResume(id: string, at: Date): Promise<void> {
    await this.db.updateTable("ai_account_switch_events").set({ resumed_at: at })
      .where("id", "=", id).where("resumed_at", "is", null).execute();
  }

  async sweep(now: Date): Promise<void> {
    await sql`DELETE FROM ai_account_switch_events WHERE decided_at < ${new Date(now.getTime() - RETAIN_DAYS * 86_400_000)}`.execute(this.db);
    await sql`
      DELETE FROM ai_account_switch_events WHERE id IN (
        SELECT id FROM ai_account_switch_events ORDER BY decided_at DESC OFFSET ${RETAIN_ROWS})`.execute(this.db);
  }
}

/** What WS-4 calls at the session's next turn boundary after a limit (Studio v2 port `lifecycle.accountSwitch`). */
export interface AccountSwitchPort {
  getResumeOffer(eventId: string): Promise<AccountResumeRequest | null>;
  selectForNewRun(harness: HarnessLimitSignal["harness"], limitedMemberId: string): Promise<SwitchDecision>;
  onLimitSignal(signal: HarnessLimitSignal): Promise<AccountSwitchEvent>;
  /** Members the spawn picker may offer (`accountPool.choices`). */
  choices(harness: HarnessLimitSignal["harness"]): Promise<Array<{ memberId: string; label: string; kind: string }>>;
  /** Env a spawner adds to run `harness` on a pool member: CLAUDE_CONFIG_DIR / CODEX_HOME (spec 2792 E3). */
  resolveHarnessAccountEnv(harness: HarnessLimitSignal["harness"], memberId: string): Promise<Record<string, string>>;
}

export function createAccountSwitcher(deps: {
  homePath: string;
  pool: () => Promise<AccountPoolRepository | null>;
  events: () => Promise<SwitchEventRepository | null>;
  /** 5.6b prompts (E5); absent means no prompt is opened. */
  prompts?: () => Promise<ExhaustedPromptRepository | null>;
  env: NodeJS.ProcessEnv;
  flagOn?: FlagReader;
  now?: () => Date;
  unavailable?: () => ReadonlySet<string>;
  /** Composer's product analytics (LC-23): enums and booleans only, never ids, labels or models. */
  capture?: (event: string, properties: Record<string, string | number | boolean>) => void;
}): AccountSwitchPort {
  const now = deps.now ?? (() => new Date());
  return {
    async selectForNewRun(harness, limitedMemberId) {
      const pool = await deps.pool();
      if (!pool) return { outcome: "asked", to: null };
      return decideSwitch({ pool: await pool.get(harness, now()), signal: { memberId: limitedMemberId },
        autoSwitchEnabled: await lifecycleFlagOn(deps.flagOn, deps.env, "account_pool_autoswitch"),
        ...(deps.unavailable ? { unavailable: deps.unavailable() } : {}) });
    },
    async getResumeOffer(eventId) {
      const events = await deps.events();
      const event = await events?.currentOffer(eventId);
      if (!event?.toMemberId || event.resumedAt || (event.resetsAt && Date.parse(event.resetsAt) <= now().getTime())) return null;
      const pool = await (await deps.pool())?.get(event.harness, now());
      const target = pool?.members.find((member) => member.id === event.toMemberId);
      if (!pool?.offerResumeOnAnotherAccount || !target?.enabled || !target.autoSwitchTarget || target.observedLimit || deps.unavailable?.().has(target.id)) return null;
      return { eventId, sessionRef: event.sessionRef, harness: event.harness, memberId: target.id, model: event.model };
    },
    async onLimitSignal(input) {
      const signal = HarnessLimitSignalSchema.parse(input);
      const [pool, events] = await Promise.all([deps.pool(), deps.events()]);
      if (!pool || !events) throw new Error("account pool unavailable");
      const current = await pool.get(signal.harness, now());
      const next = nextPoolMember(current, signal.memberId, deps.unavailable?.());
      const target = current.offerResumeOnAnotherAccount ? next : undefined;
      const source = current.members.find((member) => member.id === signal.memberId);
      const { event, created } = await events.recordDecision({
        sessionRef: signal.sessionRef, limitEventId: signal.limitEventId, harness: signal.harness,
        fromMemberId: signal.memberId, fromLabel: source?.label ?? null, window: signal.window,
        toMemberId: target?.id ?? null, toLabel: target?.label ?? null,
        model: signal.model, outcome: next ? "asked" : "exhausted", resetsAt: signal.resetsAt, decidedAt: now().toISOString(),
      }, source ? signal : undefined);
      if (created) captureDecision(deps.capture, signal, event, target?.kind ?? null);
      if (event.outcome === "exhausted" && deps.prompts) {
        // Asked once per session: the prompt row is unique on session_ref.
        const prompts = await deps.prompts();
        if (prompts) await prompts.open(event);
      }
      return event;
    },
    async resolveHarnessAccountEnv(harness, memberId) {
      return resolveHarnessAccountEnv(deps.homePath, harness, memberId);
    },
    async choices(harness) {
      const pool = await deps.pool();
      if (!pool) return [];
      return (await pool.get(harness)).members.filter((member) => member.enabled)
        .map((member) => ({ memberId: member.id, label: member.label, kind: member.kind }));
    },
  };
}

/** One product event per new decision (spec 2792 LC-23); analytics never fails a switch. */
function captureDecision(
  capture: ((event: string, properties: Record<string, string | number | boolean>) => void) | undefined,
  signal: HarnessLimitSignal,
  event: AccountSwitchEvent,
  toKind: string | null,
): void {
  if (!capture) return;
  try {
    if (event.outcome === "exhausted") {
      capture("ai_account_exhausted", { harness: signal.harness, window: signal.window, in_pool: signal.memberId !== null });
    } else {
      capture("ai_account_limit_paused", { harness: signal.harness, window: signal.window, outcome: event.outcome, to_kind: toKind ?? "none" });
    }
  } catch (error: unknown) {
    console.warn("[ai-accounts] analytics capture failed", error instanceof Error ? error.name : typeof error);
  }
}

const EventParam = z.strictObject({ eventId: z.uuid() });

export function createSwitchRoutes(options: {
  events: () => Promise<SwitchEventRepository | null>;
  getResumeOffer?: AccountSwitchPort["getResumeOffer"];
  resumeExecutor?: () => ((request: AccountResumeRequest) => Promise<boolean>) | undefined;
  runtimeOwnerId?: string;
  getOwnerId(c: Context): string | null;
  /** WS-2 feature gate (D25); falls back to MATRIX_FLAGS when absent. */
  flagOn?: FlagReader;
  env?: NodeJS.ProcessEnv;
  now?: () => Date;
}) {
  const now = options.now ?? (() => new Date());
  const routes = new Hono();
  routes.use("/api/ai/accounts/switches*", async (c, next) => {
    c.header("Cache-Control", "no-store");
    if (!await lifecycleFlagOn(options.flagOn, options.env, "studio_v2_lifecycle")) return c.json({ error: "unavailable" }, 503);
    const owner = options.getOwnerId(c);
    if (!owner) return c.json({ error: "unauthorized" }, 401);
    if (!options.runtimeOwnerId || owner !== options.runtimeOwnerId) return c.json({ error: "forbidden" }, 403);
    await next();
  });
  routes.get("/api/ai/accounts/switches", async (c) => {
    const events = await options.events();
    if (!events) return c.json({ error: "unavailable" }, 503);
    const recent = await events.recent(20);
    if (c.req.header("accept") === RUN_POLICY_MEDIA_TYPE) {
      const available = Boolean(options.getResumeOffer && options.resumeExecutor?.());
      return c.json({ events: recent.map((event) => ({ ...event, resumeAvailable: available })) });
    }
    return c.json({ events: recent.map(({ window, fromLabel, resumedAt, ...legacy }) => legacy) });
  });
  routes.post("/api/ai/accounts/switches/:eventId/resume", bodyLimit({ maxSize: 1024, onError: (c) => c.json({ error: "invalid_request" }, 413) }), async (c) => {
    const param = EventParam.safeParse(c.req.param());
    if (!param.success) return c.json({ error: "invalid_request" }, 400);
    const body = await c.req.json().catch((error: unknown) => {
      if (error instanceof SyntaxError) return null;
      throw error;
    });
    if (!z.strictObject({}).safeParse(body).success) return c.json({ error: "invalid_request" }, 400);
    const events = await options.events();
    if (!events) return c.json({ error: "unavailable" }, 503);
    const { eventId } = param.data;
    const existing = await events.currentOffer(eventId);
    if (!existing) return c.json({ error: "offer_unavailable" }, 409);
    if (existing.resumedAt) return c.json({ resumed: true });
    const execute = options.resumeExecutor?.();
    if (!execute || !options.getResumeOffer) return c.json({ error: "unavailable" }, 503);
    const offer = await options.getResumeOffer(eventId);
    if (!offer || !await execute(offer)) {
      // Another caller may have committed the same resume since our initial read.
      if ((await events.currentOffer(eventId))?.resumedAt) return c.json({ resumed: true });
      return c.json({ error: "offer_unavailable" }, 409);
    }
    await events.recordResume(eventId, now());
    return c.json({ resumed: true });
  });
  routes.post("/api/ai/accounts/switches/:eventId/undo", bodyLimit({ maxSize: 1024, onError: (c) => c.json({ error: "invalid_request" }, 413) }), async (c) => {
    const param = EventParam.safeParse(c.req.param());
    if (!param.success) return c.json({ error: "invalid_request" }, 400);
    const events = await options.events();
    if (!events) return c.json({ error: "unavailable" }, 503);
    const undone = await events.undo(param.data.eventId, now());
    return undone ? c.json(undone) : c.json({ error: "not_found" }, 404);
  });
  return routes;
}
