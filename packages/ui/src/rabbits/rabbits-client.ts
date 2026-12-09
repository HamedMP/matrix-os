import { MatrixClientError, type CallOptions, type ComputerClient } from "@matrix-os/client";
import type {
  HatchCommitRequest, HatchCommitResponse, HatchDraft, HatchDraftPayload, HatchStep,
  RabbitErrorCode, RabbitLifeEvent, RabbitListQuery, RabbitListResponse, RabbitMemoryItem, RabbitNeedsYouItem,
  RabbitPatchRequest, RabbitProfile, RabbitRelationship, RabbitRelationshipKind, RabbitRoutineBlock, RabbitRoutineSummary,
  RabbitRun, RabbitRunDetail, RabbitSkill, RabbitSummary, RabbitTemplateSummary,
  Warren, WarrenCard, WarrenColumn, WarrenMember, WarrenSummary,
} from "@matrix-os/contracts/rabbits";

export const RABBITS_REQUEST_TIMEOUT_MS = 5_000;

export class RabbitsClientError extends Error {
  constructor(readonly code: RabbitErrorCode | "network" | "timeout") {
    super(code);
    this.name = "RabbitsClientError";
  }
}

/** A mutation either succeeds or fetches the latest profile for "Use mine / Use theirs". */
export type RabbitMutation = { ok: true; profile: RabbitProfile } | { ok: false; conflict: RabbitProfile };

export interface RabbitsClient {
  mailbox?: ComputerClient["rabbits"]["mailbox"];
  list(query?: Partial<RabbitListQuery>, signal?: AbortSignal): Promise<RabbitListResponse>;
  get(rabbitId: string, signal?: AbortSignal): Promise<RabbitSummary>;
  profile(rabbitId: string, signal?: AbortSignal): Promise<RabbitProfile>;
  update(rabbitId: string, patch: RabbitPatchRequest): Promise<RabbitMutation>;
  pause(rabbitId: string, baseRevision: number, until?: string): Promise<RabbitMutation>;
  /** Human-only (FR-16): the gateway refuses tokens. */
  setAutonomy(rabbitId: string, input: { baseRevision: number; autonomy: RabbitProfile["autonomy"]; overrides?: RabbitProfile["actionOverrides"] }): Promise<RabbitMutation>;
  resume(rabbitId: string, baseRevision: number): Promise<RabbitMutation>;
  archive(rabbitId: string, baseRevision: number): Promise<void>;
  unarchive(rabbitId: string): Promise<RabbitProfile>;
  lifeEvents(rabbitId: string, signal?: AbortSignal): Promise<RabbitLifeEvent[]>;
  skills(rabbitId: string, signal?: AbortSignal): Promise<RabbitSkill[]>;
  needsYou(rabbitId: string, signal?: AbortSignal): Promise<RabbitNeedsYouItem[]>;
  templates(signal?: AbortSignal): Promise<RabbitTemplateSummary[]>;
  routineDay(date: string, tz: string, signal?: AbortSignal): Promise<{ blocks: RabbitRoutineBlock[]; frequent: RabbitRoutineSummary[] }>;
  relationships: {
    list(signal?: AbortSignal): Promise<RabbitRelationship[]>;
    add(input: { fromRabbitId: string; toRabbitId: string; kind: RabbitRelationshipKind }): Promise<RabbitRelationship>;
    remove(relationshipId: string): Promise<void>;
  };
  warrens: {
    list(signal?: AbortSignal): Promise<WarrenSummary[]>;
    create(input: { clientRequestId: string; name: string }): Promise<Warren>;
    get(warrenId: string, signal?: AbortSignal): Promise<Warren>;
    /**
     * Revision-checked on the warren: a 409 `conflict` means its members, cards or notes changed since `baseRevision`
     * (the `revision` of the warren as last loaded) and the warren was kept.
     */
    remove(warrenId: string, baseRevision: number): Promise<void>;
    addMember(warrenId: string, baseRevision: number, member: WarrenMember): Promise<Warren>;
    addCard(warrenId: string, input: { title: string; column: WarrenColumn }): Promise<WarrenCard>;
    moveCard(warrenId: string, cardId: string, input: { baseRevision: number; column: WarrenColumn }): Promise<WarrenCard>;
    /** Revision-checked: a 409 `conflict` means the card changed since `baseRevision` and was kept. */
    removeCard(warrenId: string, cardId: string, baseRevision: number): Promise<void>;
    addMemory(warrenId: string, text: string): Promise<Warren>;
  };
  /** One-click approve (FR-15) through the canonical interaction resolver. */
  approve(item: { chatId: string; interactionId: string; baseRevision: number }): Promise<void>;
  /**
   * R.10 "Grant and continue": saves the standing Allow the server derives from this pending approval, on the rabbit's
   * profile at `baseRevision`. It does not approve the call; the caller approves next. A stale revision is a conflict.
   */
  grantNeed(rabbitId: string, itemId: string, baseRevision: number): Promise<RabbitMutation>;
  /** R.10 "Ask me later": hides the item for an hour; what it stands for stays pending. */
  snoozeNeed(rabbitId: string, itemId: string): Promise<{ itemId: string; snoozedUntil: string }>;
  activity(rabbitId: string, cursor?: string, signal?: AbortSignal): Promise<{ runs: RabbitRun[]; nextCursor: string | null }>;
  /** FR-19 selected run: tool steps and any pending approval. */
  runDetail(rabbitId: string, taskId: string, signal?: AbortSignal): Promise<RabbitRunDetail>;
  drafts: {
    create(input: { clientRequestId: string; source?: HatchDraft["source"]; payload?: HatchDraftPayload; templateId?: string }): Promise<HatchDraft>;
    update(draftId: string, input: { baseRevision: number; step?: HatchStep; payload?: HatchDraftPayload }): Promise<HatchDraft>;
    hatch(draftId: string, input: HatchCommitRequest): Promise<HatchCommitResponse>;
    /**
     * Unfinished drafts, newest first (at most 10), each with the `templateId` it started from (null for none).
     * `query.templateId` asks only for that template's drafts, including one an interrupted hatch still holds.
     */
    list(signal?: AbortSignal, query?: { templateId?: string }): Promise<HatchDraft[]>;
    get(draftId: string, signal?: AbortSignal): Promise<HatchDraft>;
    /** Revision-checked: a 409 `conflict` means the draft changed since `baseRevision` (or is hatching) and was kept. */
    discard(draftId: string, baseRevision: number): Promise<void>;
  };
  memory: {
    list(rabbitId: string, signal?: AbortSignal): Promise<RabbitMemoryItem[]>;
    pin(rabbitId: string, itemId: string, baseRevision: number, pinned: boolean): Promise<RabbitMemoryItem>;
    edit(rabbitId: string, itemId: string, baseRevision: number, content: string): Promise<RabbitMemoryItem>;
  };
}

/** Adapts the selected computer's SDK namespace to the UI's view models and error states. */
export function createRabbitsClient(rabbits: ComputerClient["rabbits"], timeoutMs = RABBITS_REQUEST_TIMEOUT_MS): RabbitsClient {
  async function call<Input, Output>(
    method: (input: Input, options?: CallOptions) => Promise<Output>, input: Input, signal?: AbortSignal,
  ): Promise<Output> {
    signal?.throwIfAborted();
    try {
      const output = await method(input, { timeoutMs, ...(signal ? { signal } : {}) });
      signal?.throwIfAborted();
      return output;
    } catch (error: unknown) {
      signal?.throwIfAborted();
      if (!(error instanceof MatrixClientError)) throw error;
      switch (error.code) {
        case "invalid_request":
        case "not_found":
        case "conflict":
        case "timeout":
          throw new RabbitsClientError(error.code);
        case "busy": throw new RabbitsClientError("capacity");
        case "denied": throw new RabbitsClientError("forbidden");
        case "offline": throw new RabbitsClientError("network");
        default: throw new RabbitsClientError("unavailable");
      }
    }
  }
  const profile = async (rabbitId: string, signal?: AbortSignal) => (await call(rabbits.profile, { rabbitId }, signal)).profile;
  async function mutate(rabbitId: string, run: () => Promise<{ profile: RabbitProfile }>): Promise<RabbitMutation> {
    try {
      return { ok: true, profile: (await run()).profile };
    } catch (error: unknown) {
      if (!(error instanceof RabbitsClientError) || error.code !== "conflict") throw error;
      // The public error envelope carries only the conflict code. Read the selected computer again.
      return { ok: false, conflict: await profile(rabbitId) };
    }
  }
  return {
    list: (query = {}, signal) => call(rabbits.list, query, signal),
    get: async (rabbitId, signal) => (await call(rabbits.get, { rabbitId }, signal)).rabbit,
    profile,
    mailbox: rabbits.mailbox,
    update: (rabbitId, patch) => mutate(rabbitId, () => call(rabbits.update, { rabbitId, patch })),
    pause: (rabbitId, baseRevision, until) => mutate(rabbitId, () => call(rabbits.pause, { rabbitId, baseRevision, until })),
    setAutonomy: (rabbitId, input) => mutate(rabbitId, () => call(rabbits.autonomy.set, { rabbitId, ...input })),
    resume: (rabbitId, baseRevision) => mutate(rabbitId, () => call(rabbits.resume, { rabbitId, baseRevision })),
    async archive(rabbitId, baseRevision) { await call(rabbits.archive, { rabbitId, baseRevision }); },
    unarchive: async (rabbitId) => (await call(rabbits.unarchive, { rabbitId })).profile,
    relationships: {
      list: async (signal) => (await call(rabbits.relationships.list, {}, signal)).relationships,
      async add(input) {
        return (await call(rabbits.relationships.add, {
          from: { kind: "rabbit", ref: input.fromRabbitId }, to: { kind: "rabbit", ref: input.toRabbitId }, kind: input.kind,
        })).relationship;
      },
      async remove(relationshipId) { await call(rabbits.relationships.remove, { relationshipId }); },
    },
    warrens: {
      list: async (signal) => (await call(rabbits.warrens.list, {}, signal)).warrens,
      create: async (input) => (await call(rabbits.warrens.create, input)).warren,
      get: async (warrenId, signal) => (await call(rabbits.warrens.get, { warrenId }, signal)).warren,
      async remove(warrenId, baseRevision) { await call(rabbits.warrens.remove, { warrenId, baseRevision }); },
      addMember: async (warrenId, baseRevision, member) => (await call(rabbits.warrens.members.add, { warrenId, baseRevision, member })).warren,
      addCard: async (warrenId, input) => (await call(rabbits.warrens.cards.add, { warrenId, ...input })).card,
      moveCard: async (warrenId, cardId, patch) => (await call(rabbits.warrens.cards.move, { warrenId, cardId, patch })).card,
      async removeCard(warrenId, cardId, baseRevision) { await call(rabbits.warrens.cards.remove, { warrenId, cardId, baseRevision }); },
      addMemory: async (warrenId, text) => (await call(rabbits.warrens.memory.add, { warrenId, text })).warren,
    },
    async routineDay(date, tz, signal) {
      const { blocks, frequent } = await call(rabbits.routine.day, { date, tz }, signal);
      return { blocks, frequent };
    },
    templates: async (signal) => (await call(rabbits.templates.list, {}, signal)).templates,
    needsYou: async (rabbitId, signal) => (await call(rabbits.needs.items, { rabbitId }, signal)).items,
    async approve({ chatId, interactionId, baseRevision }) { await call(rabbits.needs.approve, { chatId, interactionId, baseRevision }); },
    grantNeed: (rabbitId, itemId, baseRevision) => mutate(rabbitId, () => call(rabbits.needs.grant, { rabbitId, itemId, baseRevision })),
    snoozeNeed: (rabbitId, itemId) => call(rabbits.needs.snooze, { rabbitId, itemId }),
    skills: async (rabbitId, signal) => (await call(rabbits.skills.list, { rabbitId }, signal)).skills,
    activity: (rabbitId, cursor, signal) => call(rabbits.activity.list, { rabbitId, cursor }, signal),
    runDetail: (rabbitId, taskId, signal) => call(rabbits.activity.get, { rabbitId, taskId }, signal),
    lifeEvents: async (rabbitId, signal) => (await call(rabbits.life_events.list, { rabbitId }, signal)).events,
    drafts: {
      create: async (input) => (await call(rabbits.drafts.create, input)).draft,
      update: async (draftId, patch) => (await call(rabbits.drafts.update, { draftId, patch })).draft,
      hatch: (draftId, input) => call(rabbits.drafts.hatch, { draftId, ...input }),
      list: async (signal, query = {}) => (await call(rabbits.drafts.list, query, signal)).drafts,
      get: async (draftId, signal) => (await call(rabbits.drafts.get, { draftId }, signal)).draft,
      async discard(draftId, baseRevision) { await call(rabbits.drafts.discard, { draftId, baseRevision }); },
    },
    memory: {
      list: async (rabbitId, signal) => (await call(rabbits.memory.list, { rabbitId }, signal)).items,
      async pin(rabbitId, itemId, baseRevision, pinned) {
        return (await call(pinned ? rabbits.memory.pin : rabbits.memory.unpin, { rabbitId, itemId, baseRevision })).item;
      },
      edit: async (rabbitId, itemId, baseRevision, content) => (await call(rabbits.memory.edit, { rabbitId, itemId, baseRevision, content })).item,
    },
  };
}
