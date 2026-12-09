import { createHash } from "node:crypto";
import { ChatAgentInputFieldsSchema } from "@matrix-os/contracts";
import {
  DEFAULT_RABBIT_SLIDERS, MATRIX_RABBIT_ID, compileRabbitInstructions, isRabbitCharacterBlock, mergeRabbitInstructions, rabbitCharacterBlocks,
  RABBIT_PAUSED_INDEFINITELY, RabbitActionOverridesSchema, RabbitSlidersSchema, RabbitWorkHoursSchema,
  type RabbitGraphRef, type RabbitInstructionInput, type RabbitMemoryItem, type RabbitPatchRequest, type RabbitProfile, type RabbitSummary,
} from "@matrix-os/contracts/rabbits";
import type { Transaction } from "kysely";
import { RabbitError } from "./errors.js";
import { replaceReportsTo } from "./relationships.js";
import type { RabbitCharacterEdit, RabbitDetailRow, RabbitInstructionSync, RabbitMemoryRow, RabbitProfileFields, RabbitProfileRepository, WriteOutcome } from "./profile-repository.js";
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

/** Pending syncs retried in one background pass; the rest wait for the next pass. */
const MAX_PENDING_SYNCS_PER_PASS = 20;
/** After a pass in which a sync failed again, no new pass starts for this long. */
const RETRY_BACKOFF_MS = 60_000;
const SYNC_ATTEMPTS = 3;

const blockHash = (block: string) => createHash("sha256").update(block).digest("hex");

function characterOf(profile: RabbitProfile): RabbitInstructionInput {
  return {
    name: profile.name, career: profile.career, purpose: profile.purpose ?? "", aspirations: profile.aspirations,
    traitChips: profile.traitChips, sliders: profile.sliders,
  };
}

/**
 * The block in these instructions that the system wrote: the last one whose hash the profile row recorded. A marker
 * pair proves nothing, because the owner can type one; a block that is not on record is the owner's text.
 */
function writtenBlock(instructions: string, hashes: readonly string[]): string | null {
  return rabbitCharacterBlocks(instructions).findLast((block) => hashes.includes(blockHash(block))) ?? null;
}

/**
 * The record to start from for a rabbit that has none. Only a hatch writes a block without recording it, and it saves
 * the character it compiled, so the one block that is exactly the saved character (under any name: the rabbit may have
 * been renamed) is the system's. Nothing else is.
 */
function hashesBeforeRecord(saved: RabbitProfile, instructions: string, hatched: boolean): string[] {
  const block = hatched ? rabbitCharacterBlocks(instructions).findLast((candidate) => isRabbitCharacterBlock(candidate, characterOf(saved))) : undefined;
  return block ? [blockHash(block)] : [];
}

/**
 * The agent's instructions with this profile's character block in them. What the owner wrote on the agent stays as
 * it is: only `written`, the block the system wrote before, is replaced; with none, the block is added. Refuses,
 * instead of cutting the owner's text, when the result is over the agent instructions limit.
 */
function instructionsWithCharacter(profile: RabbitProfile, current: string, written: string | null): { instructions: string; block: string } {
  const block = compileRabbitInstructions(characterOf(profile));
  const instructions = mergeRabbitInstructions(current, block, written);
  if (!ChatAgentInputFieldsSchema.shape.instructions.safeParse(instructions).success) throw new RabbitError("invalid_request");
  return { instructions, block };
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
  /** Syncs running now, one per rabbit; an entry is removed when its sync ends, so the map never outgrows the work in flight. */
  private readonly syncing = new Map<string, Promise<RabbitError | null>>();
  private retrying: Promise<void> | undefined;
  private retryNotBefore = 0;
  private closed = false;

  constructor(private readonly options: {
    rabbits: RabbitService;
    repository: RabbitProfileRepository;
    agents: RabbitAgentArchiver;
    /** Owner advisory lock, taken before the profile row and the relationship rows an edit of "Reports to" writes. */
    lockOwner(trx: Transaction<unknown>, ownerId: string): Promise<void>;
    now?: () => Date;
  }) {
    this.now = options.now ?? (() => new Date());
  }

  async profile(ownerId: string, rabbitId: string): Promise<RabbitProfile> {
    const summary = await this.options.rabbits.get(ownerId, rabbitId);
    const detail = await this.options.repository.detail(ownerId, rabbitId);
    if (!detail) throw new RabbitError("not_found");
    return this.projectProfile(ownerId, summary, detail);
  }

  async organizationEmployeeProfile(organizationId: string, rabbitId: string): Promise<RabbitProfile> {
    const { summary, detail } = await this.options.rabbits.organizationEmployee(organizationId, rabbitId);
    // "Reports to" links live under the record's owner, the namespace the org row is stored in.
    return this.projectProfile(detail.owner_id, summary, detail);
  }

  private async projectProfile(ownerId: string, summary: RabbitSummary, detail: RabbitDetailRow): Promise<RabbitProfile> {
    const sliders = RabbitSlidersSchema.safeParse(detail.sliders);
    const pausedUntil = summary.status.state === "paused" ? summary.status.pausedUntil ?? null : null;
    const workHours = RabbitWorkHoursSchema.safeParse(detail.work_hours);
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
      workHours: workHours.success ? workHours.data : null,
      reportsTo: await this.options.repository.reportsTo(ownerId, summary.rabbitId),
    };
  }

  private async settle(ownerId: string, rabbitId: string, outcome: WriteOutcome<unknown>): Promise<RabbitProfile> {
    if (outcome.kind === "not_found") throw new RabbitError("not_found");
    if (outcome.kind === "conflict") throw new RabbitConflictError(await this.profile(ownerId, rabbitId));
    return this.profile(ownerId, rabbitId);
  }

  /**
   * `reportsTo` (undefined: unchanged) is the rabbit's reports_to link. It is swapped in the transaction that checks
   * and bumps the profile revision, under the owner lock, so a stale edit or a refused manager changes nothing.
   */
  private async write(ownerId: string, rabbitId: string, baseRevision: number, fields: RabbitProfileFields, character?: RabbitCharacterEdit,
    reportsTo?: RabbitGraphRef | null): Promise<RabbitProfile> {
    // Reconcile first, so the row exists for a rabbit created since the last gallery read.
    const live = await this.options.rabbits.reconcile(ownerId);
    if (rabbitId !== MATRIX_RABBIT_ID && !live.has(rabbitId)) throw new RabbitError("not_found");
    if (fields.workHours && !(await this.options.repository.knowsTimeZone(fields.workHours.tz))) throw new RabbitError("invalid_request");
    const at = this.now().toISOString();
    if (reportsTo === undefined) {
      return this.settle(ownerId, rabbitId, await this.options.repository.patch(ownerId, rabbitId, baseRevision, fields, at, character));
    }
    // A manager is a person, The rabbit, or one of the owner's live rabbits; never the rabbit itself.
    if (reportsTo?.kind === "rabbit" && (reportsTo.ref === rabbitId || (reportsTo.ref !== MATRIX_RABBIT_ID && !live.has(reportsTo.ref)))) {
      throw new RabbitError("invalid_request");
    }
    const outcome = await this.options.repository.transaction(async (trx) => {
      await this.options.lockOwner(trx, ownerId);
      const saved = await this.options.repository.patch(ownerId, rabbitId, baseRevision, fields, at, character, trx);
      if (saved.kind !== "ok") return saved;
      const link = await replaceReportsTo(trx, ownerId, rabbitId, reportsTo, at);
      // Thrown, so the profile edit and the removed link roll back with it. A loop is the request's fault, not a
      // revision conflict: 409 on this route means "the profile changed somewhere else".
      if (link !== "ok") throw new RabbitError(link === "capacity" ? "capacity" : "invalid_request");
      return saved;
    });
    return this.settle(ownerId, rabbitId, outcome);
  }

  async patch(ownerId: string, rabbitId: string, request: RabbitPatchRequest): Promise<RabbitProfile> {
    const { baseRevision, reportsTo, ...fields } = request;
    if (rabbitId === MATRIX_RABBIT_ID && (fields.role !== undefined || fields.workIdentity !== undefined
      || fields.workHours !== undefined || reportsTo !== undefined)) {
      throw new RabbitError("forbidden");
    }
    if (rabbitId === MATRIX_RABBIT_ID && fields.look && (fields.look.colour !== "cream" || fields.look.accessory !== "bow_tie")) {
      // FR-40: The rabbit always wears Cream and the coral bow tie.
      throw new RabbitError("invalid_request");
    }
    const character = rabbitId !== MATRIX_RABBIT_ID && CHARACTER_FIELDS.some((field) => field in fields);
    if (!character) return this.write(ownerId, rabbitId, baseRevision, fields, undefined, reportsTo);
    const edit = await this.prepareCharacterEdit(ownerId, rabbitId, baseRevision, fields);
    // The pending mark is saved with the profile; from here a failure leaves a sync the next reconcile retries.
    const profile = await this.write(ownerId, rabbitId, baseRevision, fields, edit, reportsTo);
    const failure = await this.syncInstructions(ownerId, rabbitId);
    if (failure) throw failure;
    return profile;
  }

  /**
   * Checked before the edit is saved, so an edit whose character block cannot fit beside the owner's instructions is
   * refused whole instead of saving a profile the agent never receives. A stale base revision or a retired agent is
   * left to the write and the sync, which answer those.
   *
   * Also decides, for a rabbit with no record yet, which block the system wrote before this edit. That needs the
   * character as saved before the edit, so it is settled here and stored by the same statement that saves the edit.
   */
  private async prepareCharacterEdit(ownerId: string, rabbitId: string, baseRevision: number, fields: RabbitProfileFields): Promise<RabbitCharacterEdit> {
    // Reconcile first, so the row exists for a rabbit created since the last gallery read.
    await this.options.rabbits.reconcile(ownerId);
    const current = await this.profile(ownerId, rabbitId);
    if (current.revision !== baseRevision) return { blockHashes: null };
    const agent = await this.options.agents.get({ type: "personal", ownerId }, rabbitId);
    if (!agent || agent.archived) return { blockHashes: null };
    const sync = await this.options.repository.instructionSync(ownerId, rabbitId);
    if (!sync) return { blockHashes: null };
    const hashes = sync.blockHashes ?? hashesBeforeRecord(current, agent.instructions, sync.hatched);
    instructionsWithCharacter({
      ...current,
      career: fields.career ?? current.career,
      purpose: fields.purpose !== undefined ? fields.purpose : current.purpose,
      aspirations: fields.aspirations ?? current.aspirations,
      traitChips: fields.traitChips ?? current.traitChips,
      sliders: fields.sliders ?? current.sliders,
    }, agent.instructions, writtenBlock(agent.instructions, hashes));
    return { blockHashes: sync.blockHashes === null ? hashes : null };
  }

  /**
   * Brings the agent's instructions in step with the saved character. Never rejects: answers the failure, logged here
   * once, or null. One sync per rabbit runs at a time in this process, so an edit and a retry do not undo each other's
   * agent writes; across processes the revision checks and the recorded hashes keep it correct.
   */
  private async syncInstructions(ownerId: string, rabbitId: string): Promise<RabbitError | null> {
    const key = `${ownerId}\n${rabbitId}`;
    for (let running = this.syncing.get(key); running; running = this.syncing.get(key)) await running;
    const run = this.writeInstructions(ownerId, rabbitId).then(() => null, (error: unknown) => {
      console.warn("[rabbits] instructions sync failed", error instanceof RabbitError ? error.code : error instanceof Error ? error.name : "UnknownError");
      return error instanceof RabbitError ? error : new RabbitError("unavailable");
    }).finally(() => { this.syncing.delete(key); });
    this.syncing.set(key, run);
    return run;
  }

  /**
   * Each attempt compiles from the newest saved profile and writes it into the instructions read with the agent
   * revision the write is checked against, so an owner edit of the agent is never overwritten. The pending mark is
   * cleared only for the revision that was compiled; a newer character edit keeps it and is compiled next, so an
   * older save can never leave older instructions behind.
   */
  private async writeInstructions(ownerId: string, rabbitId: string): Promise<void> {
    const owner = { type: "personal" as const, ownerId };
    for (let attempt = 0; attempt < SYNC_ATTEMPTS; attempt += 1) {
      // The agent is read before the record: a block the system wrote was recorded before it reached the agent.
      const agent = await this.options.agents.get(owner, rabbitId);
      if (!agent || agent.archived) throw new RabbitError("not_found");
      const sync = await this.options.repository.instructionSync(ownerId, rabbitId);
      if (!sync) throw new RabbitError("not_found");
      // Another sync already wrote this edit or a newer one.
      if (sync.pendingRevision === null) return;
      const profile = await this.profile(ownerId, rabbitId);
      const written = writtenBlock(agent.instructions, sync.blockHashes ?? []);
      // Outside the retry: an agent whose own instructions grew since the check is refused, not retried.
      const { instructions, block } = instructionsWithCharacter(profile, agent.instructions, written);
      const replaced = written === null || written === block ? null : blockHash(written);
      // Recorded before the agent write, so a crash right after the write still knows the new block as the system's.
      await this.options.repository.recordBlockHashes(ownerId, rabbitId, replaced ? [replaced, blockHash(block)] : [blockHash(block)]);
      // Unchanged when the write landed before a crash: only the record is behind.
      if (instructions !== agent.instructions) {
        try {
          await this.options.agents.setInstructions(owner, rabbitId, agent.revision, instructions);
        } catch (error: unknown) {
          // A concurrent agent write, or a failed one: try again from the newest agent and profile; the saved profile always stays.
          console.warn("[rabbits] instructions write retried", error instanceof Error ? error.name : "UnknownError");
          continue;
        }
      }
      if (!(await this.options.repository.settleInstructions(ownerId, rabbitId, { replaced, revision: profile.revision }))) return;
    }
    throw new RabbitError("unavailable");
  }

  /**
   * Retries the syncs a crash or a failed agent write left pending: for one owner after a reconcile, for every owner
   * at startup. Background work: the promise never rejects and callers do not wait on it. One pass runs at a time
   * over a bounded number of rabbits; a rabbit that fails again stays pending, and the next pass waits out a pause.
   */
  retryPendingInstructions(ownerId?: string): Promise<void> {
    if (this.closed || this.now().getTime() < this.retryNotBefore) return Promise.resolve();
    this.retrying ??= this.retryPending(ownerId).catch((error: unknown) => {
      console.warn("[rabbits] pending instructions retry failed", error instanceof Error ? error.name : "UnknownError");
    }).finally(() => { this.retrying = undefined; });
    return this.retrying;
  }

  private async retryPending(ownerId?: string): Promise<void> {
    const pending = await this.options.repository.pendingInstructionSyncs(ownerId ?? null, MAX_PENDING_SYNCS_PER_PASS);
    let failed = false;
    for (const row of pending) {
      if (this.closed) return;
      if (await this.syncInstructions(row.ownerId, row.rabbitId)) failed = true;
    }
    // A rabbit that cannot sync yet (a failing disk, instructions with no room) is not retried on every read.
    if (failed) this.retryNotBefore = this.now().getTime() + RETRY_BACKOFF_MS;
  }

  /**
   * Run admission: brings one rabbit's instructions in step with its saved character before a run reads them.
   * Resolves when nothing is pending or the sync finished; rejects when it could not finish, so the caller refuses the
   * run instead of starting it on instructions known to be behind. Shares the one sync per rabbit with owner edits and
   * the background retry. The retry's backoff does not apply: it spaces out unattended passes, and here a run waits.
   */
  async settlePendingInstructions(ownerId: string, rabbitId: string): Promise<void> {
    if (this.closed) throw new RabbitError("unavailable");
    const sync = await this.options.repository.instructionSync(ownerId, rabbitId);
    if (!sync || sync.pendingRevision === null) return;
    const failure = await this.syncInstructions(ownerId, rabbitId);
    if (failure) throw failure;
  }

  /**
   * Shutdown: starts no new background retry or admission sync and waits for the ones running, before the database
   * goes away. A run admission may have stopped waiting for a sync that is still writing.
   */
  async close(): Promise<void> {
    this.closed = true;
    await this.retrying;
    // A caller queued behind a running sync starts its own when that one ends, so wait until none is left.
    while (this.syncing.size > 0) await Promise.all(this.syncing.values());
  }

  /** FR-16 human-only: the route rejects every token before this runs. */
  setAutonomy(ownerId: string, rabbitId: string, request: { baseRevision: number; autonomy: RabbitProfile["autonomy"]; overrides?: RabbitProfile["actionOverrides"] }): Promise<RabbitProfile> {
    return this.write(ownerId, rabbitId, request.baseRevision, { autonomy: request.autonomy, ...(request.overrides ? { actionOverrides: request.overrides } : {}) });
  }

  /**
   * R.10 "Grant and continue", FR-16 human-only like `setAutonomy`: saves an Allow for each class beside the rules
   * already set. The rules are read at `baseRevision` and written only if the profile is still at it, so a rule
   * saved meanwhile is never overwritten. Classes that already carry a plain Allow are left alone; when all do,
   * nothing is written and the revision is not consulted, so repeating a grant after a lost reply is harmless.
   */
  async allowActions(ownerId: string, rabbitId: string, baseRevision: number, actions: readonly string[]): Promise<{ profile: RabbitProfile; added: string[] }> {
    const profile = await this.profile(ownerId, rabbitId);
    const overrides = RabbitActionOverridesSchema.safeParse(profile.actionOverrides);
    // Damaged rules read as Deny at runtime; they are repaired in Autonomy, never patched around here.
    if (!overrides.success) throw new RabbitError("invalid_request");
    const added = actions.filter((action) => overrides.data[action]?.rule !== "allow" || overrides.data[action]?.thresholdMicroUsd !== undefined);
    if (added.length === 0) return { profile, added };
    if (profile.revision !== baseRevision) throw new RabbitConflictError(profile);
    const next = RabbitActionOverridesSchema.safeParse({ ...overrides.data, ...Object.fromEntries(added.map((action) => [action, { rule: "allow" }])) });
    if (!next.success) throw new RabbitError("invalid_request");
    return { profile: await this.write(ownerId, rabbitId, baseRevision, { actionOverrides: next.data }), added };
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
    if (!(await this.options.rabbits.reconcile(ownerId)).has(rabbitId)) throw new RabbitError("not_found");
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
    if (await this.options.repository.isOrganizationRabbit(ownerId, rabbitId)) throw new RabbitError("not_found");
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

/** How long a run waits for its rabbit's pending instruction sync before it is refused. */
const RUN_SETTLE_TIMEOUT_MS = 10_000;

/** The rabbit ledger, or the pending mark in it, is not on this owner database: no sync can be pending. */
function isLedgerMissing(error: unknown): boolean {
  const code = typeof error === "object" && error !== null && "code" in error ? (error as { code?: unknown }).code : undefined;
  return code === "42P01" || code === "42703";
}

/**
 * Run admission's side of the instruction sync: a run must not start on instructions a saved character edit has not
 * reached yet. Bot services are built before the rabbits module, so this is built with them from the profile
 * repository alone, and the module connects `settlePendingInstructions` when it starts.
 *
 * `beforeRun` resolves when the bot's instructions are in step: rabbits are off, the bot has no rabbit profile, or
 * nothing is pending (one row read), or the pending sync finished in time. It rejects in every other case (the sync
 * failed or timed out, the pending mark could not be read, or no module is connected to finish it), and the caller
 * refuses the run as retryable. A sync it stopped waiting for keeps running, so the retried run finds it finished.
 */
export function createRabbitInstructionAdmission(options: {
  enabled(): Promise<boolean>;
  repository: Pick<RabbitProfileRepository, "instructionSync">;
  /** Test hook; 10 seconds, and never longer. */
  timeoutMs?: number;
}) {
  type Settle = (ownerId: string, rabbitId: string) => Promise<void>;
  const timeoutMs = Math.max(1, Math.min(Math.trunc(options.timeoutMs ?? RUN_SETTLE_TIMEOUT_MS), RUN_SETTLE_TIMEOUT_MS));
  let settle: Settle | undefined;
  return {
    /** Called by the rabbits module at start; the returned function disconnects it at shutdown. */
    connect(next: Settle): () => void {
      settle = next;
      return () => { if (settle === next) settle = undefined; };
    },
    async beforeRun(bot: { ownerId: string; botId: string }): Promise<void> {
      if (!(await options.enabled())) return;
      let sync: RabbitInstructionSync | null;
      try {
        sync = await options.repository.instructionSync(bot.ownerId, bot.botId);
      } catch (error: unknown) {
        if (isLedgerMissing(error)) return;
        throw error;
      }
      if (!sync || sync.pendingRevision === null) return;
      if (!settle) {
        console.warn("[rabbits] instructions pending with no rabbits module to settle them");
        throw new RabbitError("unavailable");
      }
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([settle(bot.ownerId, bot.botId), new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new RabbitError("unavailable")), timeoutMs);
          timer.unref();
        })]);
      } finally {
        clearTimeout(timer);
      }
    },
  };
}
export type RabbitInstructionAdmission = ReturnType<typeof createRabbitInstructionAdmission>;
