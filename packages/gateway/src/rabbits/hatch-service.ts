import { createHash } from "node:crypto";
import { sql } from "kysely";
import {
  DEFAULT_RABBIT_SLIDERS, RABBIT_DEFAULT_BUDGET_MICRO_USD, MATRIX_RABBIT_ID, compileRabbitInstructions, lookFromSeed,
  type HatchCommitResponse, type HatchDraftPayload,
} from "@matrix-os/contracts/rabbits";
import { RabbitError } from "./errors.js";
import type { HatchDraftRepository } from "./drafts.js";
import { pickRabbitName } from "./name-picker.js";
import type { RabbitService } from "./service.js";

/**
 * Creates the bot behind a rabbit. Production uses the managed-custom
 * instantiation (bot_operations reserve → file_created → active, idempotent on
 * clientRequestId); tests use the real ChatAgentStore.
 */
/** A hatcher refusal confirmed before any agent was created (capacity, invalid request, no instantiation service). */
export class RabbitHatchRefusedError extends RabbitError {}

export interface RabbitHatcher {
  create(ownerId: string, input: { clientRequestId: string; name: string; description: string; instructions: string }):
    Promise<{ agentId: string; operation: "created" | "replayed" }>;
}

/** FR-11: the hatch commit. Idempotent on clientRequestId; a retry after any crash finishes the same rabbit. */
export class RabbitHatchService {
  constructor(private readonly options: {
    drafts: HatchDraftRepository;
    rabbits: RabbitService;
    hatcher: RabbitHatcher;
    db: import("kysely").Kysely<unknown>;
    lockOwner: (trx: import("kysely").Transaction<unknown>, ownerId: string) => Promise<void>;
    now?: () => Date;
  }) {}

  async hatch(ownerId: string, draftId: string, request: { baseRevision: number; clientRequestId: string },
    caller: { ownerSession: boolean } = { ownerSession: false }): Promise<HatchCommitResponse> {
    const draft = await this.options.drafts.get(ownerId, draftId);
    if (!draft) throw new RabbitError("not_found");
    if (draft.hatchedRabbitId) {
      if (draft.hatchRequestId === request.clientRequestId) return { rabbitId: draft.hatchedRabbitId, draftId, operation: "replayed" };
      throw new RabbitError("conflict");
    }
    const payload: HatchDraftPayload = draft.payload;
    if (!payload.purpose?.trim()) throw new RabbitError("invalid_request");
    await this.options.rabbits.reconcile(ownerId, true);
    // Pick and claim under the owner lock: names of live rabbits and of drafts other hatches have claimed are taken,
    // so two concurrent hatches never get the same default name.
    const claim = await this.options.db.transaction().execute(async (trx) => {
      await this.options.lockOwner(trx, ownerId);
      const live = await this.options.rabbits.liveAgents(ownerId);
      const taken = new Set([...live.values()].map((agent) => agent.name));
      for (const name of await this.options.drafts.claimedNames(trx, ownerId, draftId)) taken.add(name);
      const picked = draft.hatchRequestId === request.clientRequestId && payload.name ? payload.name : pickRabbitName(payload.name ?? undefined, taken);
      return this.options.drafts.claim(ownerId, draftId, request.baseRevision, request.clientRequestId, picked, trx);
    });
    if (claim.kind !== "claimed") throw new RabbitError("conflict");
    const name = claim.name;
    const career = payload.career?.trim() || "Assistant";
    const instructions = compileRabbitInstructions({
      name, career, purpose: payload.purpose, aspirations: payload.aspirations ?? [], traitChips: payload.traitChips ?? [],
      sliders: payload.sliders ?? DEFAULT_RABBIT_SLIDERS,
    });
    // Network/file work stays outside every transaction (lock order rule).
    let created: Awaited<ReturnType<RabbitHatcher["create"]>>;
    try {
      created = await this.options.hatcher.create(ownerId, {
        clientRequestId: request.clientRequestId, name, description: payload.purpose.slice(0, 400), instructions,
      });
    } catch (error: unknown) {
      // Only a refusal confirmed before any agent was created frees the draft; otherwise the claim (and its saved name)
      // stays, so a retry with the same request finishes the same rabbit instead of making a second one.
      if (error instanceof RabbitHatchRefusedError) await this.options.drafts.release(ownerId, draftId, request.clientRequestId);
      throw error;
    }
    if (created.agentId === MATRIX_RABBIT_ID) throw new RabbitError("unavailable");
    await this.options.rabbits.reconcile(ownerId, true);

    // Only the owner's own session chooses how far the rabbit may act and spend; any other caller gets the defaults.
    const autonomy = caller.ownerSession ? payload.autonomy ?? "ask_risky" : "ask_risky";
    const dailyBudgetMicroUsd = caller.ownerSession && payload.dailyBudgetMicroUsd !== undefined ? payload.dailyBudgetMicroUsd : RABBIT_DEFAULT_BUDGET_MICRO_USD;
    // Like autonomy, only the owner's own session gives the rabbit a work identity.
    const workIdentity = caller.ownerSession ? payload.workIdentity ?? null : null;
    // One transaction: the draft is recorded as hatched only together with its settings on the rabbit's live profile.
    const won = await this.options.db.transaction().execute(async (trx) => {
      await this.options.lockOwner(trx, ownerId);
      if (!await this.options.drafts.markHatched(trx, ownerId, draftId, request.baseRevision, created.agentId, request.clientRequestId)) return false;
      const saved = await sql`
        UPDATE rabbit_profiles SET career = ${career}, purpose = ${payload.purpose!.trim()},
          role = ${payload.role ?? null}, work_identity = ${workIdentity === null ? null : JSON.stringify(workIdentity)}::jsonb,
          aspirations = ${JSON.stringify(payload.aspirations ?? [])}::jsonb, trait_chips = ${payload.traitChips ?? []}::text[],
          sliders = ${JSON.stringify(payload.sliders ?? DEFAULT_RABBIT_SLIDERS)}::jsonb,
          look = ${JSON.stringify(payload.look ?? lookFromSeed(created.agentId))}::jsonb,
          autonomy = ${autonomy}, daily_budget_micro_usd = ${dailyBudgetMicroUsd},
          home_computer_id = ${payload.homeComputerId ?? null}, home_dedicated = ${payload.homeDedicated ?? false},
          voice_id = ${payload.voiceId ?? null},
          skill_areas = ${payload.skillAreas ?? []}::text[],
          template_ref = ${JSON.stringify({ draftId, source: draft.source })}::jsonb,
          -- The hatched instructions are exactly this character block: record it as the system's own (P0 identity).
          character_block_hashes = ARRAY[${createHash("sha256").update(instructions).digest("hex")}]::text[],
          revision = revision + 1, updated_at = ${(this.options.now?.() ?? new Date()).toISOString()}
        WHERE owner_id = ${ownerId} AND rabbit_id = ${created.agentId} AND archived_at IS NULL
        RETURNING rabbit_id`.execute(trx);
      // The bot is visible from the moment it is created, so it can be retired before this point. With no live
      // profile to take the settings, throwing rolls markHatched back: the draft stays claimed by this request with
      // everything it holds, and the same request finishes the rabbit once the owner restores it.
      if (saved.rows.length !== 1) throw new RabbitError("conflict");
      return true;
    });
    if (!won) {
      const after = await this.options.drafts.get(ownerId, draftId);
      if (after?.hatchedRabbitId === created.agentId) return { rabbitId: created.agentId, draftId, operation: "replayed" };
      throw new RabbitError("conflict");
    }
    return { rabbitId: created.agentId, draftId, operation: created.operation };
  }
}
