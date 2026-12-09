// swarm-stub: client.computer(slot).rabbits from WS-2 (@matrix-os/client). The integrator
// swaps this transport for the SDK; the namespace shape matches spec 2784 "SDK".
import { z } from "zod/v4";
import {
  RabbitConflictBodySchema, RabbitErrorBodySchema, RabbitGetResponseSchema, RabbitNeedGrantResponseSchema, RabbitNeedSnoozeResponseSchema, RabbitLifeEventSchema, RabbitListResponseSchema,
  RabbitMemoryItemResponseSchema, RabbitMemoryListResponseSchema, RabbitProfileResponseSchema,
  HatchCommitResponseSchema, HatchDraftListResponseSchema, HatchDraftResponseSchema, RabbitActivityResponseSchema, RabbitNeedsYouResponseSchema, RabbitSkillsResponseSchema,
  RabbitTemplateListResponseSchema, RabbitRelationshipListResponseSchema, RabbitRoutineDayResponseSchema, type RabbitRoutineBlock, type RabbitRoutineSummary, RabbitRelationshipSchema, WarrenCardSchema,
  type RabbitRelationship, type RabbitRelationshipKind, WarrenListResponseSchema, WarrenResponseSchema,
  type Warren, type WarrenCard, type WarrenColumn, type WarrenMember, type WarrenSummary,
  type RabbitNeedsYouItem, type RabbitRun, type RabbitRunDetail, RabbitRunDetailSchema, type RabbitSkill, type RabbitTemplateSummary,
  type HatchCommitRequest, type HatchCommitResponse, type HatchDraft, type HatchDraftPayload, type HatchStep,
  type RabbitErrorCode, type RabbitLifeEvent, type RabbitListQuery, type RabbitListResponse, type RabbitMemoryItem, type RabbitPatchRequest,
  type RabbitProfile, type RabbitSummary,
} from "@matrix-os/contracts/rabbits";

export const RABBITS_REQUEST_TIMEOUT_MS = 5_000;

export class RabbitsClientError extends Error {
  constructor(readonly code: RabbitErrorCode | "network" | "timeout", readonly current?: RabbitProfile) {
    super(code);
    this.name = "RabbitsClientError";
  }
}

/** A mutation either succeeds or reports the server's current profile for "Use mine / Use theirs". */
export type RabbitMutation = { ok: true; profile: RabbitProfile } | { ok: false; conflict: RabbitProfile };

export interface RabbitsClient {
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
  /** One-click approve (FR-15) through the existing bot interaction route; it admits the continuation once. */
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

/** Sends a mutation; a 409 resolves to the server's current profile rather than throwing. */
export type RabbitsSender = (method: "POST" | "PATCH" | "DELETE", path: string, body: unknown) => Promise<unknown>;

/** Sends a GET for a gateway path and resolves its parsed JSON body; throws RabbitsClientError. */
export type RabbitsTransport = (path: string, signal?: AbortSignal) => Promise<unknown>;

const ArchivedSchema = z.strictObject({ archived: z.literal(true) });
const RelationshipResponseSchema = z.strictObject({ relationship: RabbitRelationshipSchema });
const CardResponseSchema = z.strictObject({ card: WarrenCardSchema });
const LifeEventsSchema = z.strictObject({ events: z.array(RabbitLifeEventSchema).max(32) });

export function createRabbitsClient(options: {
  baseUrl?: string;
  fetch?: typeof fetch;
  headers?: () => Record<string, string>;
  timeoutMs?: number;
  /** A host transport (e.g. Electron's authenticated gateway client) instead of fetch. */
  transport?: RabbitsTransport;
  /** A host sender for mutations; required with `transport`. */
  sender?: RabbitsSender;
} = {}): RabbitsClient {
  const fetchSender: RabbitsSender = async (method, path, body) => {
    let response: Response;
    try {
      response = await (options.fetch ?? fetch)(`${options.baseUrl ?? ""}${path}`, {
        method,
        headers: { accept: "application/json", "content-type": "application/json", ...(options.headers?.() ?? {}) },
        credentials: "include",
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(options.timeoutMs ?? RABBITS_REQUEST_TIMEOUT_MS),
      });
    } catch (error: unknown) {
      throw new RabbitsClientError(error instanceof DOMException && error.name === "TimeoutError" ? "timeout" : "network");
    }
    const payload: unknown = await response.json().catch((error: unknown) => {
      console.warn("[rabbits] response was not JSON", error instanceof Error ? error.name : "UnknownError");
      return null;
    });
    if (response.status === 409) {
      const conflict = RabbitConflictBodySchema.safeParse(payload);
      throw new RabbitsClientError("conflict", conflict.success ? conflict.data.current : undefined);
    }
    if (!response.ok) {
      const parsed = RabbitErrorBodySchema.safeParse(payload);
      throw new RabbitsClientError(parsed.success ? parsed.data.code : "unavailable");
    }
    return payload;
  };
  const send = options.sender ?? fetchSender;
  const deleteRequest = (path: string) => send("DELETE", path, {});
  const id = (value: string) => encodeURIComponent(value);
  const parse = <S extends z.ZodType>(schema: S, value: unknown): z.infer<S> => {
    const parsed = schema.safeParse(value);
    if (!parsed.success) throw new RabbitsClientError("unavailable");
    return parsed.data;
  };
  const mutate = async (rabbitId: string, method: "POST" | "PATCH", path: string, body: unknown): Promise<RabbitMutation> => {
    try {
      return { ok: true, profile: parse(RabbitProfileResponseSchema, await send(method, path, body)).profile };
    } catch (error: unknown) {
      if (!(error instanceof RabbitsClientError) || error.code !== "conflict") throw error;
      // Some host transports drop the 409 body; read the current profile instead.
      const current = error.current ?? parse(RabbitProfileResponseSchema, await request(`/api/rabbits/${id(rabbitId)}/profile`)).profile;
      return { ok: false, conflict: current };
    }
  };
  const fetchTransport: RabbitsTransport = async (path, signal) => {
    const timeout = AbortSignal.timeout(options.timeoutMs ?? RABBITS_REQUEST_TIMEOUT_MS);
    const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
    let response: Response;
    try {
      response = await (options.fetch ?? fetch)(`${options.baseUrl ?? ""}${path}`, {
        headers: { accept: "application/json", ...(options.headers?.() ?? {}) },
        credentials: "include",
        signal: combined,
      });
    } catch (error: unknown) {
      if (timeout.aborted) throw new RabbitsClientError("timeout");
      if (error instanceof DOMException && error.name === "AbortError") throw error;
      throw new RabbitsClientError("network");
    }
    const body: unknown = await response.json().catch((error: unknown) => {
      console.warn("[rabbits] response was not JSON", error instanceof Error ? error.name : "UnknownError");
      return null;
    });
    if (!response.ok) {
      const parsed = RabbitErrorBodySchema.safeParse(body);
      throw new RabbitsClientError(parsed.success ? parsed.data.code : "unavailable");
    }
    return body;
  };
  const request = options.transport ?? fetchTransport;
  return {
    async list(query = {}, signal) {
      const params = new URLSearchParams();
      if (query.cursor) params.set("cursor", query.cursor);
      if (query.limit) params.set("limit", String(query.limit));
      if (query.default) params.set("default", "true");
      if (query.employee !== undefined) params.set("employee", String(query.employee));
      const suffix = params.size ? `?${params}` : "";
      const parsed = RabbitListResponseSchema.safeParse(await request(`/api/rabbits${suffix}`, signal));
      if (!parsed.success) throw new RabbitsClientError("unavailable");
      return parsed.data;
    },
    async profile(rabbitId, signal) {
      return parse(RabbitProfileResponseSchema, await request(`/api/rabbits/${id(rabbitId)}/profile`, signal)).profile;
    },
    update: (rabbitId, patch) => mutate(rabbitId, "PATCH", `/api/rabbits/${id(rabbitId)}`, patch),
    pause: (rabbitId, baseRevision, until) => mutate(rabbitId, "POST", `/api/rabbits/${id(rabbitId)}/pause`, until ? { baseRevision, until } : { baseRevision }),
    setAutonomy: (rabbitId, input) => mutate(rabbitId, "POST", `/api/rabbits/${id(rabbitId)}/autonomy`, input),
    resume: (rabbitId, baseRevision) => mutate(rabbitId, "POST", `/api/rabbits/${id(rabbitId)}/resume`, { baseRevision }),
    async archive(rabbitId, baseRevision) {
      parse(ArchivedSchema, await send("POST", `/api/rabbits/${id(rabbitId)}/archive`, { baseRevision }));
    },
    async unarchive(rabbitId) {
      return parse(RabbitProfileResponseSchema, await send("POST", `/api/rabbits/${id(rabbitId)}/unarchive`, {})).profile;
    },
    relationships: {
      async list(signal) {
        return parse(RabbitRelationshipListResponseSchema, await request("/api/rabbits/relationships", signal)).relationships;
      },
      async add(input) {
        return parse(RelationshipResponseSchema, await send("POST", "/api/rabbits/relationships",
          { from: { kind: "rabbit", ref: input.fromRabbitId }, to: { kind: "rabbit", ref: input.toRabbitId }, kind: input.kind })).relationship;
      },
      async remove(relationshipId) {
        await deleteRequest(`/api/rabbits/relationships/${id(relationshipId)}`);
      },
    },
    warrens: {
      async list(signal) {
        return parse(WarrenListResponseSchema, await request("/api/rabbits/warrens", signal)).warrens;
      },
      async create(input) {
        return parse(WarrenResponseSchema, await send("POST", "/api/rabbits/warrens", input)).warren;
      },
      async get(warrenId, signal) {
        return parse(WarrenResponseSchema, await request(`/api/rabbits/warrens/${id(warrenId)}`, signal)).warren;
      },
      async remove(warrenId, baseRevision) {
        await send("DELETE", `/api/rabbits/warrens/${id(warrenId)}`, { baseRevision });
      },
      async addMember(warrenId, baseRevision, member) {
        return parse(WarrenResponseSchema, await send("POST", `/api/rabbits/warrens/${id(warrenId)}/members`, { baseRevision, member })).warren;
      },
      async addCard(warrenId, input) {
        return parse(CardResponseSchema, await send("POST", `/api/rabbits/warrens/${id(warrenId)}/cards`, input)).card;
      },
      async moveCard(warrenId, cardId, input) {
        return parse(CardResponseSchema, await send("PATCH", `/api/rabbits/warrens/${id(warrenId)}/cards/${id(cardId)}`, input)).card;
      },
      async removeCard(warrenId, cardId, baseRevision) {
        await send("DELETE", `/api/rabbits/warrens/${id(warrenId)}/cards/${id(cardId)}`, { baseRevision });
      },
      async addMemory(warrenId, text) {
        return parse(WarrenResponseSchema, await send("POST", `/api/rabbits/warrens/${id(warrenId)}/memory`, { text })).warren;
      },
    },
    async routineDay(date, tz, signal) {
      const day = parse(RabbitRoutineDayResponseSchema, await request(`/api/rabbits/routine?date=${encodeURIComponent(date)}&tz=${encodeURIComponent(tz)}`, signal));
      return { blocks: day.blocks, frequent: day.frequent };
    },
    async templates(signal) {
      return parse(RabbitTemplateListResponseSchema, await request("/api/rabbits/templates", signal)).templates;
    },
    async needsYou(rabbitId, signal) {
      return parse(RabbitNeedsYouResponseSchema, await request(`/api/rabbits/${id(rabbitId)}/needs/items`, signal)).items;
    },
    async approve(item) {
      await send("POST", `/api/chats/${id(item.chatId)}/interactions/${id(item.interactionId)}/resolve`,
        { kind: "approval", baseRevision: item.baseRevision, decision: "approve" });
    },
    async grantNeed(rabbitId, itemId, baseRevision) {
      try {
        return { ok: true, profile: parse(RabbitNeedGrantResponseSchema, await send("POST", `/api/rabbits/${id(rabbitId)}/needs/items/${id(itemId)}/grant`, { baseRevision })).profile };
      } catch (error: unknown) {
        if (!(error instanceof RabbitsClientError) || error.code !== "conflict") throw error;
        const current = error.current ?? parse(RabbitProfileResponseSchema, await request(`/api/rabbits/${id(rabbitId)}/profile`)).profile;
        return { ok: false, conflict: current };
      }
    },
    async snoozeNeed(rabbitId, itemId) {
      return parse(RabbitNeedSnoozeResponseSchema, await send("POST", `/api/rabbits/${id(rabbitId)}/needs/items/${id(itemId)}/snooze`, {}));
    },
    async skills(rabbitId, signal) {
      return parse(RabbitSkillsResponseSchema, await request(`/api/rabbits/${id(rabbitId)}/skills`, signal)).skills;
    },
    async activity(rabbitId, cursor, signal) {
      return parse(RabbitActivityResponseSchema, await request(`/api/rabbits/${id(rabbitId)}/activity${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ""}`, signal));
    },
    async runDetail(rabbitId, taskId, signal) {
      return parse(RabbitRunDetailSchema, await request(`/api/rabbits/${id(rabbitId)}/activity/${id(taskId)}`, signal));
    },
    async lifeEvents(rabbitId, signal) {
      return parse(LifeEventsSchema, await request(`/api/rabbits/${id(rabbitId)}/life-events`, signal)).events;
    },
    drafts: {
      async create(input) {
        return parse(HatchDraftResponseSchema, await send("POST", "/api/rabbits/drafts", { source: "blank", ...input })).draft;
      },
      async update(draftId, input) {
        return parse(HatchDraftResponseSchema, await send("PATCH", `/api/rabbits/drafts/${id(draftId)}`, input)).draft;
      },
      async hatch(draftId, input) {
        return parse(HatchCommitResponseSchema, await send("POST", `/api/rabbits/drafts/${id(draftId)}/hatch`, input));
      },
      async list(signal, query) {
        const suffix = query?.templateId ? `?templateId=${encodeURIComponent(query.templateId)}` : "";
        return parse(HatchDraftListResponseSchema, await request(`/api/rabbits/drafts${suffix}`, signal)).drafts;
      },
      async get(draftId, signal) {
        return parse(HatchDraftResponseSchema, await request(`/api/rabbits/drafts/${id(draftId)}`, signal)).draft;
      },
      async discard(draftId, baseRevision) {
        await send("DELETE", `/api/rabbits/drafts/${id(draftId)}`, { baseRevision });
      },
    },
    memory: {
      async list(rabbitId, signal) {
        return parse(RabbitMemoryListResponseSchema, await request(`/api/rabbits/${id(rabbitId)}/memory`, signal)).items;
      },
      async pin(rabbitId, itemId, baseRevision, pinned) {
        return parse(RabbitMemoryItemResponseSchema, await send("POST", `/api/rabbits/${id(rabbitId)}/memory/${id(itemId)}/${pinned ? "pin" : "unpin"}`, { baseRevision })).item;
      },
      async edit(rabbitId, itemId, baseRevision, content) {
        return parse(RabbitMemoryItemResponseSchema, await send("PATCH", `/api/rabbits/${id(rabbitId)}/memory/${id(itemId)}`, { baseRevision, content })).item;
      },
    },
    async get(rabbitId, signal) {
      const parsed = RabbitGetResponseSchema.safeParse(await request(`/api/rabbits/${encodeURIComponent(rabbitId)}`, signal));
      if (!parsed.success) throw new RabbitsClientError("unavailable");
      return parsed.data.rabbit;
    },
  };
}
