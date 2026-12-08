import { randomUUID } from "node:crypto";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod/v4";
import {
  CreateVoiceSessionRequestSchema, CreateVoiceSessionResponseSchema, VOICE_SESSION_LIMITS, VoiceBriefIdSchema, VoicePersonaIdSchema, VoiceSessionIdSchema,
  type VoicePersonaId,
} from "@matrix-os/contracts/voice-session";
import { isRequestPrincipalError, mapRequestPrincipalError, type RequestPrincipal } from "../../request-principal.js";
import type { VoiceMediaAdapter } from "./adapter.js";
import { createMockVoiceAdapter } from "./adapters/mock.js";
import { createGeminiVoiceAdapter } from "./adapters/gemini-live.js";
import { voiceCapabilities, type TalkUnavailableReason } from "./capabilities.js";
import { isVoiceFlagEnabled, isVoiceHostEnabled, VOICE_ADMISSION_FLAGS } from "./flags.js";
import { createVoiceSessionHost, WS_CLOSE_POLICY, type InterviewAnswer, type VoiceSessionHost, type VoiceSocket } from "./host.js";
import { createOwnerRateLimiter } from "./limits.js";
import { createVoiceSessionRegistry } from "./registry.js";
import { createVoiceTicketStore } from "./tickets.js";
import { VoicePreferencesPatchSchema } from "@matrix-os/contracts/voice-preferences";
import { VoicePreferencesConflictError, type VoicePreferencesStore } from "../preferences-store.js";

export const VOICE_SESSION_WS_PATH = "/ws/voice/session" as const;
const CREATE_BODY_BYTES = 4 * 1024;
const DELETE_BODY_BYTES = 1024;
const PREFERENCES_BODY_BYTES = 8 * 1024;

/** A session shorter than this could not reach `ready` and say anything. */
export const MIN_RESPONDENT_SESSION_MS = 1_000;
/** What `openForRespondent`'s caller may choose besides the brief and language (validated by the session request schema). */
const RespondentChoicesSchema = z.object({
  persona: VoicePersonaIdSchema.optional(),
  maxSessionMs: z.number().int().min(MIN_RESPONDENT_SESSION_MS).max(Number.MAX_SAFE_INTEGER).optional(),
}).strict();

function newSessionId(): string {
  return `vs_${randomUUID().replaceAll("-", "")}`;
}

/**
 * Chooses the adapter once at startup, never per request.
 * - A managed runtime (platform internal URL set) never reads provider keys here; its
 *   adapter is the platform live relay (B2), so until that lands talk is unavailable.
 * - A self-hosted runtime uses the owner's own key (program decision: "talk on
 *   self-host uses the user's own voice provider key").
 * - Outside production, `MATRIX_VOICE_ADAPTER=mock` (the default without a key) gives
 *   the test voice; `MATRIX_VOICE_ADAPTER=gemini_live` with `GEMINI_API_KEY` gives
 *   real talk in a dev build.
 */
export function selectVoiceAdapter(env: NodeJS.ProcessEnv): { adapter: VoiceMediaAdapter | null; reason: TalkUnavailableReason } {
  const production = env.NODE_ENV === "production";
  const requested = env.MATRIX_VOICE_ADAPTER?.trim();
  const managed = Boolean(env.PLATFORM_INTERNAL_URL);
  const ownerKey = env.GEMINI_API_KEY?.trim();
  if (!production && requested === "mock") return { adapter: createMockVoiceAdapter(env), reason: "provider_unavailable" };
  if (ownerKey && (!managed || (!production && requested === "gemini_live"))) {
    return { adapter: createGeminiVoiceAdapter({ connection: ownerKey, ...(env.MATRIX_VOICE_MODEL ? { model: env.MATRIX_VOICE_MODEL } : {}) }), reason: "provider_unavailable" };
  }
  if (!production && !requested) return { adapter: createMockVoiceAdapter(env), reason: "provider_unavailable" };
  return { adapter: null, reason: managed ? "policy" : "self_hosted_no_key" };
}

export interface VoiceRuntimeOptions {
  env: NodeJS.ProcessEnv;
  getPrincipal(c: Context): RequestPrincipal;
  /** The computer's owner; collaborators get 403 on every voice route. */
  isOwner(principal: RequestPrincipal): boolean;
  adapter?: VoiceMediaAdapter | null;
  /**
   * WS-2's feature gate (composer port `public-api.featureGate`), read lazily per
   * request. Null falls back to the MATRIX_FLAGS stub, failing closed.
   */
  featureGate?: () => { isEnabled(flag: string): Promise<boolean> } | null;
  /** Owner voice settings (24.5); absent only in tests that do not need them. */
  preferences?: VoicePreferencesStore;
  now?: () => number;
}

/**
 * WS-14 live voice on the gateway: capability, ticketed session creation and the
 * `/ws/voice/session` socket. Everything answers 503 `unavailable` while the
 * `studio_v2_voice` flag is off (never 404).
 */
export function createVoiceRuntime(options: VoiceRuntimeOptions) {
  const now = options.now ?? Date.now;
  const selected = options.adapter === undefined ? selectVoiceAdapter(options.env) : { adapter: options.adapter, reason: "provider_unavailable" as const };
  const tickets = createVoiceTicketStore({ now });
  const limiter = createOwnerRateLimiter({ now });
  const registry = createVoiceSessionRegistry({ now });
  const ticketSweep = setInterval(() => tickets.sweep(), VOICE_SESSION_LIMITS.ticketTtlMs);
  ticketSweep.unref?.();
  const enabled = async (): Promise<boolean> => {
    // The host switch first, and on its own: a flag source can never turn a switched-off host back on.
    if (registry.isClosing() || !isVoiceHostEnabled(options.env)) return false;
    const gate = options.featureGate?.() ?? null;
    if (!gate) return isVoiceFlagEnabled("studio_v2_voice", options.env);
    try {
      // Admission needs the Studio v2 flag and the voice flag; the gate is not trusted to imply the parent.
      for (const flag of VOICE_ADMISSION_FLAGS) if (!(await gate.isEnabled(flag))) return false;
      return true;
    } catch (error: unknown) {
      // An unreadable gate is off, never on.
      console.warn("[voice] feature gate failed:", error instanceof Error ? error.name : typeof error);
      return false;
    }
  };
  /**
   * The owner's saved "Interrupt by speaking" choice (TK-5) for a new session, for a
   * client whose start frame names none. Undefined when it cannot be read: talk still
   * starts, with the default.
   */
  const savedInterruptBySpeaking = async (): Promise<boolean | undefined> => {
    if (!options.preferences) return undefined;
    try {
      return (await options.preferences.load()).talk.interruptBySpeaking;
    } catch (error: unknown) {
      console.warn("[voice] interrupt preference unreadable:", error instanceof Error ? error.name : typeof error);
      return undefined;
    }
  };
  /** Brief ids WS-7/WS-12 registered; an interview session needs one. Bounded. */
  const briefs = new Set<string>();
  /** WS-7's onboarding service (and WS-12) listen for interview answers; at most 8 listeners. */
  const answerListeners = new Set<(answer: InterviewAnswer) => void>();
  const emitAnswer = (answer: InterviewAnswer) => {
    for (const listener of [...answerListeners]) {
      try { listener(answer); } catch (error: unknown) { console.warn("[voice] answer listener failed:", error instanceof Error ? error.name : typeof error); }
    }
  };

  type Guarded = { principal: RequestPrincipal } | { response: Response };
  const guard = async (c: Context): Promise<Guarded> => {
    if (!(await enabled())) return { response: c.json({ error: "unavailable" }, 503) };
    let principal: RequestPrincipal;
    try {
      principal = options.getPrincipal(c);
    } catch (error: unknown) {
      if (isRequestPrincipalError(error)) {
        const mapped = mapRequestPrincipalError(error, "Voice unavailable");
        if (mapped.log) console.warn("[voice] principal misconfigured");
        return { response: c.json({ error: mapped.status === 401 ? "unauthorized" : "unavailable" }, mapped.status) };
      }
      throw error;
    }
    if (!options.isOwner(principal)) return { response: c.json({ error: "forbidden" }, 403) };
    return { principal };
  };

  const routes = new Hono();
  routes.get("/capabilities", async (c) => {
    const result = await guard(c);
    if ("response" in result) return result.response;
    return c.json(voiceCapabilities(selected.adapter, selected.reason));
  });
  routes.get("/preferences", async (c) => {
    const result = await guard(c);
    if ("response" in result) return result.response;
    if (!options.preferences) return c.json({ error: "unavailable" }, 503);
    try {
      const preferences = await options.preferences.load();
      c.header("ETag", String(preferences.revision));
      return c.json(preferences);
    } catch (error: unknown) {
      console.warn("[voice] preferences read failed:", error instanceof Error ? error.name : typeof error);
      return c.json({ error: "unavailable" }, 503);
    }
  });
  routes.patch("/preferences", bodyLimit({ maxSize: PREFERENCES_BODY_BYTES, onError: (c) => c.json({ error: "invalid_request" }, 413) }), async (c) => {
    const result = await guard(c);
    if ("response" in result) return result.response;
    if (!options.preferences) return c.json({ error: "unavailable" }, 503);
    const ifMatch = c.req.header("If-Match")?.replaceAll('"', "").trim();
    if (!ifMatch) return c.json({ error: "precondition_required" }, 428);
    if (!/^\d{1,15}$/.test(ifMatch)) return c.json({ error: "invalid_request" }, 400);
    let raw: unknown;
    try { raw = await c.req.json(); } catch (error: unknown) {
      if (error instanceof SyntaxError) return c.json({ error: "invalid_request" }, 400);
      throw error;
    }
    const patch = VoicePreferencesPatchSchema.safeParse(raw);
    if (!patch.success) return c.json({ error: "invalid_request" }, 400);
    try {
      const preferences = await options.preferences.update(patch.data, Number(ifMatch));
      c.header("ETag", String(preferences.revision));
      return c.json(preferences);
    } catch (error: unknown) {
      // The other device's copy comes back so the owner can choose "Use mine" or "Use theirs".
      if (error instanceof VoicePreferencesConflictError) return c.json({ error: "conflict", current: error.current }, 409);
      console.warn("[voice] preferences write failed:", error instanceof Error ? error.name : typeof error);
      return c.json({ error: "unavailable" }, 503);
    }
  });
  routes.post("/sessions", bodyLimit({ maxSize: CREATE_BODY_BYTES, onError: (c) => c.json({ error: "invalid_request" }, 413) }), async (c) => {
    const result = await guard(c);
    if ("response" in result) return result.response;
    if (!selected.adapter) return c.json({ error: "unavailable" }, 503);
    let raw: unknown;
    try { raw = await c.req.json(); } catch (error: unknown) {
      if (error instanceof SyntaxError) return c.json({ error: "invalid_request" }, 400);
      throw error;
    }
    const parsed = CreateVoiceSessionRequestSchema.safeParse(raw);
    if (!parsed.success) return c.json({ error: "invalid_request" }, 400);
    // An owner interview (Her onboarding) runs on a brief its service registered; one talk or interview session per owner.
    if (parsed.data.mode === "interview" && !briefs.has(parsed.data.briefId ?? "")) return c.json({ error: "invalid_request" }, 400);
    // Supersede churn must not run up platform reservations: 10 creates a minute per owner.
    if (!limiter.take(result.principal.userId)) return c.json({ error: "session_limit_reached" }, 429);
    const interruptBySpeaking = await savedInterruptBySpeaking();
    if (registry.isClosing()) return c.json({ error: "unavailable" }, 503);
    const sessionId = newSessionId();
    const epoch = 1;
    // Issuing a ticket reserves nothing: the platform reservation starts with the first `start` frame.
    const ticket = tickets.issue({ ownerId: result.principal.userId, sessionId, epoch, request: parsed.data, ...(interruptBySpeaking === undefined ? {} : { interruptBySpeaking }) });
    return c.json(CreateVoiceSessionResponseSchema.parse({
      sessionId, ticket, wsPath: VOICE_SESSION_WS_PATH, epoch,
      limits: {
        maxSessionMs: VOICE_SESSION_LIMITS.maxSessionMs, idleTimeoutMs: VOICE_SESSION_LIMITS.idleTimeoutMs,
        maxFrameBytes: VOICE_SESSION_LIMITS.maxFrameBytes, preRollMs: VOICE_SESSION_LIMITS.preRollMs,
      },
    }), 201);
  });
  routes.delete("/sessions/:sessionId", bodyLimit({ maxSize: DELETE_BODY_BYTES, onError: (c) => c.json({ error: "invalid_request" }, 413) }), async (c) => {
    const result = await guard(c);
    if ("response" in result) return result.response;
    const sessionId = VoiceSessionIdSchema.safeParse(c.req.param("sessionId"));
    if (!sessionId.success) return c.json({ error: "invalid_request" }, 400);
    registry.end(sessionId.data, result.principal.userId, "user");
    // Ending an unknown or already-ended session is not an error: the result is the same.
    return c.body(null, 204);
  });

  /**
   * Upgrade-time admission for `/ws/voice/session?ticket=`: the normal gateway auth
   * already ran; the single-use ticket must also belong to this principal. A ticket
   * from the owner-only HTTP route needs the computer's owner. A respondent grant
   * (`openForRespondent`) needs exactly the principal it was issued to and its brief
   * still registered. Returns the handlers for one socket; an invalid ticket closes
   * before any audio is read.
   */
  async function openSocket(c: Context): Promise<{
    onOpen(socket: VoiceSocket): void; onMessage(data: string | ArrayBuffer | Uint8Array): void; onClose(): void; onError(): void;
  }> {
    let principal: RequestPrincipal | null = null;
    let denied: "unavailable" | "invalid_ticket" | null = null;
    if (!(await enabled()) || !selected.adapter) denied = "unavailable";
    else {
      try {
        principal = options.getPrincipal(c);
      } catch (error: unknown) {
        if (!isRequestPrincipalError(error)) throw error;
      }
    }
    // The store hands a ticket only to the principal it was issued to, and only once.
    const presented = principal && !denied ? tickets.consume(c.req.query("ticket"), principal.userId) : null;
    const admissible = presented !== null && principal !== null && (presented.respondent
      ? presented.request.mode === "interview" && briefs.has(presented.request.briefId ?? "")
      : options.isOwner(principal));
    const grant = admissible ? presented : null;
    if (!denied && !grant) denied = "invalid_ticket";
    let host: VoiceSessionHost | null = null;
    return {
      onOpen(socket) {
        if (denied || !grant || !selected.adapter) {
          try {
            socket.send(JSON.stringify({ type: "error", epoch: 1, seq: 1, code: denied ?? "invalid_ticket", retryable: false }));
          } catch (error: unknown) {
            console.warn("[voice] deny send failed:", error instanceof Error ? error.name : typeof error);
          }
          socket.close(WS_CLOSE_POLICY, denied ?? "invalid_ticket");
          return;
        }
        const adapter = selected.adapter;
        const briefId = grant.request.mode === "interview" ? grant.request.briefId : undefined;
        const admitted = registry.admit(() => createVoiceSessionHost({
          sessionId: grant.sessionId, epoch: grant.epoch, ownerId: grant.ownerId, socket, adapter, now,
          ...(briefId ? { interview: { briefId, onAnswer: emitAnswer } } : {}),
          ...(grant.interruptBySpeaking === undefined ? {} : { interruptBySpeaking: grant.interruptBySpeaking }),
          // A respondent grant's own choices hold for the session, whatever the start frame asks for.
          ...(grant.maxSessionMs === undefined ? {} : { maxSessionMs: grant.maxSessionMs }),
          ...(grant.respondent ? { fixed: { ...(grant.persona ? { persona: grant.persona } : {}), ...(grant.request.locale ? { locale: grant.request.locale } : {}) } } : {}),
          onEnded: (sessionId) => registry.remove(sessionId),
        }), grant.ownerId);
        if (typeof admitted === "string") {
          try {
            socket.send(JSON.stringify({ type: "error", epoch: grant.epoch, seq: 1, code: admitted === "closing" ? "unavailable" : "session_limit_reached", retryable: true }));
          } catch (error: unknown) {
            console.warn("[voice] limit send failed:", error instanceof Error ? error.name : typeof error);
          }
          socket.close(WS_CLOSE_POLICY, "session_limit_reached");
          return;
        }
        host = admitted;
      },
      onMessage(data) { host?.receive(data); },
      onClose() { if (host && !host.isEnded()) host.end("user"); host = null; },
      // The socket failed (an over-limit frame refused by the receiver, or a transport error): free the slot at once.
      onError() { if (host && !host.isEnded()) host.end("error"); host = null; },
    };
  }

  return {
    routes,
    openSocket,
    /**
     * Gateway-internal ports (HR-2, HR-3). None of them is reachable from HTTP, a WS
     * frame or `@matrix-os/client`; callers are server-side services such as WS-7's
     * onboarding.
     */
    say: (sessionId: string, text: string): boolean => registry.get(sessionId)?.say(text) ?? false,
    note: (sessionId: string, note: { noteId: string; text: string; detail?: string }): boolean => registry.get(sessionId)?.note(note) ?? false,
    /** WS-7/WS-12 register the briefs their interviews may use (SAFE_SLUG ids, at most 256). */
    registerBrief(briefId: string): () => void {
      const id = VoiceBriefIdSchema.parse(briefId);
      if (!briefs.has(id) && briefs.size >= 256) throw new Error("Too many interview briefs");
      briefs.add(id);
      return () => { briefs.delete(id); };
    },
    onInterviewAnswer(listener: (answer: InterviewAnswer) => void): () => void {
      if (answerListeners.size >= 8) throw new Error("Too many interview listeners");
      answerListeners.add(listener);
      return () => { answerListeners.delete(listener); };
    },
    /**
     * Host-internal `voice.sessions.openForRespondent` (D1): a ticket for an interview
     * session bound to `principalId`, with an opaque brief id. Who may be a respondent
     * is the caller's decision (WS-12 public links, WS-7 onboarding for the owner), so
     * the ticket is a respondent grant: the socket admits exactly that principal, owner
     * of this computer or not, once, within the ticket's 60 s, for this brief only.
     */
    openForRespondent(input: {
      principalId: string; briefId: string; turnMode?: "hands_free" | "push_to_talk";
      /** The interview's language, voice and length. Each is the caller's choice for the session: the respondent's client cannot change it. */
      locale?: string; persona?: VoicePersonaId; maxSessionMs?: number;
    }) {
      if (registry.isClosing()) throw new Error("Voice unavailable");
      if (!briefs.has(input.briefId)) throw new Error("Unknown interview brief");
      const request = CreateVoiceSessionRequestSchema.parse({ mode: "interview", turnMode: input.turnMode ?? "hands_free", surface: "web_desktop", briefId: input.briefId, ...(input.locale === undefined ? {} : { locale: input.locale }) });
      const choices = RespondentChoicesSchema.parse({
        ...(input.persona === undefined ? {} : { persona: input.persona }), ...(input.maxSessionMs === undefined ? {} : { maxSessionMs: input.maxSessionMs }),
      });
      const sessionId = newSessionId();
      const ticket = tickets.issue({
        ownerId: input.principalId, sessionId, epoch: 1, request, respondent: true,
        ...(choices.persona ? { persona: choices.persona } : {}),
        // A longer interview than the general limit gets the general limit.
        ...(choices.maxSessionMs === undefined ? {} : { maxSessionMs: Math.min(choices.maxSessionMs, VOICE_SESSION_LIMITS.maxSessionMs) }),
      });
      return { sessionId, ticket, wsPath: VOICE_SESSION_WS_PATH, epoch: 1 };
    },
    registry,
    tickets,
    /** Stop admitting, end every session with server_shutdown, then clear timers. */
    shutdown(): void {
      registry.shutdown();
      briefs.clear();
      answerListeners.clear();
      clearInterval(ticketSweep);
      tickets.clear();
    },
  };
}
export type VoiceRuntime = ReturnType<typeof createVoiceRuntime>;
