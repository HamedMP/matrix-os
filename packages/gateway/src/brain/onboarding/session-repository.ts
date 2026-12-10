import { noBrainAnalytics, type BrainAnalytics } from "../analytics.js";
import { sql, type Kysely } from "kysely";
import {
  BRAIN_ONBOARDING_STAGES, BrainNotedChipSchema, BrainOnboardingTurnSchema,
  type BrainNotedChip, type BrainOnboardingStage, type BrainOnboardingState,
} from "@matrix-os/contracts/brain";
import { z } from "zod/v4";
import type { BrainDatabase } from "../database.js";
import { BrainError } from "../errors.js";
import type { BrainAnswerPort } from "../ask/service.js";
import { awaitBrainOperation } from "../abort.js";
import { extractNoted, nextQuestion, NOTED_BY_LOCAL_RULES, type BrainNotedBy } from "./noted-extractor.js";

const EDITABLE_STAGES: readonly BrainOnboardingStage[] = ["hello", "life", "sources", "analysing", "learned"];
const SESSION_TTL_MS = 14 * 24 * 60 * 60_000;
const TRANSCRIPT_MAX = 40;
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
  constructor(
    private readonly db: Kysely<BrainDatabase>,
    private readonly answer: BrainAnswerPort | null,
    private readonly now: () => Date = () => new Date(),
    private readonly analytics: BrainAnalytics = noBrainAnalytics,
  ) {}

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
    const notedBy: BrainNotedBy = route?.available && !route.freeOnboarding
      ? { kind: "model", label: route.label.slice(0, 120) } : NOTED_BY_LOCAL_RULES;
    const transcript = [{ role: "matrix", text: HELLO, at: this.now().toISOString() }];
    await sql`INSERT INTO brain_onboarding_sessions (owner_id, stage, noted_by, transcript, expires_at)
      VALUES (${ownerId}, 'hello', ${JSON.stringify(notedBy)}::jsonb, ${JSON.stringify(transcript)}::jsonb, ${new Date(this.now().getTime() + SESSION_TTL_MS)})
      ON CONFLICT (owner_id) WHERE status = 'active' DO NOTHING`.execute(this.db);
    const started = await this.get(ownerId);
    if (!started) throw new BrainError("unavailable");
    return started;
  }

  private async write(
    ownerId: string, sessionId: string, baseRevision: number,
    patch: { stage?: BrainOnboardingStage; noted?: BrainNotedChip[]; notedBy?: BrainNotedBy; transcript?: unknown[]; status?: "completed" },
    db: Kysely<BrainDatabase> = this.db, fromStages?: readonly BrainOnboardingStage[],
  ): Promise<BrainOnboardingState> {
    let update = db.updateTable("brain_onboarding_sessions")
      .set({
        ...(patch.stage ? { stage: patch.stage } : {}),
        ...(patch.noted ? { noted: JSON.stringify(patch.noted) } : {}),
        ...(patch.notedBy ? { noted_by: JSON.stringify(patch.notedBy) } : {}),
        ...(patch.transcript ? { transcript: JSON.stringify(patch.transcript) } : {}),
        ...(patch.status ? { status: patch.status } : {}),
        revision: sql`revision + 1`,
      })
      // Expiry is enforced in the write itself, so a tab left open past the limit cannot save or finish.
      .where("owner_id", "=", ownerId).where("id", "=", sessionId).where("status", "=", "active").where("revision", "=", baseRevision)
      .where("expires_at", ">", this.now());
    if (fromStages) update = update.where("stage", "in", fromStages);
    const row = await update.returningAll().executeTakeFirst();
    if (!row) {
      if (db === this.db) throw new BrainOnboardingConflict(await this.get(ownerId));
      // Use the caller's connection when confirmation runs in a transaction.
      const current = await db.selectFrom("brain_onboarding_sessions").selectAll()
        .where("owner_id", "=", ownerId).where("status", "=", "active").where("expires_at", ">", this.now()).executeTakeFirst();
      throw new BrainOnboardingConflict(current ? toState(current as unknown as Record<string, unknown>) : null);
    }
    return toState(row as unknown as Record<string, unknown>);
  }

  confirmLearned(ownerId: string, sessionId: string, baseRevision: number, db = this.db): Promise<BrainOnboardingState> {
    return this.write(ownerId, sessionId, baseRevision, { stage: "suggestions" }, db, ["learned"]);
  }

  reportStage(session: BrainOnboardingState): void {
    this.analytics("brain_onboarding_stage", { stage: session.stage, noted: session.noted.length });
  }

  private async active(ownerId: string): Promise<BrainOnboardingState> {
    const state = await this.get(ownerId);
    if (!state) throw new BrainError("not_found");
    return state;
  }

  /** One typed or transcribed turn: Noted chips from it, then Matrix's next question. */
  async answerTurn(ownerId: string, sessionId: string, baseRevision: number, text: string): Promise<BrainOnboardingState> {
    const state = await this.active(ownerId);
    if (state.id !== sessionId || state.revision !== baseRevision || !EDITABLE_STAGES.includes(state.stage)) {
      throw new BrainOnboardingConflict(state);
    }
    const { chips, by } = await extractNoted(text, this.answer, AbortSignal.timeout(15_000));
    const seen = new Set(state.noted.map((chip) => `${chip.kind}:${chip.label.toLowerCase()}`));
    const noted = [...state.noted, ...chips.filter((chip) => !seen.has(`${chip.kind}:${chip.label.toLowerCase()}`))].slice(0, 50);
    const at = this.now().toISOString();
    const transcript = [...state.transcript, { role: "person", text, at }, { role: "matrix", text: nextQuestion(noted), at }].slice(-TRANSCRIPT_MAX);
    return this.write(ownerId, sessionId, baseRevision,
      { noted, notedBy: by, transcript, ...(state.stage === "hello" ? { stage: "life" as const } : {}) },
      this.db, EDITABLE_STAGES);
  }

  async updateNoted(ownerId: string, sessionId: string, baseRevision: number, noted: BrainNotedChip[]): Promise<BrainOnboardingState> {
    return this.write(ownerId, sessionId, baseRevision, { noted }, this.db, EDITABLE_STAGES);
  }

  /** Moves to a stage (done is final and goes through `complete`); `db` lets a caller include the move in its own transaction. */
  async advance(ownerId: string, sessionId: string, baseRevision: number, stage: BrainOnboardingStage, db: Kysely<BrainDatabase> = this.db): Promise<BrainOnboardingState> {
    if (stage === "done" || !BRAIN_ONBOARDING_STAGES.includes(stage)) throw new BrainError("invalid");
    const session = await this.write(ownerId, sessionId, baseRevision, { stage }, db);
    this.reportStage(session);
    return session;
  }

  async complete(ownerId: string, sessionId: string, baseRevision: number): Promise<BrainOnboardingState> {
    const session = await this.write(ownerId, sessionId, baseRevision, { stage: "done", status: "completed" });
    this.analytics("brain_onboarding_stage", { stage: "done", noted: session.noted.length });
    return session;
  }
}
