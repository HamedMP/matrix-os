import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod/v4";
import {
  BrainEventsQuerySchema, BrainNotePathSchema, BrainRestoreNoteRequestSchema, BrainTreeQuerySchema,
  BrainPauseRequestSchema, BrainWriteNoteRequestSchema, type BrainEvent, type BrainPrivacyFacts,
  BRAIN_ASK_MAX_SNIPPETS, BRAIN_ASK_SNIPPET_MAX_CHARS, BRAIN_NOTE_MAX_BYTES, type BrainIndexState, type BrainStatus,
} from "@matrix-os/contracts/brain";
import {
  isRequestPrincipalError, mapRequestPrincipalError, requireRequestPrincipal, type PrincipalRuntimeConfig,
} from "../request-principal.js";
import { OwnerFileLockBusyError, OwnerFileMutationBusyError } from "../owner-file-mutations.js";
import { BrainError, brainErrorResponse } from "./errors.js";
import type { BrainEventBus } from "./events.js";
import type { BrainFeatureGate } from "./flags.js";
import { BrainNoteConflict, type VaultService } from "./vault-service.js";
import { createBrainIndexRoutes, type BrainIndexRuntime } from "./search/routes.js";
import { createBrainCaptureRoutes, type BrainCaptureRuntime } from "./capture-routes.js";
import { createBrainAskRoutes } from "./ask/routes.js";
import { BrainSettingsConflict, type BrainSettingsService } from "./settings-service.js";
import type { BrainAnswerPort } from "./ask/service.js";
import { createBrainOnboardingRoutes } from "./onboarding/routes.js";
import { createBrainSourceRoutes } from "./sources/routes.js";
import type { BrainSourcesService } from "./sources/service.js";
import { createBrainEntityRoutes } from "./entities/routes.js";
import { BrainEntityConflict, type BrainEntityRepository } from "./entities/repository.js";
import { BrainOnboardingConflict, type BrainOnboardingService } from "./onboarding/session-repository.js";
import { BrainSuggestionConflict, type BrainSuggestionService } from "./onboarding/suggestions.js";
import type { HerVoiceBridge } from "./onboarding/her-voice.js";

/** The started Brain services. Null when startup failed: every route then answers 503 `unavailable`. */
export interface BrainRuntime {
  vault: VaultService;
  events: BrainEventBus;
  /** Null when the index could not start; vault routes still work and search answers 503. */
  index: (BrainIndexRuntime & { state(): BrainIndexState }) | null;
  capture: BrainCaptureRuntime;
  /** Null when there is no owner id (misconfigured computer); pause and privacy then answer 503. */
  settings: BrainSettingsService | null;
  answer: BrainAnswerPort | null;
  onboarding: { sessions: BrainOnboardingService; suggestions: BrainSuggestionService; voice: HerVoiceBridge | null } | null;
  /** What Brain learned from sources (7B-L2); null without a database or owner. */
  entities: BrainEntityRepository | null;
  sources: BrainSourcesService | null;
  googleAskEnabled: boolean;
}

export interface BrainRouteOptions {
  runtime: () => BrainRuntime | null;
  flags: BrainFeatureGate;
  /** Owners of this computer. Brain is the owner's; nobody else reaches it. */
  ownerIds: readonly string[];
  computerName: () => string;
  principalConfig?: Partial<PrincipalRuntimeConfig>;
  now?: () => Date;
}

/** Six wire bytes per decoded byte for JSON escapes, plus the path and request envelope. */
const NOTE_PUT_LIMIT = 6 * BRAIN_NOTE_MAX_BYTES + 64 * 1024;
/** Frames waiting for a slow event-stream client before it is disconnected. */
export const SSE_QUEUE_MAX_BYTES = 256 * 1024;
const SMALL_LIMIT = 16 * 1024;
const DELETE_LIMIT = 1024;

const tooLarge = (c: Context) => c.json(brainErrorResponse("too_large").body, 413);

export function createBrainRoutes(options: BrainRouteOptions): Hono {
  const app = new Hono();
  const now = options.now ?? (() => new Date());

  app.onError((caught, c) => {
    const error: unknown = caught;
    if (isRequestPrincipalError(error)) {
      const mapped = mapRequestPrincipalError(error, "Brain unavailable");
      if (mapped.log) console.warn("[brain] principal initialization failed");
      return c.json(mapped.body, mapped.status);
    }
    if (error instanceof BrainSuggestionConflict) {
      return c.json({ ...brainErrorResponse("conflict").body, suggestion: error.current }, 409);
    }
    if (error instanceof BrainOnboardingConflict) {
      return c.json({ ...brainErrorResponse("conflict").body, session: error.current }, 409);
    }
    if (error instanceof BrainSettingsConflict) {
      return c.json({ ...brainErrorResponse("conflict").body, current: error.current }, 409);
    }
    if (error instanceof BrainEntityConflict) {
      return c.json({ ...brainErrorResponse("conflict").body, current: error.current }, 409);
    }
    if (error instanceof BrainNoteConflict) {
      return c.json({ ...brainErrorResponse("conflict").body, current: error.current }, 409);
    }
    const code = error instanceof BrainError ? error.code
      : error instanceof z.ZodError || error instanceof SyntaxError ? "invalid"
        : error instanceof OwnerFileMutationBusyError || error instanceof OwnerFileLockBusyError ? "capacity" : "unavailable";
    if (code === "unavailable") console.warn("[brain] request failed:", error instanceof Error ? error.name : typeof error);
    const mapped = brainErrorResponse(code);
    return c.json(mapped.body, mapped.status as 400);
  });

  // Gate, then identity, before any body is read.
  app.use("*", async (c, next) => {
    if (!(await options.flags.isEnabled("studio_v2_brain"))) throw new BrainError("unavailable");
    const principal = requireRequestPrincipal(c, options.principalConfig);
    if (principal.source === "dev-default" || !options.ownerIds.includes(principal.userId)) throw new BrainError("forbidden");
    await next();
  });

  const runtime = (): BrainRuntime => {
    const started = options.runtime();
    if (!started) throw new BrainError("unavailable");
    return started;
  };
  const owner = (c: Context) => requireRequestPrincipal(c, options.principalConfig).userId;

  app.get("/status", async (c) => {
    const started = options.runtime();
    const initialized = started ? await started.vault.isInitialized() : false;
    const noteCount = started && initialized ? (await started.vault.walkNotes()).paths.length : 0;
    const status: BrainStatus = {
      enabled: true, state: started ? "ready" : "unavailable", computerName: options.computerName().slice(0, 120),
      vaultPath: "~/brain", noteCount, initialized, checkedAt: now().toISOString(),
    };
    return c.json(status);
  });

  app.get("/vault/tree", async (c) => {
    const query = BrainTreeQuerySchema.parse({ dir: c.req.query("dir") ?? "", cursor: c.req.query("cursor"), limit: c.req.query("limit") });
    return c.json(await runtime().vault.tree(query.dir, query.cursor, query.limit));
  });

  app.get("/notes", async (c) => {
    const path = BrainNotePathSchema.parse(c.req.query("path"));
    return c.json(await runtime().vault.read(path));
  });

  app.put("/notes", bodyLimit({ maxSize: NOTE_PUT_LIMIT, onError: tooLarge }), async (c) => {
    const body: unknown = await c.req.json();
    // The wire limit leaves room for escaping, so an oversized note is refused here, as too large.
    const content = typeof body === "object" && body !== null ? (body as { content?: unknown }).content : undefined;
    if (typeof content === "string" && Buffer.byteLength(content) > BRAIN_NOTE_MAX_BYTES) throw new BrainError("too_large");
    return c.json(await runtime().vault.write(BrainWriteNoteRequestSchema.parse(body)));
  });

  app.delete("/notes", bodyLimit({ maxSize: DELETE_LIMIT, onError: tooLarge }), async (c) => {
    await c.req.arrayBuffer(); // Consume the bounded body even though DELETE ignores it.
    const path = BrainNotePathSchema.parse(c.req.query("path"));
    return c.json(await runtime().vault.remove(path));
  });

  app.post("/notes/restore", bodyLimit({ maxSize: SMALL_LIMIT, onError: tooLarge }), async (c) => {
    const input = BrainRestoreNoteRequestSchema.parse(await c.req.json());
    return c.json(await runtime().vault.restore(input));
  });

  app.route("/", createBrainIndexRoutes(() => {
    const index = runtime().index;
    if (!index) throw new BrainError("unavailable");
    return index;
  }));

  app.route("/", createBrainCaptureRoutes(() => runtime().capture, owner));
  app.route("/", createBrainAskRoutes(() => {
    const index = runtime().index;
    if (!index) throw new BrainError("unavailable");
    return index.ask;
  }, owner));

  const settings = () => {
    const service = runtime().settings;
    if (!service) throw new BrainError("unavailable");
    return service;
  };
  app.get("/settings", async (c) => c.json(await settings().get()));
  for (const [path, paused] of [["/pause", true], ["/resume", false]] as const) {
    app.post(path, bodyLimit({ maxSize: 1024, onError: tooLarge }), async (c) => {
      const input = BrainPauseRequestSchema.parse(await c.req.json());
      return c.json(await settings().setPaused(paused, input.baseRevision));
    });
  }
  app.get("/privacy", async (c) => {
    const started = runtime();
    const route = started.answer ? await started.answer.describe(AbortSignal.timeout(5_000)) : null;
    const facts: BrainPrivacyFacts = {
      computerName: options.computerName().slice(0, 120), vaultPath: "~/brain", indexLocation: "owner_database",
      askRoute: route?.available ? { label: route.label, maxSnippets: BRAIN_ASK_MAX_SNIPPETS, snippetChars: BRAIN_ASK_SNIPPET_MAX_CHARS } : null,
      googleDataToAskRoute: Boolean(route?.available && route.allowsGoogleData && started.googleAskEnabled),
      onboardingSendsSourceContent: false,
      paused: (await settings().get()).paused,
    };
    return c.json(facts);
  });

  app.route("/", createBrainSourceRoutes(() => {
    const service = runtime().sources;
    if (!service) throw new BrainError("unavailable");
    return service;
  }, owner, options.flags));

  app.route("/", createBrainOnboardingRoutes(() => {
    const started = runtime();
    if (!started.onboarding) throw new BrainError("unavailable");
    return { ...started.onboarding, vault: started.vault, entities: started.entities, sources: started.sources };
  }, owner, options.flags));

  app.route("/", createBrainEntityRoutes(() => {
    const repository = runtime().entities;
    if (!repository) throw new BrainError("unavailable");
    return repository;
  }, owner, options.flags));

  app.get("/index", (c) => {
    const index = runtime().index;
    return c.json(index ? index.state() : { mode: "off", indexed: 0, limitReached: false });
  });

  app.get("/events", async (c) => {
    const query = BrainEventsQuerySchema.parse({ after: c.req.query("after") });
    const bus = runtime().events;
    const encoder = new TextEncoder();
    let unsubscribe: (() => void) | null = null;
    let controllerRef: ReadableStreamDefaultController<Uint8Array> | null = null;
    let open = true;
    const frame = (event: string, data: string) => encoder.encode(`event: ${event}\ndata: ${data}\n\n`);
    const enqueue = (bytes: Uint8Array): boolean => {
      if (!open || !controllerRef) return false;
      // A client that stops reading without closing would queue frames forever: past the byte
      // budget the stream is closed, and the client reconnects from its last cursor.
      if ((controllerRef.desiredSize ?? 0) < bytes.byteLength) { end(); return false; }
      try {
        controllerRef.enqueue(bytes);
        return true;
      } catch (error: unknown) {
        if (!(error instanceof TypeError)) throw error;
        open = false;
        return false;
      }
    };
    const end = () => {
      if (!open) return;
      open = false;
      try { controllerRef?.close(); } catch (error: unknown) { if (!(error instanceof TypeError)) throw error; }
    };
    const stream = new ReadableStream<Uint8Array>({
      start(controller) { controllerRef = controller; },
      cancel() { open = false; unsubscribe?.(); },
    }, new ByteLengthQueuingStrategy({ highWaterMark: SSE_QUEUE_MAX_BYTES }));
    // Nothing can read the stream until subscribe returns. Admit the entire replay (including
    // buffered live events) or send one snapshot request, leaving room for the opening heartbeat.
    let replay: Uint8Array[] | null = [];
    let replayBytes = 0;
    let needsSnapshot = false;
    unsubscribe = await bus.subscribe(owner(c), query.after, {
      event: (event: BrainEvent) => {
        if (replay && needsSnapshot) return true;
        const bytes = frame("brain", JSON.stringify(event));
        if (!replay) return enqueue(bytes);
        replayBytes += bytes.byteLength;
        if (replayBytes <= SSE_QUEUE_MAX_BYTES) replay.push(bytes);
        else { replay.length = 0; needsSnapshot = true; }
        return true;
      },
      heartbeat: (at) => replay !== null || enqueue(frame("heartbeat", at)),
      resyncRequired: () => {
        if (replay) needsSnapshot = true;
        else enqueue(frame("resync_required", "{}"));
      },
      shutdown: () => { enqueue(frame("shutdown", "{}")); end(); },
    }, c.req.raw.signal);
    const abort = () => { end(); unsubscribe?.(); };
    if (c.req.raw.signal.aborted) abort();
    else c.req.raw.signal.addEventListener("abort", abort, { once: true });
    const heartbeat = frame("heartbeat", now().toISOString());
    if (open) {
      if (needsSnapshot || replayBytes + heartbeat.byteLength > SSE_QUEUE_MAX_BYTES) enqueue(frame("resync_required", "{}"));
      else for (const bytes of replay) enqueue(bytes);
      enqueue(heartbeat);
    }
    replay = null;
    return new Response(stream, {
      headers: { "content-type": "text/event-stream", "cache-control": "no-store", "x-accel-buffering": "no" },
    });
  });

  return app;
}
