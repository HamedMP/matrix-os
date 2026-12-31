import { z } from "zod/v4";

/**
 * Live voice session contract (spec 2791, "Her" talk mode). Trimmed from the
 * ENG-476 draft (#3390). Every frame is a JSON text frame validated after
 * `JSON.parse`; the transport rejects any frame over `maxFrameBytes` before
 * parsing. Server frames carry `epoch` and `seq`: a client drops frames from an
 * older epoch, so a reconnect never plays stale audio.
 */
export const VOICE_SESSION_CONTRACT_VERSION = 1 as const;

export const VOICE_SESSION_LIMITS = Object.freeze({
  maxFrameBytes: 32 * 1024,
  /** 20 ms of 16 kHz PCM16 is 640 bytes; 600 ms of audio fits a frame with base64 overhead. */
  maxAudioFrameBytes: 19_200,
  maxTextInputChars: 4_000,
  maxTranscriptChars: 8_000,
  maxSessionMs: 30 * 60_000,
  idleTimeoutMs: 90_000,
  connectTimeoutMs: 8_000,
  ticketTtlMs: 60_000,
  /** Audio captured before `ready` (3 s of 16 kHz PCM16, about 96 KB). */
  preRollMs: 3_000,
  maxCaptionSegments: 200,
  maxActionChips: 20,
  thinkingSlowMs: 15_000,
  thinkingFailMs: 45_000,
  heartbeatIntervalMs: 2_000,
  heartbeatReconnectingMs: 800,
  heartbeatOfflineMs: 5_000,
  confirmationWindowMs: 30_000,
  maxInboundFramesPerSecond: 100,
  maxOutboundQueueBytes: 2 * 1024 * 1024,
  pauseResumableMs: 10 * 60_000,
});

const SAFE_ID_BODY = /^[A-Za-z0-9_-]{1,128}$/;
const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

function prefixedId(prefix: string) {
  return z.string().max(prefix.length + 128).refine(
    (value) => value.startsWith(prefix) && SAFE_ID_BODY.test(value.slice(prefix.length)),
    "Invalid identifier",
  );
}

function boundedText(max: number) {
  return z.string().max(max).refine((value) => value.trim().length > 0, "Text cannot be blank");
}

export const VoiceSessionIdSchema = prefixedId("vs_");
export const VoiceTurnIdSchema = prefixedId("vturn_");
export const VoiceResponseIdSchema = prefixedId("vresp_");
export const VoiceChipIdSchema = prefixedId("vchip_");
export const VoiceConfirmationIdSchema = prefixedId("vconf_");
export const VoiceEpochSchema = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
export const VoiceSeqSchema = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
export const VoiceDurationMsSchema = z.number().int().nonnegative().max(VOICE_SESSION_LIMITS.maxSessionMs);
/** Chat ids are opaque, SAFE_SLUG-style. */
export const VoiceOpaqueIdSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/);
/** Interview brief ids are SAFE_SLUG (`@matrix-os/contracts` primitives) and opaque to WS-14. */
export const VoiceBriefIdSchema = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,79}$/);

export const VoiceAudioDataSchema = z.string().min(4).max(Math.ceil(VOICE_SESSION_LIMITS.maxAudioFrameBytes / 3) * 4).regex(BASE64);

/** Personas are the owner's control; platform policy maps each to a provider voice (Q5). */
export const VOICE_PERSONA_IDS = ["juniper", "sage", "ember", "atlas"] as const;
export const VoicePersonaIdSchema = z.enum(VOICE_PERSONA_IDS);
export type VoicePersonaId = z.infer<typeof VoicePersonaIdSchema>;
export const DEFAULT_VOICE_PERSONA: VoicePersonaId = "juniper";
export const VOICE_PERSONAS: ReadonlyArray<{ id: VoicePersonaId; label: string; tone: string }> = Object.freeze([
  { id: "juniper", label: "Juniper", tone: "warm" },
  { id: "sage", label: "Sage", tone: "calm" },
  { id: "ember", label: "Ember", tone: "bright" },
  { id: "atlas", label: "Atlas", tone: "deep" },
]);

export const VoiceTurnModeSchema = z.enum(["hands_free", "push_to_talk"]);
export const VoiceSessionModeSchema = z.enum(["talk", "interview"]);
export const VoiceSurfaceSchema = z.enum(["web_canvas", "web_desktop", "web_mobile", "electron_desktop", "electron_studio", "native_mobile"]);
export const VoiceAudioLocalitySchema = z.enum(["on_device", "cloud"]);
export const VoiceLiveStateSchema = z.enum(["idle", "listening", "thinking", "speaking", "paused", "reconnecting"]);

export const SafeVoiceErrorCodeSchema = z.enum([
  "session_limit_reached", "unavailable", "allowance_exhausted", "microphone_denied", "provider_unavailable",
  "timeout", "invalid_frame", "invalid_ticket", "microphone_lost",
]);
export type SafeVoiceErrorCode = z.infer<typeof SafeVoiceErrorCodeSchema>;

export const VoiceEndReasonSchema = z.enum(["user", "superseded", "idle", "max_duration", "server_shutdown", "error", "paused_expired"]);

const PcmFormatSchema = z.object({ codec: z.literal("pcm_s16le"), sampleRateHz: z.union([z.literal(16_000), z.literal(24_000)]) }).strict();
/** Input is 16 kHz PCM16 only: every adapter labels and times input at that rate. */
const InputPcmFormatSchema = z.object({ codec: z.literal("pcm_s16le"), sampleRateHz: z.literal(16_000) }).strict();

// --- Client → gateway -------------------------------------------------------

export const VoiceClientFrameSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("start"),
    turnMode: VoiceTurnModeSchema,
    persona: VoicePersonaIdSchema.optional(),
    locale: z.string().regex(/^[a-z]{2,3}(-[A-Za-z0-9]{2,8})?$/).optional(),
    /**
     * "Interrupt by speaking" for this session (TK-5). Off: the owner's speech never
     * cuts a reply short, only the `interrupt` frame does. Absent: the owner's saved choice.
     */
    interruptBySpeaking: z.boolean().optional(),
    input: InputPcmFormatSchema,
  }).strict(),
  z.object({ type: z.literal("audio"), seq: VoiceSeqSchema, data: VoiceAudioDataSchema }).strict(),
  /** Push-to-talk boundaries: the owner pressed or released talk. */
  z.object({ type: z.literal("capture"), state: z.enum(["started", "stopped"]) }).strict(),
  z.object({ type: z.literal("interrupt"), responseId: VoiceResponseIdSchema, playedThroughMs: VoiceDurationMsSchema }).strict(),
  z.object({ type: z.literal("playback_ack"), responseId: VoiceResponseIdSchema, playedThroughMs: VoiceDurationMsSchema }).strict(),
  z.object({ type: z.literal("text_input"), text: boundedText(VOICE_SESSION_LIMITS.maxTextInputChars) }).strict(),
  z.object({ type: z.literal("pause") }).strict(),
  z.object({ type: z.literal("resume") }).strict(),
  z.object({ type: z.literal("end"), reason: z.enum(["user", "surface_closed", "sign_out"]) }).strict(),
  /** A tap on the confirmation card; it races a spoken answer through the same revision check. */
  z.object({ type: z.literal("confirmation.answer"), confirmationId: VoiceConfirmationIdSchema, decision: z.enum(["approve", "cancel"]) }).strict(),
  z.object({ type: z.literal("ping"), t: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER) }).strict(),
]);
export type VoiceClientFrame = z.infer<typeof VoiceClientFrameSchema>;

// --- Gateway → client -------------------------------------------------------

const stamp = { epoch: VoiceEpochSchema, seq: VoiceSeqSchema };

export const VoiceServerFrameSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("ready"), ...stamp, sessionId: VoiceSessionIdSchema, persona: VoicePersonaIdSchema,
    audioLocality: VoiceAudioLocalitySchema, output: PcmFormatSchema, maxSessionMs: VoiceDurationMsSchema,
  }).strict(),
  z.object({ type: z.literal("state"), ...stamp, state: VoiceLiveStateSchema }).strict(),
  z.object({ type: z.literal("transcript.provisional"), ...stamp, turnId: VoiceTurnIdSchema, text: z.string().max(VOICE_SESSION_LIMITS.maxTranscriptChars) }).strict(),
  z.object({
    type: z.literal("transcript.final"), ...stamp, turnId: VoiceTurnIdSchema,
    text: boundedText(VOICE_SESSION_LIMITS.maxTranscriptChars),
    /** Input confidence 0..1; absent when the adapter reports none (treated as below 0.8). */
    confidence: z.number().min(0).max(1).optional(),
  }).strict(),
  z.object({ type: z.literal("response.audio"), ...stamp, responseId: VoiceResponseIdSchema, data: VoiceAudioDataSchema }).strict(),
  z.object({
    type: z.literal("response.segment"), ...stamp, responseId: VoiceResponseIdSchema,
    text: z.string().max(VOICE_SESSION_LIMITS.maxTranscriptChars), final: z.boolean(),
  }).strict(),
  z.object({ type: z.literal("interrupted"), ...stamp, responseId: VoiceResponseIdSchema }).strict(),
  z.object({
    type: z.literal("action.chip"), ...stamp, chipId: VoiceChipIdSchema,
    status: z.enum(["started", "done", "failed"]),
    /** "Started bun run test", "Opened terminal" — from canonical tool events only. */
    label: z.string().min(1).max(120), computer: z.string().max(80).optional(),
  }).strict(),
  z.object({
    type: z.literal("confirmation.request"), ...stamp, confirmationId: VoiceConfirmationIdSchema,
    label: z.string().min(1).max(200), computer: z.string().max(80).optional(), destructive: z.boolean(),
    /** The primary button's verb ("Delete branch"); "Confirm" when absent. */
    actionLabel: z.string().min(1).max(40).optional(),
    expiresInMs: z.number().int().positive().max(VOICE_SESSION_LIMITS.confirmationWindowMs),
  }).strict(),
  z.object({
    type: z.literal("confirmation.resolved"), ...stamp, confirmationId: VoiceConfirmationIdSchema,
    outcome: z.enum(["approved", "cancelled", "expired", "already_answered", "needs_tap"]), source: z.enum(["voice", "tap", "timeout"]),
  }).strict(),
  /** Interview mode: "Noted: Sam · housemate" chips the owner can correct (HR-2). */
  z.object({ type: z.literal("noted"), ...stamp, noteId: z.string().regex(SAFE_ID_BODY), text: z.string().min(1).max(280), detail: z.string().max(80).optional() }).strict(),
  z.object({ type: z.literal("backpressure"), ...stamp, droppedAudioMs: VoiceDurationMsSchema }).strict(),
  z.object({ type: z.literal("error"), ...stamp, code: SafeVoiceErrorCodeSchema, retryable: z.boolean() }).strict(),
  z.object({ type: z.literal("ended"), ...stamp, reason: VoiceEndReasonSchema }).strict(),
  z.object({ type: z.literal("pong"), ...stamp, t: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER) }).strict(),
]);
export type VoiceServerFrame = z.infer<typeof VoiceServerFrameSchema>;
/** A server frame before the transport stamps `epoch` and `seq`. */
export type VoiceServerEvent = VoiceServerFrame extends infer F ? F extends unknown ? Omit<F, "epoch" | "seq"> : never : never;

// --- HTTP -------------------------------------------------------------------

export const CreateVoiceSessionRequestSchema = z.object({
  mode: VoiceSessionModeSchema.default("talk"),
  turnMode: VoiceTurnModeSchema,
  surface: VoiceSurfaceSchema,
  chatId: VoiceOpaqueIdSchema.optional(),
  briefId: VoiceBriefIdSchema.optional(),
  locale: z.string().regex(/^[a-z]{2,3}(-[A-Za-z0-9]{2,8})?$/).optional(),
}).strict()
  .refine((body) => body.mode === "interview" || body.briefId === undefined, { message: "briefId is only for interview mode", path: ["briefId"] })
  .refine((body) => body.mode !== "interview" || body.briefId !== undefined, { message: "Interview mode needs a briefId", path: ["briefId"] });
export type CreateVoiceSessionRequest = z.infer<typeof CreateVoiceSessionRequestSchema>;

export const VoiceSessionTicketSchema = z.string().regex(/^[A-Za-z0-9_-]{32,256}$/);

export const CreateVoiceSessionResponseSchema = z.object({
  sessionId: VoiceSessionIdSchema,
  ticket: VoiceSessionTicketSchema,
  wsPath: z.literal("/ws/voice/session"),
  epoch: VoiceEpochSchema,
  limits: z.object({
    maxSessionMs: VoiceDurationMsSchema, idleTimeoutMs: VoiceDurationMsSchema, maxFrameBytes: z.number().int().positive(), preRollMs: VoiceDurationMsSchema,
  }).strict(),
}).strict();
export type CreateVoiceSessionResponse = z.infer<typeof CreateVoiceSessionResponseSchema>;

export const VoiceTalkUnavailableReasonSchema = z.enum(["disabled", "policy", "self_hosted_no_key", "allowance_exhausted", "provider_unavailable"]);

export const VoiceCapabilitiesSchema = z.object({
  contractVersion: z.literal(VOICE_SESSION_CONTRACT_VERSION),
  talk: z.object({
    status: z.enum(["available", "unavailable"]),
    reason: VoiceTalkUnavailableReasonSchema.optional(),
    personas: z.array(z.object({ id: VoicePersonaIdSchema, label: z.string().max(40), tone: z.string().max(40) }).strict()).max(16),
    supportsSpeed: z.boolean(),
    maxSessionMs: VoiceDurationMsSchema,
  }).strict(),
  dictation: z.object({ cloudLive: z.boolean() }).strict(),
  audioLocalityDefault: VoiceAudioLocalitySchema,
}).strict();
export type VoiceCapabilities = z.infer<typeof VoiceCapabilitiesSchema>;

export const VoiceSafeErrorResponseSchema = z.object({ error: SafeVoiceErrorCodeSchema.or(z.enum(["unauthorized", "forbidden", "invalid_request", "not_found"])) }).strict();
