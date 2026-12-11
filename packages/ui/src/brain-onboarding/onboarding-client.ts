// swarm-stub: Her session operations still use the existing Brain routes.
import { z } from "zod/v4";
import { createMatrixClient, httpTransport, type ComputerClient } from "@matrix-os/client";
import {
  BrainErrorCodeSchema, BrainOnboardingStateSchema, BrainOnboardingSummarySchema, BrainSuggestionSchema, BrainSuggestionsResponseSchema,
  type BrainErrorCode, type BrainNotedChip, type BrainOnboardingStage, type BrainOnboardingState, type BrainOnboardingSummary,
  type BrainSuggestion, type BrainSuggestionsResponse, type BrainEntity,
} from "@matrix-os/contracts/brain";
import type { BrainFetch } from "../brain/brain-client.js";

export class OnboardingRequestError extends Error {
  constructor(readonly status: number, readonly code: BrainErrorCode | undefined, readonly current?: unknown) {
    super(code ?? `http_${status}`);
    this.name = "OnboardingRequestError";
  }
}

export interface OnboardingClient {
  get(): Promise<BrainOnboardingState | null>;
  start(): Promise<BrainOnboardingState>;
  answer(sessionId: string, baseRevision: number, text: string): Promise<BrainOnboardingState>;
  updateNoted(sessionId: string, baseRevision: number, noted: BrainNotedChip[]): Promise<BrainOnboardingState>;
  advance(sessionId: string, baseRevision: number, stage: Exclude<BrainOnboardingStage, "done">): Promise<BrainOnboardingState>;
  complete(sessionId: string, baseRevision: number): Promise<BrainOnboardingState>;
  /** C5 "Looks right": writes the person notes and moves on to suggestions. */
  confirmLearned(sessionId: string, baseRevision: number): Promise<BrainOnboardingState>;
  /** C5: what Brain learned from sources, still to confirm; empty when there are no sources yet. */
  learnedEntities(): Promise<BrainEntity[]>;
  dismissEntity(id: string, baseRevision: number): Promise<void>;
  suggestions(): Promise<BrainSuggestionsResponse>;
  decide(id: string, decision: "accept" | "not_now" | "undo", baseRevision: number): Promise<BrainSuggestion>;
  summary(): Promise<BrainOnboardingSummary>;
  /** Whether Her can be talked to (WS-14 interview mode is up and Her's brief is registered). */
  voice(): Promise<{ available: boolean; briefId: string | null }>;
}

const SessionEnvelope = z.object({ session: BrainOnboardingStateSchema.nullable() });
const VoiceEnvelope = z.object({ available: z.boolean(), briefId: z.string().regex(/^[a-z0-9-]{1,64}$/).nullable() });

export type OnboardingEntityClient = ComputerClient["brain"]["entities"];

/** Use the same selected-computer transport when the generic Brain client supplies only fetch. */
function entitiesOverFetch(fetch: BrainFetch): OnboardingEntityClient {
  const auth = { kind: "session" } as const;
  const gatewayTransport = httpTransport({ baseUrl: "", auth, fetch: (path, init) => fetch(String(path), {
    method: init?.method ?? "POST",
    ...(typeof init?.body === "string" ? { body: init.body } : {}),
    ...(init?.signal ? { signal: init.signal } : {}),
  }) });
  return createMatrixClient({ platformUrl: "", auth, gatewayTransport }).brain.entities;
}

export function createOnboardingClient(fetch: BrainFetch, entities = entitiesOverFetch(fetch)): OnboardingClient {
  async function call<T>(method: string, path: string, parse: (value: unknown) => T, body?: unknown, timeoutMs = 20_000): Promise<T> {
    const response = await fetch(path, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(timeoutMs) });
    if (!response.ok) {
      let code: BrainErrorCode | undefined;
      let current: unknown;
      try {
        const payload = (await response.json()) as { code?: unknown; session?: unknown; suggestion?: unknown };
        const parsed = BrainErrorCodeSchema.safeParse(payload.code);
        code = parsed.success ? parsed.data : undefined;
        current = payload.session ?? payload.suggestion;
      } catch (error: unknown) {
        if (!(error instanceof SyntaxError) && !(error instanceof TypeError)) throw error;
      }
      throw new OnboardingRequestError(response.status, code, current);
    }
    return parse(await response.json());
  }
  const session = (value: unknown) => {
    const parsed = SessionEnvelope.parse(value).session;
    if (!parsed) throw new OnboardingRequestError(404, "not_found");
    return parsed;
  };
  const base = "/api/brain/onboarding";
  return {
    get: () => call("GET", base, (value) => SessionEnvelope.parse(value).session),
    start: () => call("POST", `${base}/start`, session),
    // A model route may take a few seconds to note chips.
    answer: (sessionId, baseRevision, text) => call("POST", `${base}/answers`, session, { sessionId, baseRevision, text }, 30_000),
    updateNoted: (sessionId, baseRevision, noted) => call("POST", `${base}/noted`, session, { sessionId, baseRevision, noted }),
    advance: (sessionId, baseRevision, stage) => call("POST", `${base}/stage`, session, { sessionId, baseRevision, stage }),
    complete: (sessionId, baseRevision) => call("POST", `${base}/complete`, session, { sessionId, baseRevision }),
    confirmLearned: (sessionId, baseRevision) => call("POST", `${base}/learned/confirm`, session, { sessionId, baseRevision }),
    learnedEntities: async () => {
      const result = await entities.list({ status: "candidate" });
      return result.state === "disabled" ? [] : result.entities;
    },
    dismissEntity: async (id, baseRevision) => {
      await entities.dismiss({ id, baseRevision });
    },
    suggestions: () => call("GET", `${base}/suggestions`, (value) => BrainSuggestionsResponseSchema.parse(value)),
    decide: (id, decision, baseRevision) => call("POST", `${base}/suggestions/${encodeURIComponent(id)}/decision`, (value) => BrainSuggestionSchema.parse(value), { decision, baseRevision }),
    summary: () => call("GET", `${base}/summary`, (value) => BrainOnboardingSummarySchema.parse(value)),
    voice: () => call("GET", `${base}/voice`, (value) => VoiceEnvelope.parse(value)),
  };
}
