// swarm-stub: @matrix-os/client/brain from WS-2 (packages/client base). The integrator moves this
// file to packages/client/src/brain/ once WS-2's package lands; the interface stays the same.
import { z } from "zod/v4";
import {
  BrainAskResultSchema, BrainAskSourceSchema, BrainCaptureSchema, BrainDailyResponseSchema, BrainDetectionSchema,
  type BrainAskRequest, type BrainAskResult, type BrainAskSource, type BrainCapture, type BrainCaptureInput,
  type BrainDailyResponse, type BrainDetection,
  BrainBacklinksSchema, BrainIndexStateSchema, BrainLinkMentionsResultSchema, BrainMoveNoteResultSchema, BrainSearchResponseSchema,
  type BrainBacklinks, type BrainIndexState, type BrainLinkMentionsResult, type BrainMoveNoteResult, type BrainSearchResponse,
  BrainConflictBodySchema, BrainDeleteNoteResultSchema, BrainEventSchema, BrainNoteSchema, BrainRestoreNoteResultSchema,
  BrainStatusSchema, BrainTreePageSchema, BrainWriteNoteResultSchema, BrainErrorCodeSchema,
  type BrainDeleteNoteResult, type BrainErrorCode, type BrainEvent, type BrainNote, type BrainStatus, type BrainTreePage,
  type BrainWriteNoteRequest, type BrainWriteNoteResult,
  BrainGraphSchema, BrainPrivacyFactsSchema, BrainSettingsSchema,
  type BrainGraph, type BrainGraphNodeType, type BrainPrivacyFacts, type BrainSettings,
} from "@matrix-os/contracts/brain";
import { createOnboardingClient, type OnboardingClient } from "../brain-onboarding/onboarding-client.js";
import { createSourcesClient, type BrainSourcesClient } from "./sources/sources-client.js";

/** A failed Brain request. `code` is one of the allowlisted Brain codes or `undefined`. */
export class BrainRequestError extends Error {
  constructor(readonly status: number, readonly code: BrainErrorCode | undefined) {
    super(code ?? `http_${status}`);
    this.name = "BrainRequestError";
  }
}

/** A save lost an optimistic-concurrency race. `current` is the note as it is now (null if it was deleted). */
export class BrainConflictError extends Error {
  constructor(readonly current: BrainNote | null) {
    super("conflict");
    this.name = "BrainConflictError";
  }
}

/** The raw HTTP surface a Brain client needs. Each host (Web shell, Electron) supplies its own. */
export type BrainFetch = (path: string, init: { method: string; body?: string; signal?: AbortSignal }) => Promise<Response>;

export interface BrainStreamHandlers {
  /** The stream answered 200 and is open. */
  onOpen?(): void;
  onEvent(event: BrainEvent): void;
  onHeartbeat(at: string): void;
  onResyncRequired(): void;
  onError(): void;
}

export interface BrainGraphQuery {
  focus?: string;
  depth: number;
  types: readonly BrainGraphNodeType[];
  orphans: boolean;
}

export function graphQueryString(query: BrainGraphQuery): string {
  const params = new URLSearchParams();
  if (query.focus) params.set("focus", query.focus);
  params.set("depth", String(query.depth));
  if (query.types.length > 0) params.set("types", query.types.join(","));
  params.set("orphans", String(query.orphans));
  return params.toString();
}

export interface BrainClient {
  /** Her onboarding over the same transport; optional so test fakes can omit it. */
  onboarding?: OnboardingClient;
  /** Gmail/Calendar sources (consent, status, Forget); optional so test fakes can omit it. */
  sources?: BrainSourcesClient;
  status(): Promise<BrainStatus>;
  vault: {
    tree(dir?: string, cursor?: string): Promise<BrainTreePage>;
    read(path: string): Promise<BrainNote>;
    write(input: BrainWriteNoteRequest): Promise<BrainWriteNoteResult>;
    remove(path: string): Promise<BrainDeleteNoteResult>;
    restore(input: { trashPath: string; entryId: string }): Promise<{ path: string }>;
    /** Renames or moves a note; inbound links are rewritten. Rejects with a 409 BrainRequestError when `baseEtag` is stale. */
    move(input: { from: string; to: string; baseEtag: string }): Promise<BrainMoveNoteResult>;
  };
  notes: {
    backlinks(path: string): Promise<BrainBacklinks>;
    /** "Link all" in one source note, as one etag-checked write. */
    linkMentions(input: { sourcePath: string; targetPath: string; baseEtag: string }): Promise<BrainLinkMentionsResult>;
  };
  search(q: string, limit?: number): Promise<BrainSearchResponse>;
  index(): Promise<BrainIndexState>;
  graph(query: BrainGraphQuery, signal?: AbortSignal): Promise<BrainGraph>;
  /** Pause and resume are revision-checked; a stale revision rejects with code "conflict". */
  settings: {
    get(): Promise<BrainSettings>;
    pause(baseRevision: number): Promise<BrainSettings>;
    resume(baseRevision: number): Promise<BrainSettings>;
  };
  privacy(): Promise<BrainPrivacyFacts>;
  daily: {
    get(date: string): Promise<BrainDailyResponse>;
    /** Creates the day's note from Templates/Daily.md once, then returns it. */
    open(date: string): Promise<BrainDailyResponse>;
  };
  captures: {
    /** Idempotent by `clientCaptureId`: a replay returns the first capture with `replayed: true`. */
    create(input: BrainCaptureInput): Promise<BrainCapture>;
    undo(id: string): Promise<BrainCapture>;
    detect(input: { text: string; localDate?: string }): Promise<BrainDetection>;
  };
  /** Retrieval only: the sources an answer would use, shown before the answer arrives. */
  askSources(input: BrainAskRequest, signal?: AbortSignal): Promise<{ sources: BrainAskSource[]; searched: Record<string, number> }>;
  ask(input: BrainAskRequest, signal?: AbortSignal): Promise<BrainAskResult>;
  events: {
    /** Opens the ordered event stream from `after`. Returns a close function. */
    subscribe(after: string | undefined, handlers: BrainStreamHandlers): () => void;
  };
}

const REQUEST_TIMEOUT_MS = 15_000;
/** Ask waits for a model (30 s on the gateway) plus retrieval. */
export const BRAIN_ASK_TRANSPORT_TIMEOUT_MS = 40_000;
const AskSourcesSchema = z.object({ sources: z.array(BrainAskSourceSchema), searched: z.record(z.string(), z.number().int().nonnegative()) });

async function readError(response: Response): Promise<BrainRequestError> {
  let code: BrainErrorCode | undefined;
  try {
    const body: unknown = await response.json();
    const parsed = BrainErrorCodeSchema.safeParse((body as { code?: unknown } | null)?.code);
    code = parsed.success ? parsed.data : undefined;
  } catch (error: unknown) {
    if (!(error instanceof SyntaxError) && !(error instanceof TypeError)) throw error;
  }
  return new BrainRequestError(response.status, code);
}

export interface BrainClientOptions {
  fetch: BrainFetch;
  /** Opens a long-lived `text/event-stream` response. Hosts without one pass undefined, and live events stay off. */
  openStream?: (path: string, signal: AbortSignal) => Promise<Response>;
}

/** Bounded SSE frame parser: returns complete frames and keeps the remainder. */
export function parseSseFrames(buffer: string): { frames: Array<{ event: string; data: string }>; rest: string } {
  const frames: Array<{ event: string; data: string }> = [];
  let rest = buffer.replace(/\r\n/g, "\n");
  let index = rest.indexOf("\n\n");
  while (index !== -1) {
    const raw = rest.slice(0, index);
    rest = rest.slice(index + 2);
    let event = "message";
    const data: string[] = [];
    for (const line of raw.split("\n")) {
      if (line.startsWith("event:")) event = line.slice(6).trim();
      else if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /, ""));
    }
    if (data.length > 0 || event !== "message") frames.push({ event, data: data.join("\n") });
    index = rest.indexOf("\n\n");
  }
  return { frames, rest };
}

const MAX_SSE_BUFFER = 64 * 1024;

export function createBrainClient(options: BrainClientOptions): BrainClient {
  async function call<T>(method: string, path: string, parse: (value: unknown) => T, body?: unknown, timeoutMs = REQUEST_TIMEOUT_MS, signal?: AbortSignal): Promise<T> {
    const timeout = AbortSignal.timeout(timeoutMs);
    const response = await options.fetch(path, {
      method,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    if (response.status === 409 && method === "PUT") {
      const conflict = BrainConflictBodySchema.safeParse(await response.json());
      throw new BrainConflictError(conflict.success ? conflict.data.current : null);
    }
    if (!response.ok) throw await readError(response);
    return parse(await response.json());
  }
  const q = (path: string) => `path=${encodeURIComponent(path)}`;
  return {
    onboarding: createOnboardingClient(options.fetch),
    sources: createSourcesClient(options.fetch),
    status: () => call("GET", "/api/brain/status", (value) => BrainStatusSchema.parse(value)),
    vault: {
      tree: (dir = "", cursor) => call("GET",
        `/api/brain/vault/tree?dir=${encodeURIComponent(dir)}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`,
        (value) => BrainTreePageSchema.parse(value)),
      read: (path) => call("GET", `/api/brain/notes?${q(path)}`, (value) => BrainNoteSchema.parse(value)),
      write: (input) => call("PUT", "/api/brain/notes", (value) => BrainWriteNoteResultSchema.parse(value), input),
      remove: (path) => call("DELETE", `/api/brain/notes?${q(path)}`, (value) => BrainDeleteNoteResultSchema.parse(value)),
      restore: (input) => call("POST", "/api/brain/notes/restore", (value) => BrainRestoreNoteResultSchema.parse(value), input),
      move: (input) => call("POST", "/api/brain/notes/move", (value) => BrainMoveNoteResultSchema.parse(value), input),
    },
    notes: {
      backlinks: (path) => call("GET", `/api/brain/notes/backlinks?${q(path)}`, (value) => BrainBacklinksSchema.parse(value)),
      linkMentions: (input) => call("POST", "/api/brain/notes/link-mentions", (value) => BrainLinkMentionsResultSchema.parse(value), input),
    },
    search: (query, limit = 20) => call("GET", `/api/brain/search?q=${encodeURIComponent(query)}&limit=${limit}`,
      (value) => BrainSearchResponseSchema.parse(value)),
    index: () => call("GET", "/api/brain/index", (value) => BrainIndexStateSchema.parse(value)),
    graph: (query, signal) => call("GET", `/api/brain/graph?${graphQueryString(query)}`, (value) => BrainGraphSchema.parse(value), undefined, REQUEST_TIMEOUT_MS, signal),
    settings: {
      get: () => call("GET", "/api/brain/settings", (value) => BrainSettingsSchema.parse(value)),
      pause: (baseRevision) => call("POST", "/api/brain/pause", (value) => BrainSettingsSchema.parse(value), { baseRevision }),
      resume: (baseRevision) => call("POST", "/api/brain/resume", (value) => BrainSettingsSchema.parse(value), { baseRevision }),
    },
    privacy: () => call("GET", "/api/brain/privacy", (value) => BrainPrivacyFactsSchema.parse(value)),
    daily: {
      get: (date) => call("GET", `/api/brain/daily/${encodeURIComponent(date)}`, (value) => BrainDailyResponseSchema.parse(value)),
      open: (date) => call("POST", `/api/brain/daily/${encodeURIComponent(date)}`, (value) => BrainDailyResponseSchema.parse(value)),
    },
    captures: {
      create: (input) => call("POST", "/api/brain/captures", (value) => BrainCaptureSchema.parse(value), input),
      undo: (id) => call("POST", `/api/brain/captures/${encodeURIComponent(id)}/undo`, (value) => BrainCaptureSchema.parse(value)),
      detect: (input) => call("POST", "/api/brain/captures/detect", (value) => BrainDetectionSchema.parse(value), input),
    },
    askSources: (input, signal) => call("POST", "/api/brain/ask/sources", (value) => AskSourcesSchema.parse(value), input, REQUEST_TIMEOUT_MS, signal),
    ask: (input, signal) => call("POST", "/api/brain/ask", (value) => BrainAskResultSchema.parse(value), input, BRAIN_ASK_TRANSPORT_TIMEOUT_MS, signal),
    events: {
      subscribe(after, handlers) {
        if (!options.openStream) return () => undefined;
        const controller = new AbortController();
        const path = `/api/brain/events${after ? `?after=${encodeURIComponent(after)}` : ""}`;
        const dispatch = (frame: { event: string; data: string }) => {
          if (frame.event === "heartbeat") handlers.onHeartbeat(frame.data);
          else if (frame.event === "resync_required") handlers.onResyncRequired();
          else if (frame.event === "brain") {
            let data: unknown;
            try { data = JSON.parse(frame.data); } catch (error: unknown) {
              if (error instanceof SyntaxError) return;
              throw error;
            }
            const event = BrainEventSchema.safeParse(data);
            if (event.success) handlers.onEvent(event.data);
          }
        };
        void (async () => {
          const response = await options.openStream!(path, controller.signal);
          if (!response.ok || !response.body) throw new BrainRequestError(response.status, undefined);
          handlers.onOpen?.();
          const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
          let buffer = "";
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            buffer += value;
            const parsed = parseSseFrames(buffer);
            buffer = parsed.rest;
            if (buffer.length > MAX_SSE_BUFFER) throw new BrainRequestError(413, "too_large");
            for (const frame of parsed.frames) {
              if (frame.event === "shutdown") { controller.abort(); return; }
              dispatch(frame);
            }
          }
          if (!controller.signal.aborted) handlers.onError();
        })().catch((error: unknown) => {
          if (controller.signal.aborted) return;
          console.warn("[brain] event stream ended:", error instanceof Error ? error.name : typeof error);
          handlers.onError();
        });
        return () => controller.abort();
      },
    },
  };
}
