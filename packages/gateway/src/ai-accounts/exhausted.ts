import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { sql, type Kysely } from "kysely";
import { z } from "zod/v4";
import {
  ExhaustedChoiceRequestSchema,
  ExhaustedPromptSchema,
  type AccountSwitchEvent,
  type ExhaustedPrompt,
  type NoAccountsChoiceId,
} from "@matrix-os/contracts/ai-accounts";
import { lifecycleFlagOn, type FlagReader } from "../lifecycle/gate.js";
import { isPassiveTerminalLimit, passiveTerminalEvent, TERMINAL_SESSION_PATTERN } from "./passive-terminal-limit.js";

/**
 * Every pool account is out (spec 2792 LC-19, E5, Figma 5.6b). One prompt row
 * per session (primary key on session_ref) is the source of truth, so the
 * owner is asked once per session however many limits follow. The first
 * answer wins (`WHERE choice IS NULL` in the write). "wait" is resumed by a
 * once-a-minute sweep over due rows, so it survives restarts and needs no
 * in-memory timers; a row is marked resumed only after WS-4 accepts it.
 * Rows are kept 90 days or 10,000 rows.
 */
const RETAIN_DAYS = 90;
const RETAIN_ROWS = 10_000;
export const RESET_SWEEP_MS = 60_000;
const SWEEP_BATCH = 32;

/** WS-4's session control (interface gap, decision D20): continue a paused session. */
export interface SessionControlPort {
  /** Launch a fresh run once for the verified offer. The source remains paused. */
  resumeOnAccount?(request: import("@matrix-os/contracts/ai-accounts").AccountResumeRequest): Promise<boolean>;
  continueSession(sessionRef: string, reason: "account_reset" | "handoff" | "credit"): Promise<boolean>;
}

interface PromptRow {
  session_ref: string; event_id: string; harness: string; resets_at: Date | string | null;
  created_at: Date | string; choice: string | null;
}

const iso = (value: Date | string | null) => (value === null ? null : new Date(value).toISOString());

// Old gateways could turn a screen observation into a prompt, even without a verified source account or model.
const switchEventForPrompt = sql`SELECT 1 FROM ai_account_switch_events e
  WHERE e.id = ai_account_exhausted_prompts.event_id AND e.session_ref = ai_account_exhausted_prompts.session_ref`;
const unverifiedTerminalPrompt = sql<boolean>`ai_account_exhausted_prompts.session_ref LIKE ${TERMINAL_SESSION_PATTERN}
  AND NOT EXISTS (${switchEventForPrompt} AND NOT (${passiveTerminalEvent}))`;
const eligiblePrompt = sql<boolean>`NOT (${unverifiedTerminalPrompt})`;

export class ExhaustedPromptRepository {
  constructor(readonly db: Kysely<any>) {}

  async bootstrap(): Promise<void> {
    await sql`
      CREATE TABLE IF NOT EXISTS ai_account_exhausted_prompts (
        session_ref TEXT PRIMARY KEY,
        event_id UUID NOT NULL UNIQUE,
        harness TEXT NOT NULL,
        resets_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL,
        choice TEXT CHECK (choice IN ('wait', 'handoff', 'credit', 'keep_paused')),
        chosen_at TIMESTAMPTZ,
        resumed_at TIMESTAMPTZ
      )`.execute(this.db);
    await sql`CREATE INDEX IF NOT EXISTS ai_account_exhausted_due ON ai_account_exhausted_prompts (resets_at) WHERE choice = 'wait' AND resumed_at IS NULL`.execute(this.db);
  }

  /** Opens the session's prompt once; later exhaustions of the same session return false. */
  async open(event: AccountSwitchEvent): Promise<boolean> {
    if (isPassiveTerminalLimit(event.sessionRef, event.fromMemberId, event.model)) return false;
    const inserted = await sql<{ session_ref: string }>`
      INSERT INTO ai_account_exhausted_prompts (session_ref, event_id, harness, resets_at, created_at)
      VALUES (${event.sessionRef}, ${event.id}, ${event.harness}, ${event.resetsAt}, ${event.decidedAt})
      ON CONFLICT (session_ref) DO UPDATE SET event_id = EXCLUDED.event_id, harness = EXCLUDED.harness,
        resets_at = EXCLUDED.resets_at, created_at = EXCLUDED.created_at, choice = NULL, chosen_at = NULL, resumed_at = NULL
      WHERE EXISTS (${switchEventForPrompt} AND (${passiveTerminalEvent}))
      RETURNING session_ref`.execute(this.db);
    return inserted.rows.length === 1;
  }

  async pending(limit = 20): Promise<Array<{ eventId: string; sessionRef: string; harness: string; resetsAt: string | null; createdAt: string }>> {
    const rows = await this.db.selectFrom("ai_account_exhausted_prompts").selectAll()
      .where("choice", "is", null).where(eligiblePrompt).orderBy("created_at", "desc").limit(limit).execute() as PromptRow[];
    return rows.map((row) => ({ eventId: row.event_id, sessionRef: row.session_ref, harness: row.harness, resetsAt: iso(row.resets_at), createdAt: iso(row.created_at)! }));
  }

  async get(eventId: string): Promise<PromptRow | null> {
    return (await this.db.selectFrom("ai_account_exhausted_prompts").selectAll().where("event_id", "=", eventId)
      .where(eligiblePrompt).executeTakeFirst() as PromptRow | undefined) ?? null;
  }

  /** The first answer wins; a second returns null. */
  async choose(eventId: string, choice: NoAccountsChoiceId, at: Date): Promise<{ sessionRef: string } | null> {
    const row = await this.db.updateTable("ai_account_exhausted_prompts").set({ choice, chosen_at: at })
      .where("event_id", "=", eventId).where("choice", "is", null).where(eligiblePrompt)
      .returning("session_ref").executeTakeFirst() as { session_ref: string } | undefined;
    return row ? { sessionRef: row.session_ref } : null;
  }

  async due(now: Date, limit = SWEEP_BATCH): Promise<string[]> {
    const rows = await this.db.selectFrom("ai_account_exhausted_prompts").select("session_ref")
      .where("choice", "=", "wait").where("resumed_at", "is", null).where("resets_at", "<=", now)
      .where(eligiblePrompt).orderBy("resets_at").limit(limit).execute() as Array<{ session_ref: string }>;
    return rows.map((row) => row.session_ref);
  }

  /** Marks a wait resumed once; false when another sweep got there first. */
  async markResumed(sessionRef: string, at: Date): Promise<boolean> {
    const row = await this.db.updateTable("ai_account_exhausted_prompts").set({ resumed_at: at })
      .where("session_ref", "=", sessionRef).where("resumed_at", "is", null)
      .returning("session_ref").executeTakeFirst();
    return Boolean(row);
  }

  async sweep(now: Date): Promise<void> {
    const cutoff = new Date(now.getTime() - RETAIN_DAYS * 24 * 60 * 60_000);
    await sql`DELETE FROM ai_account_exhausted_prompts WHERE created_at < ${cutoff}`.execute(this.db);
    await sql`
      DELETE FROM ai_account_exhausted_prompts WHERE session_ref IN (
        SELECT session_ref FROM ai_account_exhausted_prompts ORDER BY created_at DESC OFFSET ${RETAIN_ROWS}
      )`.execute(this.db);
  }
}

/** The ways forward on offer now, in 5.6b order. */
export function exhaustedOptions(input: { resetsAt: string | null; creditUsd: number | null }): NoAccountsChoiceId[] {
  return [
    ...(input.resetsAt ? ["wait" as const] : []),
    "handoff" as const,
    ...(input.creditUsd !== null && input.creditUsd > 0 ? ["credit" as const] : []),
    "keep_paused" as const,
  ];
}

/**
 * One pass of the reset watcher: resumes waits whose reset has passed. A row
 * stays waiting while WS-4's port is missing or refuses, and is marked
 * resumed only once (the next pass skips it). Runs at most once a minute.
 */
export async function sweepDueResets(input: {
  prompts: ExhaustedPromptRepository;
  control: () => SessionControlPort | null;
  now: Date;
}): Promise<number> {
  const control = input.control();
  if (!control) return 0;
  let resumed = 0;
  for (const sessionRef of await input.prompts.due(input.now)) {
    try {
      if (!await control.continueSession(sessionRef, "account_reset")) continue;
      if (await input.prompts.markResumed(sessionRef, input.now)) resumed++;
    } catch (error: unknown) {
      console.warn("[ai-accounts] reset resume failed", error instanceof Error ? error.name : typeof error);
    }
  }
  return resumed;
}

const EventParam = z.strictObject({ eventId: z.uuid() });

export function createExhaustedRoutes(options: {
  prompts: () => Promise<ExhaustedPromptRepository | null>;
  runtimeOwnerId: string | null | undefined;
  getOwnerId(c: import("hono").Context): string | null;
  env?: NodeJS.ProcessEnv;
  flagOn?: FlagReader;
  /** WS-16's Matrix AI credit balance; null when unknown, so credit is not offered. */
  creditBalanceUsd?: () => Promise<number | null>;
  control?: () => SessionControlPort | null;
  now?: () => Date;
}): Hono {
  const now = options.now ?? (() => new Date());
  const credit = async () => {
    try {
      return options.creditBalanceUsd ? await options.creditBalanceUsd() : null;
    } catch (error: unknown) {
      console.warn("[ai-accounts] credit state unavailable", error instanceof Error ? error.name : typeof error);
      return null;
    }
  };
  const routes = new Hono();
  routes.use("/api/ai/accounts/exhausted*", async (c, next) => {
    c.header("Cache-Control", "no-store");
    if (!await lifecycleFlagOn(options.flagOn, options.env, "studio_v2_lifecycle")) return c.json({ error: "unavailable" }, 503);
    const owner = options.getOwnerId(c);
    if (!owner) return c.json({ error: "unauthorized" }, 401);
    if (!options.runtimeOwnerId || owner !== options.runtimeOwnerId) return c.json({ error: "forbidden" }, 403);
    await next();
  });
  routes.get("/api/ai/accounts/exhausted", async (c) => {
    const prompts = await options.prompts();
    if (!prompts) return c.json({ error: "unavailable" }, 503);
    const creditUsd = await credit();
    const body: ExhaustedPrompt[] = (await prompts.pending()).map((row) => ExhaustedPromptSchema.parse({
      ...row, options: exhaustedOptions({ resetsAt: row.resetsAt, creditUsd }), choice: null,
    }));
    return c.json({ prompts: body });
  });
  routes.post("/api/ai/accounts/exhausted/:eventId/choice", bodyLimit({ maxSize: 1024, onError: (c) => c.json({ error: "invalid_request" }, 413) }), async (c) => {
    const param = EventParam.safeParse(c.req.param());
    const body = await c.req.json().catch((error: unknown) => {
      console.warn("[ai-accounts] could not parse exhausted choice", error instanceof Error ? error.name : typeof error);
      return null;
    });
    const parsed = ExhaustedChoiceRequestSchema.safeParse(body);
    if (!param.success || !parsed.success) return c.json({ error: "invalid_request" }, 400);
    const prompts = await options.prompts();
    if (!prompts) return c.json({ error: "unavailable" }, 503);
    const row = await prompts.get(param.data.eventId);
    if (!row) return c.json({ error: "not_found" }, 404);
    const offered = exhaustedOptions({ resetsAt: iso(row.resets_at), creditUsd: await credit() });
    if (!offered.includes(parsed.data.choice)) return c.json({ error: "not_offered" }, 409);
    const chosen = await prompts.choose(param.data.eventId, parsed.data.choice, now());
    if (!chosen) return c.json({ error: "already_answered" }, 409);
    const reason = parsed.data.choice === "handoff" || parsed.data.choice === "credit" ? parsed.data.choice : null;
    const control = options.control?.();
    if (reason && control) {
      // After the answer is stored: WS-4 continues the session; a failure leaves it paused, never lost.
      await control.continueSession(chosen.sessionRef, reason).catch((error: unknown) => {
        console.warn("[ai-accounts] continue after exhausted failed", error instanceof Error ? error.name : typeof error);
        return false;
      });
    }
    return c.json({ ok: true, choice: parsed.data.choice });
  });
  return routes;
}
