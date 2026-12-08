import {
  DEFAULT_RABBIT_SLIDERS, MATRIX_RABBIT_ID, compileRabbitInstructions, RABBIT_PAUSED_INDEFINITELY, RabbitSlidersSchema,
  type RabbitMemoryItem, type RabbitPatchRequest, type RabbitProfile,
} from "@matrix-os/contracts/rabbits";
import { RabbitError } from "./errors.js";
import type { RabbitMemoryRow, RabbitProfileFields, RabbitProfileRepository, WriteOutcome } from "./profile-repository.js";
import type { RabbitService } from "./service.js";

/** The agent file is the source of truth for whether a rabbit is live; retire archives it there first. */
export interface RabbitAgentArchiver {
  get(owner: { type: "personal"; ownerId: string }, agentId: string): Promise<{ revision: number; archived: boolean; name: string } | null>;
  listArchived(owner: { type: "personal"; ownerId: string }): Promise<Array<{ id: string; revision: number; archived: boolean }>>;
  setArchived(owner: { type: "personal"; ownerId: string }, agentId: string, baseRevision: number, archived: boolean): Promise<void>;
  /** Replaces the instructions future runs use; revision-checked on the agent. */
  setInstructions(owner: { type: "personal"; ownerId: string }, agentId: string, baseRevision: number, instructions: string): Promise<void>;
}

/** Profile fields the compiled instructions are made from. */
const CHARACTER_FIELDS = ["career", "purpose", "aspirations", "traitChips", "sliders"] as const;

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
    const profile = await this.write(ownerId, rabbitId, baseRevision, fields);
    if (rabbitId !== MATRIX_RABBIT_ID && CHARACTER_FIELDS.some((field) => field in fields)) await this.syncInstructions(ownerId, profile);
    return profile;
  }

  /** Character edits reach the runs: recompile and store the instructions on the agent. */
  /**
   * Character edits reach the runs. Each attempt compiles from the newest saved profile and writes it; if the
   * profile moved on meanwhile, it compiles again, so an older save can never leave older instructions behind.
   */
  private async syncInstructions(ownerId: string, profile: RabbitProfile): Promise<void> {
    const owner = { type: "personal" as const, ownerId };
    let latest = profile;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const instructions = compileRabbitInstructions({
        name: latest.name, career: latest.career, purpose: latest.purpose ?? "", aspirations: latest.aspirations,
        traitChips: latest.traitChips, sliders: latest.sliders,
      });
      const agent = await this.options.agents.get(owner, latest.rabbitId);
      if (!agent || agent.archived) throw new RabbitError("not_found");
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
