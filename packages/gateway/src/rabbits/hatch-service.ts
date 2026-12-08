import { createHash } from "node:crypto";
import { sql } from "kysely";
import {
  DEFAULT_RABBIT_SLIDERS, RABBIT_DEFAULT_BUDGET_MICRO_USD, MATRIX_RABBIT_ID, compileRabbitInstructions, lookFromSeed,
  type HatchCommitRequest, type HatchCommitResponse, type HatchDraftPayload, type RabbitGraphRef,
} from "@matrix-os/contracts/rabbits";
import type { ChatAgent } from "@matrix-os/contracts";
import type { Kysely, Transaction } from "kysely";
import { BotInstantiationError, type BotActivationInitializer, type BotReservationAdmission } from "../bots/instantiation.js";
import { RabbitError } from "./errors.js";
import type { HatchDraftRepository } from "./drafts.js";
import { pickRabbitName } from "./name-picker.js";
import { RabbitProfileRepository } from "./profile-repository.js";
import { replaceReportsTo } from "./relationships.js";
import type { RabbitService } from "./service.js";

/**
 * Creates the bot behind a rabbit. Production uses the managed-custom
 * instantiation (bot_operations reserve → file_created → active, idempotent on
 * clientRequestId); tests use the real ChatAgentStore.
 */
/** A hatcher refusal confirmed before any agent was created (capacity, invalid request, no instantiation service). */
export class RabbitHatchRefusedError extends RabbitError {}

/** The two points where a hatch re-reads its draft: when the rabbit is reserved, and when it is activated. */
export interface RabbitHatchSteps {
  /** In the reservation transaction; refuses when this request no longer holds the draft. */
  admitReservation: BotReservationAdmission;
  initialize: BotActivationInitializer;
}

export interface RabbitHatcher {
  create(ownerId: string, input: { draftId: string; clientRequestId: string; name: string; description: string; instructions: string; resumeLegacy: boolean },
    steps: RabbitHatchSteps):
    Promise<{ agentId: string; operation: "created" | "replayed" }>;
}

/** FR-11: the hatch commit. Idempotent on clientRequestId; a retry after any crash finishes the same rabbit. */
export class RabbitHatchService {
  constructor(private readonly options: {
    drafts: HatchDraftRepository;
    rabbits: RabbitService;
    hatcher: RabbitHatcher;
    db: Kysely<unknown>;
    lockOwner: (trx: Transaction<unknown>, ownerId: string) => Promise<void>;
    getAgent: (ownerId: string, rabbitId: string) => Promise<ChatAgent | null>;
    now?: () => Date;
  }) {}

  async hatch(ownerId: string, draftId: string, request: HatchCommitRequest,
    caller: { ownerSession: boolean } = { ownerSession: false }): Promise<HatchCommitResponse> {
    if (request.confirmSettings && !caller.ownerSession) throw new RabbitError("forbidden");
    const draft = await this.options.drafts.get(ownerId, draftId);
    if (!draft) throw new RabbitError("not_found");
    if (draft.hatchedRabbitId) {
      if (draft.hatchRequestId === request.clientRequestId) return { rabbitId: draft.hatchedRabbitId, draftId, operation: "replayed" };
      throw new RabbitError("conflict");
    }
    const payload: HatchDraftPayload = draft.payload;
    if (!payload.purpose?.trim()) throw new RabbitError("invalid_request");
    const live = await this.options.rabbits.reconcile(ownerId, true);
    // Refused before the claim, so nothing is written and the owner can fix the draft. A request that already holds
    // the draft is finishing a reserved rabbit and is never refused here: activation leaves out a link it cannot make.
    if (draft.hatchRequestId !== request.clientRequestId) {
      const manager = payload.reportsTo;
      if (manager?.kind === "rabbit" && manager.ref !== MATRIX_RABBIT_ID && !live.has(manager.ref)) throw new RabbitError("invalid_request");
      if (payload.workHours && !(await new RabbitProfileRepository(this.options.db).knowsTimeZone(payload.workHours.tz))) {
        throw new RabbitError("invalid_request");
      }
    }
    // Pick and claim under the owner lock: names of live rabbits and of drafts other hatches have claimed are taken,
    // so two concurrent hatches never get the same default name.
    const claim = await this.options.db.transaction().execute(async (trx) => {
      await this.options.lockOwner(trx, ownerId);
      const live = await this.options.rabbits.liveAgents(ownerId);
      const taken = new Set([...live.values()].map((agent) => agent.name));
      for (const name of await this.options.drafts.claimedNames(trx, ownerId, draftId)) taken.add(name);
      const picked = draft.hatchRequestId === request.clientRequestId && payload.name ? payload.name : pickRabbitName(payload.name ?? undefined, taken);
      return this.options.drafts.claim(ownerId, draftId, request.baseRevision, request.clientRequestId, picked, Boolean(request.confirmSettings), trx);
    });
    if (claim.kind === "replayed") return { rabbitId: claim.rabbitId, draftId, operation: "replayed" };
    if (claim.kind !== "claimed") throw new RabbitError("conflict");
    const name = claim.name;
    const career = payload.career?.trim() || "Assistant";
    const instructions = compileRabbitInstructions({
      name, career, purpose: payload.purpose, aspirations: payload.aspirations ?? [], traitChips: payload.traitChips ?? [],
      sliders: payload.sliders ?? DEFAULT_RABBIT_SLIDERS,
    });
    const confirmedSettings = claim.confirmedSettings === true;
    const initialize: BotActivationInitializer = (db, agent) => this.initializeProfile(db as unknown as Transaction<unknown>, ownerId, draftId,
      request, agent, { payload, name, career, instructions, confirmedSettings, source: draft.source });
    // Everything up to the reservation can be slow, and a claim with no reserved rabbit is removable after two
    // minutes. A draft discarded meanwhile reserves nothing: no operation, no agent file.
    const admitReservation: BotReservationAdmission = async (db) => {
      if (!await this.options.drafts.holdsClaim(db as unknown as Transaction<unknown>, ownerId, draftId, request.clientRequestId)) {
        throw new BotInstantiationError("conflict");
      }
    };
    try {
      const created = await this.options.hatcher.create(ownerId, {
        draftId, clientRequestId: request.clientRequestId, name, description: payload.purpose.slice(0, 400), instructions,
        resumeLegacy: claim.confirmedSettings === null,
      }, { admitReservation, initialize });
      return { rabbitId: created.agentId, draftId, operation: created.operation };
    } catch (error: unknown) {
      // Only a refusal confirmed before any agent was created frees the draft; otherwise the claim (and its saved name)
      // stays, so a retry with the same request finishes the same rabbit instead of making a second one.
      if (error instanceof RabbitHatchRefusedError) await this.options.drafts.release(ownerId, draftId, request.clientRequestId);
      throw error;
    }
  }

  /** Called inside bot activation, before the direct Chat, binding or active operation can commit. */
  private async initializeProfile(trx: Transaction<unknown>, ownerId: string, draftId: string,
    request: HatchCommitRequest, agent: ChatAgent, setup: {
      payload: HatchDraftPayload; name: string; career: string; instructions: string; confirmedSettings: boolean; source: string;
    }): Promise<void> {
    const { payload, career, instructions, confirmedSettings } = setup;
    if (agent.id === MATRIX_RABBIT_ID) throw new BotInstantiationError("conflict");
    await this.options.lockOwner(trx, ownerId);
    if (!await this.options.drafts.markHatched(trx, ownerId, draftId, request.baseRevision, agent.id, request.clientRequestId)) {
      const existing = await this.options.drafts.get(ownerId, draftId, trx);
      if (existing?.hatchedRabbitId === agent.id && existing.hatchRequestId === request.clientRequestId) return;
      throw new BotInstantiationError("conflict");
    }
    // Agent definition edits use the same owner lock. Do not bind a file that has changed during Hatch.
    const currentAgent = await this.options.getAgent(ownerId, agent.id);
    if (!currentAgent || currentAgent.archived || currentAgent.revision !== agent.revision
      || currentAgent.name !== setup.name || currentAgent.instructions !== instructions) throw new BotInstantiationError("conflict");

    const autonomy = confirmedSettings ? payload.autonomy ?? "ask_risky" : "ask_risky";
    const dailyBudgetMicroUsd = confirmedSettings && payload.dailyBudgetMicroUsd !== undefined
      ? payload.dailyBudgetMicroUsd : RABBIT_DEFAULT_BUDGET_MICRO_USD;
    const workIdentity = confirmedSettings ? payload.workIdentity ?? null : null;
    const computerId = payload.homeComputerId ?? null;
    const homeDedicated = computerId !== null && payload.homeDedicated === true;
    const at = (this.options.now?.() ?? new Date()).toISOString();
    const look = payload.look ?? lookFromSeed(agent.id);
    await this.options.rabbits.prepareHatchProfile(trx, ownerId, setup.name, { rabbitId: agent.id, career, look, at });
    const saved = await sql`
        UPDATE rabbit_profiles SET career = ${career}, purpose = ${payload.purpose!.trim()},
          role = ${payload.role ?? null}, work_identity = ${workIdentity === null ? null : JSON.stringify(workIdentity)}::jsonb,
          aspirations = ${JSON.stringify(payload.aspirations ?? [])}::jsonb, trait_chips = ${payload.traitChips ?? []}::text[],
          sliders = ${JSON.stringify(payload.sliders ?? DEFAULT_RABBIT_SLIDERS)}::jsonb,
          look = ${JSON.stringify(look)}::jsonb,
          autonomy = ${autonomy}, daily_budget_micro_usd = ${dailyBudgetMicroUsd},
          home_computer_id = ${computerId}, home_dedicated = ${homeDedicated},
          work_hours = ${payload.workHours ? JSON.stringify(payload.workHours) : null}::jsonb,
          voice_id = ${payload.voiceId ?? null},
          skill_areas = ${payload.skillAreas ?? []}::text[],
          template_ref = ${JSON.stringify({ draftId, source: setup.source })}::jsonb,
          -- The hatched instructions are exactly this character block: record it as the system's own (P0 identity).
          character_block_hashes = ARRAY[${createHash("sha256").update(instructions).digest("hex")}]::text[],
          revision = revision + 1, updated_at = ${at}
        WHERE owner_id = ${ownerId} AND rabbit_id = ${agent.id} AND archived_at IS NULL
        RETURNING rabbit_id`.execute(trx);
    if (saved.rows.length !== 1) throw new BotInstantiationError("conflict");
    if (payload.reportsTo) await this.linkManager(trx, ownerId, agent.id, payload.reportsTo, at);
  }

  /**
   * "Reports to", in the activation transaction and under its owner lock: the rabbit and its link commit together.
   * A manager that was retired since the hatch was claimed, or a full relationship graph, leaves the link out
   * instead of failing: a failed activation could never be retried into success, and the reserved rabbit would be
   * stranded. The profile then shows no manager, which is the truth.
   */
  private async linkManager(trx: Transaction<unknown>, ownerId: string, rabbitId: string, manager: RabbitGraphRef, at: string): Promise<void> {
    if (manager.kind === "rabbit") {
      const live = await sql`SELECT 1 FROM rabbit_profiles WHERE owner_id = ${ownerId} AND rabbit_id = ${manager.ref} AND archived_at IS NULL`.execute(trx);
      if (live.rows.length === 0) {
        console.warn("[rabbits] hatch left out a reports-to link: manager not live");
        return;
      }
    }
    const link = await replaceReportsTo(trx, ownerId, rabbitId, manager, at);
    if (link !== "ok") console.warn("[rabbits] hatch left out a reports-to link", link);
  }
}
