import {
  HatchCommitResponseSchema, HatchDraftResponseSchema, RabbitLifeEventSchema, RabbitListResponseSchema, RabbitMemoryListResponseSchema,
  RabbitProfileResponseSchema, RabbitSkillsResponseSchema, RabbitTemplateListResponseSchema,
  type RabbitLifeEvent, type RabbitMemoryItem, type RabbitPatchRequest, type RabbitProfile, type RabbitSkill, type RabbitSummary, type RabbitTemplateSummary,
} from "@matrix-os/contracts/rabbits";
import { z } from "zod/v4";
import { currentBearer } from "@/platform/client";

/**
 * The computer's Rabbits REST routes (gateway `/api/rabbits/*`, spec WS-6). `@matrix-os/client` has no
 * `rabbits.*` namespace yet, so this calls the same origin with the client's bearer, a deadline, and the
 * shared contracts at the boundary. Errors carry a status only; the UI shows its own short copy.
 */
export class RabbitsApiError extends Error {
  constructor(readonly status: number) {
    super(status === 0 ? "Rabbits unreachable" : `Rabbits answered ${status}`);
    this.name = "RabbitsApiError";
  }
}

const TIMEOUT_MS = 10_000;
const RABBIT_ID = /^[A-Za-z0-9_-]{1,128}$/;
const TEMPLATE_ID = /^[a-z0-9][a-z0-9-]{1,47}$/;

async function request<S extends z.ZodType>(schema: S, path: string, init: { method?: "GET" | "POST" | "PATCH"; body?: unknown } = {}): Promise<z.output<S>> {
  let response: Response;
  try {
    const token = await currentBearer();
    response = await fetch(path, {
      method: init.method ?? "GET",
      headers: { authorization: `Bearer ${token}`, ...(init.body !== undefined ? { "content-type": "application/json" } : {}) },
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (error: unknown) {
    console.warn("[rabbits] request failed", path.split("?")[0], error instanceof Error ? error.name : "UnknownError");
    throw new RabbitsApiError(0);
  }
  if (!response.ok) throw new RabbitsApiError(response.status);
  let body: unknown;
  try {
    body = await response.json();
  } catch (error: unknown) {
    console.warn("[rabbits] reply was not JSON", path.split("?")[0], error instanceof Error ? error.name : "UnknownError");
    throw new RabbitsApiError(502);
  }
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    console.warn("[rabbits] reply did not match the contract", path.split("?")[0]);
    throw new RabbitsApiError(502);
  }
  return parsed.data;
}

function rabbitPath(rabbitId: string, rest = ""): string {
  if (!RABBIT_ID.test(rabbitId)) throw new RabbitsApiError(400);
  return `/api/rabbits/${encodeURIComponent(rabbitId)}${rest}`;
}

/** A request id the gateway accepts for idempotent create/hatch (replays return the same rabbit). */
export function clientRequestId(): string {
  return `req_${crypto.randomUUID().replaceAll("-", "")}`;
}

export type HatchInput = { templateId: string } | { name: string; purpose: string };

const LifeEventsSchema =z.object({ events: z.array(RabbitLifeEventSchema).max(50) });

export const rabbitsApi = {
  async list(): Promise<RabbitSummary[]> {
    return (await request(RabbitListResponseSchema, "/api/rabbits?limit=100")).rabbits;
  },
  async profile(rabbitId: string): Promise<RabbitProfile> {
    return (await request(RabbitProfileResponseSchema, rabbitPath(rabbitId, "/profile"))).profile;
  },
  async skills(rabbitId: string): Promise<RabbitSkill[]> {
    return (await request(RabbitSkillsResponseSchema, rabbitPath(rabbitId, "/skills"))).skills;
  },
  async memory(rabbitId: string): Promise<RabbitMemoryItem[]> {
    return (await request(RabbitMemoryListResponseSchema, rabbitPath(rabbitId, "/memory"))).items;
  },
  async lifeEvents(rabbitId: string): Promise<RabbitLifeEvent[]> {
    return (await request(LifeEventsSchema, rabbitPath(rabbitId, "/life-events"))).events;
  },
  async templates(): Promise<RabbitTemplateSummary[]> {
    return (await request(RabbitTemplateListResponseSchema, "/api/rabbits/templates")).templates;
  },
  /** FR-4 edit against the revision the form was opened at; 409 means someone else saved first. */
  async patch(rabbitId: string, patch: Omit<RabbitPatchRequest, "baseRevision">, baseRevision: number): Promise<RabbitProfile> {
    return (await request(RabbitProfileResponseSchema, rabbitPath(rabbitId), { method: "PATCH", body: { ...patch, baseRevision } })).profile;
  },
  async pause(rabbitId: string, baseRevision: number): Promise<void> {
    await request(z.unknown(), rabbitPath(rabbitId, "/pause"), { method: "POST", body: { baseRevision } });
  },
  async resume(rabbitId: string, baseRevision: number): Promise<void> {
    await request(z.unknown(), rabbitPath(rabbitId, "/resume"), { method: "POST", body: { baseRevision } });
  },
  /** Step one of hatching: a draft from a template, or blank with a name and purpose. */
  async createDraft(input: HatchInput, requestId: string): Promise<{ draftId: string; revision: number }> {
    if ("templateId" in input && !TEMPLATE_ID.test(input.templateId)) throw new RabbitsApiError(400);
    const body = "templateId" in input
      ? { clientRequestId: requestId, source: "template", templateId: input.templateId }
      : { clientRequestId: requestId, source: "blank", payload: { name: input.name.trim(), purpose: input.purpose.trim() } };
    const { draft } = await request(HatchDraftResponseSchema, "/api/rabbits/drafts", { method: "POST", body });
    return { draftId: draft.draftId, revision: draft.revision };
  },
  /**
   * Step two: hatch the draft with safe defaults. No `confirmSettings`: this short form shows no
   * autonomy or budget, and only an owner session may confirm those. The same request id replays.
   */
  async commit(draft: { draftId: string; revision: number }, requestId: string): Promise<string> {
    const hatched = await request(HatchCommitResponseSchema, `/api/rabbits/drafts/${encodeURIComponent(draft.draftId)}/hatch`, {
      method: "POST",
      body: { baseRevision: draft.revision, clientRequestId: requestId },
    });
    return hatched.rabbitId;
  },
};
