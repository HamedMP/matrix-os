import { ChatAgentInputFieldsSchema } from "@matrix-os/contracts";
import {
  DEFAULT_RABBIT_SLIDERS, MATRIX_RABBIT_ID, compileRabbitInstructions, mergeRabbitInstructions, RABBIT_PAUSED_INDEFINITELY, RabbitSlidersSchema,
  type RabbitMemoryItem, type RabbitPatchRequest, type RabbitProfile,
} from "@matrix-os/contracts/rabbits";
import { RabbitError } from "./errors.js";
import type { RabbitMemoryRow, RabbitProfileFields, RabbitProfileRepository, WriteOutcome } from "./profile-repository.js";
import type { RabbitService } from "./service.js";

/** The agent file is the source of truth for whether a rabbit is live; retire archives it there first. */
export interface RabbitAgentArchiver {
  get(owner: { type: "personal"; ownerId: string }, agentId: string): Promise<{ revision: number; archived: boolean; name: string; instructions: string } | null>;
  listArchived(owner: { type: "personal"; ownerId: string }): Promise<Array<{ id: string; revision: number; archived: boolean }>>;
  setArchived(owner: { type: "personal"; ownerId: string }, agentId: string, baseRevision: number, archived: boolean): Promise<void>;
  /** Stores the instructions future runs use; revision-checked on the agent. */
  setInstructions(owner: { type: "personal"; ownerId: string }, agentId: string, baseRevision: number, instructions: string): Promise<void>;
}

/** Profile fields the compiled instructions are made from. */
const CHARACTER_FIELDS = ["career", "purpose", "aspirations", "traitChips", "sliders"] as const;

/**
 * The agent's instructions with this profile's character block in them. What the owner wrote on the agent stays as
 * it is: only the block is replaced, or added when there is none. Refuses, instead of cutting the owner's text, when
 * the result is over the agent instructions limit.
 */
function instructionsWithCharacter(profile: RabbitProfile, current: string): string {
  const instructions = mergeRabbitInstructions(current, compileRabbitInstructions({
    name: profile.name, career: profile.career, purpose: profile.purpose ?? "", aspirations: profile.aspirations,
    traitChips: profile.traitChips, sliders: profile.sliders,
  }));
  if (!ChatAgentInputFieldsSchema.shape.instructions.safeParse(instructions).success) throw new RabbitError("invalid_request");
  return instructions;
}

export class RabbitConflictError extends RabbitError {
  constructor(readonly current: RabbitProfile) {
    super("conflict");
  }
}

function memoryItem(row: RabbitMemoryRow): RabbitMemoryItem {
  const source = row.source && typeof row.source === "object" ? row.source : {};
  return {
    itemId: row.item_id,
    kind: row.kind,
    content: row.content,
    source: "messageId" in source ? "chat" : "url" in source ? "web" : "other",
    confirmed: row.confirmed,
    pinned: row.pinned_at !== null,
    revision: Number(row.revision),
    updatedAt: new Date(row.updated_at).toISOString(),
  };
}

/** R.2 profile: detail reads, optimistic revision-checked edits, pause, retire and memories. */
export class RabbitProfileService {
  private readonly now: () => Date;

  constructor(private readonly options: {
    rabbits: RabbitService;
    repository: RabbitProfileRepository;
    agents: RabbitAgentArchiver;
    now?: () => Date;
  }) {
    this.now = options.now ?? (() => new Date());
  }

  async profile(ownerId: string, rabbitId: string): Promise<RabbitProfile> {
    const summary = await this.options.rabbits.get(ownerId, rabbitId);
    const detail = await this.options.repository.detail(ownerId, rabbitId);
    if (!detail) throw new RabbitError("not_found");
    const sliders = RabbitSlidersSchema.safeParse(detail.sliders);
    const pausedUntil = summary.status.state === "paused" ? summary.status.pausedUntil ?? null : null;
    return {
      ...summary,
      pronouns: detail.pronouns,
      purpose: detail.purpose,
      aspirations: Array.isArray(detail.aspirations) ? detail.aspirations : [],
      traitChips: detail.trait_chips,
      sliders: sliders.success ? sliders.data : DEFAULT_RABBIT_SLIDERS,
      autonomy: detail.autonomy,
      actionOverrides: detail.action_overrides && typeof detail.action_overrides === "object" ? detail.action_overrides : {},
      pausedUntil,
    };
  }

  private async settle(ownerId: string, rabbitId: string, outcome: WriteOutcome<unknown>): Promise<RabbitProfile> {
    if (outcome.kind === "not_found") throw new RabbitError("not_found");
    if (outcome.kind === "conflict") throw new RabbitConflictError(await this.profile(ownerId, rabbitId));
    return this.profile(ownerId, rabbitId);
  }

  private async write(ownerId: string, rabbitId: string, baseRevision: number, fields: RabbitProfileFields): Promise<RabbitProfile> {
    // Reconcile first, so the row exists for a rabbit created since the last gallery read.
    await this.options.rabbits.reconcile(ownerId);
    const outcome = await this.options.repository.patch(ownerId, rabbitId, baseRevision, fields, this.now().toISOString());
    return this.settle(ownerId, rabbitId, outcome);
  }

  async patch(ownerId: string, rabbitId: string, request: RabbitPatchRequest): Promise<RabbitProfile> {
    const { baseRevision, ...fields } = request;
    if (rabbitId === MATRIX_RABBIT_ID && fields.look && (fields.look.colour !== "cream" || fields.look.accessory !== "bow_tie")) {
      // FR-40: The rabbit always wears Cream and the coral bow tie.
      throw new RabbitError("invalid_request");
    }
    const character = rabbitId !== MATRIX_RABBIT_ID && CHARACTER_FIELDS.some((field) => field in fields);
    if (character) await this.assertCharacterFits(ownerId, rabbitId, baseRevision, fields);
    const profile = await this.write(ownerId, rabbitId, baseRevision, fields);
    if (character) await this.syncInstructions(ownerId, profile);
    return profile;
  }

  /**
   * Checked before the edit is saved, so an edit whose character block cannot fit beside the owner's instructions is
   * refused whole instead of saving a profile the agent never receives. A stale base revision or a retired agent is
   * left to the write and the sync, which answer those.
   */
  private async assertCharacterFits(ownerId: string, rabbitId: string, baseRevision: number, fields: RabbitProfileFields): Promise<void> {
    // Reconcile first, so the row exists for a rabbit created since the last gallery read.
    await this.options.rabbits.reconcile(ownerId);
    const current = await this.profile(ownerId, rabbitId);
    if (current.revision !== baseRevision) return;
    const agent = await this.options.agents.get({ type: "personal", ownerId }, rabbitId);
    if (!agent || agent.archived) return;
    instructionsWithCharacter({
      ...current,
      career: fields.career ?? current.career,
      purpose: fields.purpose !== undefined ? fields.purpose : current.purpose,
      aspirations: fields.aspirations ?? current.aspirations,
      traitChips: fields.traitChips ?? current.traitChips,
      sliders: fields.sliders ?? current.sliders,
    }, agent.instructions);
  }

  /**
   * Character edits reach the runs. Each attempt compiles from the newest saved profile and writes it into the
   * instructions read with the agent revision the write is checked against; if the profile moved on meanwhile, it
   * compiles again, so an older save can never leave older instructions behind and an owner edit is never overwritten.
   */
  private async syncInstructions(ownerId: string, profile: RabbitProfile): Promise<void> {
    const owner = { type: "personal" as const, ownerId };
    let latest = profile;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const agent = await this.options.agents.get(owner, latest.rabbitId);
      if (!agent || agent.archived) throw new RabbitError("not_found");
      // Outside the retry: an agent whose own instructions grew since the check is refused, not retried.
      const instructions = instructionsWithCharacter(latest, agent.instructions);
      try {
        await this.options.agents.setInstructions(owner, latest.rabbitId, agent.revision, instructions);
      } catch (error: unknown) {
        // A concurrent agent write: try again from the newest profile; the saved profile always stays.
        console.warn("[rabbits] instructions write retried", error instanceof Error ? error.name : "UnknownError");
        latest = await this.profile(ownerId, latest.rabbitId);
        continue;
      }
      const now = await this.profile(ownerId, latest.rabbitId);
      if (now.revision === latest.revision) return;
      latest = now;
    }
    console.warn("[rabbits] instructions sync did not settle");
    throw new RabbitError("unavailable");
  }

  /** FR-16 human-only: the route rejects every token before this runs. */
  setAutonomy(ownerId: string, rabbitId: string, request: { baseRevision: number; autonomy: RabbitProfile["autonomy"]; overrides?: RabbitProfile["actionOverrides"] }): Promise<RabbitProfile> {
    return this.write(ownerId, rabbitId, request.baseRevision, { autonomy: request.autonomy, ...(request.overrides ? { actionOverrides: request.overrides } : {}) });
  }

  pause(ownerId: string, rabbitId: string, baseRevision: number, until?: string): Promise<RabbitProfile> {
    if (until && Date.parse(until) <= this.now().getTime()) throw new RabbitError("invalid_request");
    return this.write(ownerId, rabbitId, baseRevision, { pausedUntil: until ? new Date(until).toISOString() : RABBIT_PAUSED_INDEFINITELY });
  }

  resume(ownerId: string, rabbitId: string, baseRevision: number): Promise<RabbitProfile> {
    return this.write(ownerId, rabbitId, baseRevision, { pausedUntil: null });
  }

  /**
   * Retire (FR-35): checks the profile revision, archives the agent file, then
   * reconciles the profile. "The rabbit" cannot be retired.
   */
  async archive(ownerId: string, rabbitId: string, baseRevision: number): Promise<void> {
    if (rabbitId === MATRIX_RABBIT_ID) throw new RabbitError("forbidden");
    const owner = { type: "personal" as const, ownerId };
    await this.options.rabbits.reconcile(ownerId);
    // Consumes the base revision in the write itself, so an edit racing the retire loses instead of slipping in.
    const claimed = await this.options.repository.consumeRevision(ownerId, rabbitId, baseRevision, this.now().toISOString());
    if (claimed === "not_found") throw new RabbitError("not_found");
    if (claimed === "conflict") throw new RabbitConflictError(await this.profile(ownerId, rabbitId));
    const agent = await this.options.agents.get(owner, rabbitId);
    if (!agent || agent.archived) throw new RabbitError("not_found");
    await this.options.agents.setArchived(owner, rabbitId, agent.revision, true);
    await this.options.rabbits.reconcile(ownerId, true);
  }

  /** Undo of Retire, and restore from the archive. */
  async unarchive(ownerId: string, rabbitId: string): Promise<RabbitProfile> {
    const owner = { type: "personal" as const, ownerId };
    const agent = (await this.options.agents.listArchived(owner)).find((entry) => entry.id === rabbitId && entry.archived);
    if (!agent) throw new RabbitError("not_found");
    await this.options.agents.setArchived(owner, rabbitId, agent.revision, false);
    await this.options.rabbits.reconcile(ownerId, true);
    return this.profile(ownerId, rabbitId);
  }

  async memories(ownerId: string, rabbitId: string): Promise<RabbitMemoryItem[]> {
    await this.options.rabbits.get(ownerId, rabbitId);
    return (await this.options.repository.memories(ownerId, rabbitId, this.now().toISOString())).map(memoryItem);
  }

  async pinMemory(ownerId: string, rabbitId: string, itemId: string, baseRevision: number, pinned: boolean): Promise<RabbitMemoryItem> {
    await this.options.rabbits.get(ownerId, rabbitId);
    return this.memoryOutcome(await this.options.repository.setPinned(ownerId, rabbitId, itemId, baseRevision, pinned, this.now().toISOString()));
  }

  async editMemory(ownerId: string, rabbitId: string, itemId: string, baseRevision: number, content: string): Promise<RabbitMemoryItem> {
    await this.options.rabbits.get(ownerId, rabbitId);
    return this.memoryOutcome(await this.options.repository.editMemory(ownerId, rabbitId, itemId, baseRevision, content, this.now().toISOString()));
  }

  private memoryOutcome(outcome: WriteOutcome<RabbitMemoryRow>): RabbitMemoryItem {
    if (outcome.kind === "ok") return memoryItem(outcome.row);
    throw new RabbitError(outcome.kind);
  }
}
