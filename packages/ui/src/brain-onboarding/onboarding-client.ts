// swarm-stub: @matrix-os/client/brain onboarding ops (WS-2 package base); same shapes as the requested ops.
import { z } from "zod/v4";
import {
  BrainErrorCodeSchema, BrainOnboardingStateSchema, BrainOnboardingSummarySchema, BrainSuggestionSchema, BrainSuggestionsResponseSchema,
  type BrainErrorCode, type BrainNotedChip, type BrainOnboardingStage, type BrainOnboardingState, type BrainOnboardingSummary,
  type BrainSuggestion, type BrainSuggestionsResponse, BrainEntityListSchema, type BrainEntity, BRAIN_ONBOARDING_REVIEWED_MAX,
  BrainOnboardingStateResponseSchema, type BrainSourcesProgress,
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
  analysisProgress?(): Promise<BrainSourcesProgress | undefined>;
  start(): Promise<BrainOnboardingState>;
  answer(sessionId: string, baseRevision: number, text: string): Promise<BrainOnboardingState>;
  updateNoted(sessionId: string, baseRevision: number, noted: BrainNotedChip[]): Promise<BrainOnboardingState>;
  advance(sessionId: string, baseRevision: number, stage: Exclude<BrainOnboardingStage, "done">): Promise<BrainOnboardingState>;
  complete(sessionId: string, baseRevision: number): Promise<BrainOnboardingState>;
  /**
   * C5 "Looks right": writes the person notes, confirms exactly the candidates the owner saw (at the
   * revisions shown), and moves on to suggestions.
   */
  confirmLearned(sessionId: string, baseRevision: number, reviewed: ReadonlyArray<{ id: string; revision: number }>): Promise<BrainOnboardingState & { notesPending?: boolean }>;
  retryPersonNotes(): Promise<{ notesPending: boolean }>;
  /** C5: what Brain learned from sources, still to confirm (all pages, up to the reviewed cap); empty without sources. */
  learnedEntities(): Promise<BrainEntity[]>;
  dismissEntity(id: string, baseRevision: number): Promise<void>;
  suggestions(): Promise<BrainSuggestionsResponse>;
  decide(id: string, decision: "accept" | "not_now" | "undo", baseRevision: number): Promise<BrainSuggestion>;
  summary(): Promise<BrainOnboardingSummary>;
  /** Whether Her can be talked to (WS-14 interview mode is up and Her's brief is registered). */
  voice(): Promise<{ available: boolean; briefId: string | null }>;
}

const SessionEnvelope = z.object({ session: BrainOnboardingStateSchema.nullable() });
const NotesResult = z.object({ notesPending: z.boolean() });
const ConfirmedSession = z.object({ session: BrainOnboardingStateSchema, notesPending: z.boolean().optional() });
const VoiceEnvelope = z.object({ available: z.boolean(), briefId: z.string().regex(/^[a-z0-9-]{1,64}$/).nullable() });

export function createOnboardingClient(fetch: BrainFetch): OnboardingClient {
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
    analysisProgress: () => call("GET", base, value => BrainOnboardingStateResponseSchema.parse(value).progress),
    start: () => call("POST", `${base}/start`, session),
    // A model route may take a few seconds to note chips.
    answer: (sessionId, baseRevision, text) => call("POST", `${base}/answers`, session, { sessionId, baseRevision, text }, 30_000),
    updateNoted: (sessionId, baseRevision, noted) => call("POST", `${base}/noted`, session, { sessionId, baseRevision, noted }),
    advance: (sessionId, baseRevision, stage) => call("POST", `${base}/stage`, session, { sessionId, baseRevision, stage }),
    complete: (sessionId, baseRevision) => call("POST", `${base}/complete`, session, { sessionId, baseRevision }),
    confirmLearned: (sessionId, baseRevision, reviewed) => call("POST", `${base}/learned/confirm`, value => {
      const { session, notesPending } = ConfirmedSession.parse(value);
      return { ...session, notesPending };
    }, {
      sessionId, baseRevision, reviewed: reviewed.slice(0, BRAIN_ONBOARDING_REVIEWED_MAX).map(({ id, revision }) => ({ id, revision })),
    }),
    retryPersonNotes: () => call("POST", `${base}/learned/notes`, value => NotesResult.parse(value), {}),
    learnedEntities: async () => {
      try {
        const entities: BrainEntity[] = [];
        let cursor: string | null = null;
        // Every page, bounded by what one "Looks right" can confirm.
        do {
          const query: string = cursor ? `&cursor=${encodeURIComponent(cursor)}` : "";
          const page = await call("GET", `/api/brain/entities?status=candidate&limit=500${query}`, (value) => BrainEntityListSchema.parse(value));
          entities.push(...page.entities);
          cursor = page.nextCursor;
        } while (cursor && entities.length < BRAIN_ONBOARDING_REVIEWED_MAX);
        return entities.slice(0, BRAIN_ONBOARDING_REVIEWED_MAX);
      } catch (error: unknown) {
        // Personal sources off or not set up yet: C5 simply shows no source groups.
        if (error instanceof OnboardingRequestError && (error.status === 503 || error.status === 404)) return [];
        throw error;
      }
    },
    dismissEntity: async (id, baseRevision) => {
      await call("POST", `/api/brain/entities/${encodeURIComponent(id)}/dismiss`, () => undefined, { baseRevision });
    },
    suggestions: () => call("GET", `${base}/suggestions`, (value) => BrainSuggestionsResponseSchema.parse(value)),
    decide: (id, decision, baseRevision) => call("POST", `${base}/suggestions/${encodeURIComponent(id)}/decision`, (value) => BrainSuggestionSchema.parse(value), { decision, baseRevision }),
    summary: () => call("GET", `${base}/summary`, (value) => BrainOnboardingSummarySchema.parse(value)),
    voice: () => call("GET", `${base}/voice`, (value) => VoiceEnvelope.parse(value)),
  };
}
