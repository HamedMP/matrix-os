import { noBrainAnalytics, type BrainAnalytics } from "../analytics.js";
import { sql, type Kysely } from "kysely";
import {
  BRAIN_ONBOARDING_COMPLETE_FROM, BRAIN_ONBOARDING_MOVES_INTO, BRAIN_ONBOARDING_REVIEWED_MAX, BRAIN_ONBOARDING_STAGES, BrainNotedChipSchema, BrainOnboardingTurnSchema,
  type BrainNotedChip, type BrainOnboardingStage, type BrainOnboardingState,
} from "@matrix-os/contracts/brain";
import { z } from "zod/v4";
import type { BrainEventBus } from "../events.js";
import type { BrainDatabase } from "../database.js";
import { BrainError } from "../errors.js";
import { awaitBrainOperation } from "../abort.js";
import type { FreeOnboardingAllowance } from "../ports.js";
import type { BrainAnswerPort } from "../ask/service.js";
import { extractNoted, nextQuestion, NOTED_BY_LOCAL_RULES, type BrainNotedBy } from "./noted-extractor.js";

const EDITABLE_STAGES: readonly BrainOnboardingStage[] = ["hello", "life", "sources", "analysing", "learned"];
const SESSION_TTL_MS = 14 * 24 * 60 * 60_000;
const TRANSCRIPT_MAX = 40;
const MODEL_TURN_TIMEOUT_MS = 15_000;
const ALLOWANCE_TIMEOUT_MS = 1_000;
/** Sessions with a turn in flight (one gateway serves one owner; this is a hard bound, not a target). */
const TURNS_MAX = 1_000;
/** Longer than any turn can run (model timeout plus the write): past this a slot counts as abandoned. */
const TURN_STALE_MS = 60_000;
const HELLO = "Hi, I'm Matrix. Tell me a little about your life — the people, places and things that matter — and I'll set up your Brain around it.";

export class BrainOnboardingConflict extends BrainError {
  constructor(readonly current: BrainOnboardingState | null) {
    super("conflict");
  }
}

function toState(row: Record<string, unknown>): BrainOnboardingState {
  return {
    id: String(row.id), stage: row.stage as BrainOnboardingStage, revision: Number(row.revision),
    noted: z.array(BrainNotedChipSchema).parse(row.noted),
    transcript: z.array(BrainOnboardingTurnSchema).parse(row.transcript),
    notedBy: row.noted_by as BrainOnboardingState["notedBy"],
    startedAt: new Date(row.started_at as string).toISOString(), expiresAt: new Date(row.expires_at as string).toISOString(),
  };
}

/**
 * Her onboarding session: one active per owner (partial unique index), every write revision-checked
 * in the UPDATE itself, resumable at its stage after reload or crash (O-8). Model calls run before
 * the write, never inside a transaction.
 */
export class BrainOnboardingService {
  /**
   * Turn admission: session id → when its in-flight turn started. One turn per session may be
   * between its revision check and its write (the model call sits there), so parallel answers at
   * the same revision cannot each call the model. Entries leave in `finally`; the map is capped,
   * and an entry older than any turn can run (a turn that never settled) is swept before the cap applies.
   */
  private readonly turns = new Map<string, number>();

  constructor(
    private readonly db: Kysely<BrainDatabase>,
    private readonly answer: BrainAnswerPort | null,
    private readonly now: () => Date = () => new Date(),
    private readonly analytics: BrainAnalytics = noBrainAnalytics,
    private readonly allowance?: FreeOnboardingAllowance,
    private readonly events?: Pick<BrainEventBus, "appendCommitted">,
  ) {}

  async reportStage(ownerId: string, session: BrainOnboardingState, { trackAnalytics = false } = {}): Promise<BrainOnboardingState> {
    if (trackAnalytics) this.analytics("brain_onboarding_stage", { stage: session.stage, noted: session.noted.length });
    await this.events?.appendCommitted(ownerId, {
      type: "brain.onboarding.stage",
      payload: { sessionId: session.id, stage: session.stage, revision: session.revision },
    });
    return session;
  }

  /** Claims the session's turn slot, or returns false when a turn is already in flight. Synchronous. */
  private admitTurn(sessionId: string): boolean {
    const at = this.now().getTime();
    const started = this.turns.get(sessionId);
    if (started !== undefined && at - started < TURN_STALE_MS) return false;
    if (started === undefined && this.turns.size >= TURNS_MAX) {
      for (const [id, since] of this.turns) if (at - since >= TURN_STALE_MS) this.turns.delete(id);
      if (this.turns.size >= TURNS_MAX) throw new BrainError("capacity");
    }
    this.turns.set(sessionId, at);
    return true;
  }

  async get(ownerId: string): Promise<BrainOnboardingState | null> {
    await this.db.updateTable("brain_onboarding_sessions").set({ status: "expired" })
      .where("owner_id", "=", ownerId).where("status", "=", "active").where("expires_at", "<", this.now()).execute();
    const row = await this.db.selectFrom("brain_onboarding_sessions").selectAll()
      .where("owner_id", "=", ownerId).where("status", "=", "active").executeTakeFirst();
    return row ? toState(row as unknown as Record<string, unknown>) : null;
  }

  /** The active session, else the most recent completed one (for the C8 summary after completion). */
  async latest(ownerId: string): Promise<BrainOnboardingState | null> {
    const active = await this.get(ownerId);
    if (active) return active;
    const row = await this.db.selectFrom("brain_onboarding_sessions").selectAll()
      .where("owner_id", "=", ownerId).where("status", "=", "completed").orderBy("started_at", "desc").limit(1).executeTakeFirst();
    return row ? toState(row as unknown as Record<string, unknown>) : null;
  }

  /** Idempotent: returns the active session or starts one (concurrent starts land on the same row). */
  async start(ownerId: string): Promise<BrainOnboardingState> {
    const existing = await this.get(ownerId);
    if (existing) return existing;
    const answer = this.answer;
    const signal = AbortSignal.timeout(5_000);
    const route = answer ? await awaitBrainOperation(signal, () => answer.describe(signal)).catch((error: unknown) => {
      console.warn("[brain] onboarding route check failed:", error instanceof Error ? error.name : typeof error);
      return null;
    }) : null;
    // Before the first turn this is the route a turn would use now; every turn then records what it really used.
    const notedBy: BrainNotedBy = route?.available && (!route.freeOnboarding || this.allowance)
      ? { kind: "model", label: route.label.slice(0, 120) } : NOTED_BY_LOCAL_RULES;
    const transcript = [{ role: "matrix", text: HELLO, at: this.now().toISOString() }];
    const inserted = await sql<Record<string, unknown>>`INSERT INTO brain_onboarding_sessions (owner_id, stage, noted_by, transcript, expires_at)
      VALUES (${ownerId}, 'hello', ${JSON.stringify(notedBy)}::jsonb, ${JSON.stringify(transcript)}::jsonb, ${new Date(this.now().getTime() + SESSION_TTL_MS)})
      ON CONFLICT (owner_id) WHERE status = 'active' DO NOTHING RETURNING *`.execute(this.db);
    if (inserted.rows[0]) return this.reportStage(ownerId, toState(inserted.rows[0]));
    const started = await this.get(ownerId);
    if (!started) throw new BrainError("unavailable");
    return started;
  }

  /**
   * `db` lets a caller include the write in its own transaction; `fromStages` makes the write apply
   * only while the session is at one of those stages (checked in the UPDATE, like the revision and expiry).
   */
  private async write(
    ownerId: string, sessionId: string, baseRevision: number,
    patch: { stage?: BrainOnboardingStage; noted?: BrainNotedChip[]; transcript?: unknown[]; status?: "completed"; notedBy?: BrainNotedBy; snapshotPeople?: boolean },
    db: Kysely<BrainDatabase> = this.db, fromStages?: readonly BrainOnboardingStage[],
  ): Promise<BrainOnboardingState> {
    if (fromStages && fromStages.length === 0) throw new BrainOnboardingConflict(await this.get(ownerId));
    let update = db.updateTable("brain_onboarding_sessions")
      .set({
        ...(patch.stage ? { stage: patch.stage } : {}),
        ...(patch.noted ? { noted: JSON.stringify(patch.noted) } : {}),
        ...(patch.notedBy ? { noted_by: JSON.stringify(patch.notedBy) } : {}),
        ...(patch.transcript ? { transcript: JSON.stringify(patch.transcript) } : {}),
        ...(patch.status ? { status: patch.status } : {}),
        ...(patch.snapshotPeople ? { confirmed_people: sql`jsonb_path_query_array(noted, '$[*] ? (@.kind == "person")')` } : {}),
        revision: sql`revision + 1`,
      })
      // Expiry is enforced in the write itself, so a tab left open past the limit cannot save or finish.
      .where("owner_id", "=", ownerId).where("id", "=", sessionId).where("status", "=", "active").where("revision", "=", baseRevision)
      .where("expires_at", ">", this.now());
    if (fromStages) update = update.where("stage", "in", fromStages);
    const row = await update.returningAll().executeTakeFirst();
    if (!row) {
      // Inside a caller's transaction the current session is read on that connection (read only).
      const current = await db.selectFrom("brain_onboarding_sessions").selectAll()
        .where("owner_id", "=", ownerId).where("status", "=", "active").where("expires_at", ">", this.now()).executeTakeFirst();
      throw new BrainOnboardingConflict(current ? toState(current as unknown as Record<string, unknown>) : null);
    }
    return toState(row as unknown as Record<string, unknown>);
  }

  /**
   * C5 "Looks right": moves `learned` → `suggestions`. The revision, the stage and the expiry are all
   * checked in the UPDATE, so a stale tab or a session at another stage changes nothing (409). `db`
   * lets the caller commit this move together with the confirmations it stands for.
   */
  async confirmLearned(ownerId: string, sessionId: string, baseRevision: number, db: Kysely<BrainDatabase> = this.db): Promise<BrainOnboardingState> {
    return this.write(ownerId, sessionId, baseRevision, { stage: "suggestions", snapshotPeople: true }, db, ["learned"]);
  }

  async confirmedPeople(ownerId: string, session: BrainOnboardingState): Promise<BrainNotedChip[]> {
    const row = await this.db.selectFrom("brain_onboarding_sessions").select("confirmed_people")
      .where("owner_id", "=", ownerId).where("id", "=", session.id).where("revision", "=", session.revision).executeTakeFirst();
    if (!row?.confirmed_people) throw new BrainOnboardingConflict(await this.latest(ownerId));
    return z.array(BrainNotedChipSchema).parse(row.confirmed_people);
  }

  async snapshotEntityPeople(db: Kysely<BrainDatabase>, ownerId: string, session: BrainOnboardingState, ids: string[]): Promise<void> {
    await db.updateTable("brain_onboarding_sessions").set({ confirmed_entity_people: JSON.stringify(ids) })
      .where("owner_id", "=", ownerId).where("id", "=", session.id).where("revision", "=", session.revision)
      .returning("id").executeTakeFirstOrThrow();
  }

  async confirmedEntityPeople(ownerId: string, session: BrainOnboardingState): Promise<string[]> {
    const row = await this.db.selectFrom("brain_onboarding_sessions").select("confirmed_entity_people")
      .where("owner_id", "=", ownerId).where("id", "=", session.id).where("revision", "=", session.revision).executeTakeFirst();
    if (!row) throw new BrainOnboardingConflict(await this.latest(ownerId));
    return z.array(z.uuid()).max(BRAIN_ONBOARDING_REVIEWED_MAX).parse(row.confirmed_entity_people);
  }

  /** One typed or transcribed turn: Noted chips from it, then Matrix's next question. */
  async answerTurn(ownerId: string, sessionId: string, baseRevision: number, text: string): Promise<BrainOnboardingState> {
    const state = await this.latest(ownerId);
    if (!state) throw new BrainError("not_found");
    if (state.id !== sessionId || state.revision !== baseRevision || !EDITABLE_STAGES.includes(state.stage)) {
      throw new BrainOnboardingConflict(state);
    }
    // Admitted before the model is called: a concurrent turn for this session answers 409 here.
    if (!this.admitTurn(sessionId)) throw new BrainOnboardingConflict(state);
    const admittedAt = this.turns.get(sessionId);
    try {
      const allowance = this.allowance;
      const turnId = `${sessionId}:${baseRevision}`;
      const signal = AbortSignal.timeout(MODEL_TURN_TIMEOUT_MS);
      let reserved = false;
      const release = async () => {
        try {
          await awaitBrainOperation(AbortSignal.timeout(ALLOWANCE_TIMEOUT_MS), () => allowance!.release(ownerId, turnId));
        } catch (error: unknown) {
          console.warn("[brain] onboarding allowance release failed:", error instanceof Error ? error.name : typeof error);
        }
      };
      const { chips, by } = await extractNoted(text, this.answer, signal, async () => {
        if (!allowance) return false;
        const deadline = AbortSignal.any([signal, AbortSignal.timeout(ALLOWANCE_TIMEOUT_MS)]);
        return await awaitBrainOperation(deadline, async () => {
          const outcome = await allowance.reserve(ownerId, turnId);
          if (outcome !== "ok") return false;
          if (deadline.aborted) { await release(); return false; }
          reserved = true;
          return true;
        });
      });
      if (reserved && by.kind === "local_rules") await release();
      const seen = new Set(state.noted.map((chip) => `${chip.kind}:${chip.label.toLowerCase()}`));
      const noted = [...state.noted, ...chips.filter((chip) => !seen.has(`${chip.kind}:${chip.label.toLowerCase()}`))].slice(0, 50);
      const at = this.now().toISOString();
      const transcript = [...state.transcript, { role: "person", text, at }, { role: "matrix", text: nextQuestion(noted), at }].slice(-TRANSCRIPT_MAX);
      // `notedBy` is what made this turn's chips (the model route, or the rules on this computer).
      const updated = await this.write(ownerId, sessionId, baseRevision, { noted, transcript, notedBy: by, ...(state.stage === "hello" ? { stage: "life" as const } : {}) }, this.db, EDITABLE_STAGES);
      return state.stage === updated.stage ? updated : await this.reportStage(ownerId, updated);
    } finally {
      // Only this turn's own slot: a slot re-claimed after going stale belongs to a newer turn.
      if (this.turns.get(sessionId) === admittedAt) this.turns.delete(sessionId);
    }
  }

  async updateNoted(ownerId: string, sessionId: string, baseRevision: number, noted: BrainNotedChip[]): Promise<BrainOnboardingState> {
    return this.write(ownerId, sessionId, baseRevision, { noted }, this.db, EDITABLE_STAGES);
  }

  /**
   * Moves to a stage, only from a stage the flow allows (checked in the UPDATE with the revision):
   * a jump changes nothing and answers 409 with the current session. Done is final and goes through
   * `complete`; leaving C5 for suggestions goes through `confirmLearned`.
   */
  async advance(ownerId: string, sessionId: string, baseRevision: number, stage: BrainOnboardingStage): Promise<BrainOnboardingState> {
    if (stage === "done" || !BRAIN_ONBOARDING_STAGES.includes(stage)) throw new BrainError("invalid");
    const session = await this.write(ownerId, sessionId, baseRevision, { stage }, this.db, BRAIN_ONBOARDING_MOVES_INTO[stage]);
    return this.reportStage(ownerId, session, { trackAnalytics: true });
  }

  /** Finishes the session, only after C5 was confirmed (from suggestions or hatch). */
  async complete(ownerId: string, sessionId: string, baseRevision: number): Promise<BrainOnboardingState> {
    const session = await this.write(ownerId, sessionId, baseRevision, { stage: "done", status: "completed" }, this.db, BRAIN_ONBOARDING_COMPLETE_FROM);
    return this.reportStage(ownerId, session, { trackAnalytics: true });
  }
}
