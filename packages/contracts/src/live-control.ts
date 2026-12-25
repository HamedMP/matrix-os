import { z } from "zod/v4";

/** Live Control (spec 2798): the owner talks or types and Matrix operates a screen. */
export const LIVE_CONTROL_LIMITS = {
  /** One request from the owner, typed or transcribed. */
  requestTextMax: 2000,
  /** Text one `type` command may enter. */
  typedTextMax: 1000,
  /** Element names, option values, app and window names, overlay labels. */
  labelMax: 180,
  /** Replies shown in the bar (`say`, `done`). */
  replyMax: 400,
  /** One planner line; longer lines are cut and rejected. */
  lineMax: 1400,
  /** Elements in one observation, matching the shared-browser snapshot cap. */
  elementsMax: 100,
  invalidLinesPerCallMax: 3,
  scrollStepsMax: 20,
  waitMsMax: 5000,
  /** Up to three modifiers and one key. */
  chordKeysMax: 4,
  /** Lines one `act` call may carry; the rest are dropped. */
  linesPerCallMax: 8,
  commandsPerMinuteMax: 40,
  /** Characters of page text included when the screen is described to the model. */
  screenTextMax: 1500,
  clientFrameMaxBytes: 64 * 1024,
  /** One second of 16 kHz PCM16, base64 encoded. */
  audioChunkBase64Max: 44 * 1024,
  reviewTimeoutMs: 30_000,
  shellActionTimeoutMs: 3000,
  /** How long a client-run screen has to answer a read or a command. */
  clientScreenTimeoutMs: 8000,
  /** Tabs listed in one reading, matching the Browser's own tab cap. */
  tabsMax: 12,
  /** App names a client may offer at the start of a session. */
  appsMax: 80,
  idleTimeoutMs: 90_000,
  sessionMaxMs: 30 * 60_000,
} as const;

export const LIVE_CONTROL_MODIFIER_KEYS = ["ctrl", "alt", "shift", "meta"] as const;
export const LIVE_CONTROL_NAMED_KEYS = [
  "enter", "tab", "escape", "backspace", "delete", "space",
  "arrowup", "arrowdown", "arrowleft", "arrowright", "home", "end", "pageup", "pagedown",
  "f1", "f2", "f3", "f4", "f5", "f6", "f7", "f8", "f9", "f10", "f11", "f12",
] as const;

const ElementIndex = z.number().int().min(0).max(LIVE_CONTROL_LIMITS.elementsMax - 1);
const Label = z.string().min(1).max(LIVE_CONTROL_LIMITS.labelMax);
const Reply = z.string().min(1).max(LIVE_CONTROL_LIMITS.replyMax);
const Id = z.string().min(1).max(64).regex(/^[A-Za-z0-9_-]+$/);
/** A tab's number in the list the model was shown. Numbers are never reused within a session. */
const TabNumber = z.number().int().min(1).max(999);
const Key = z.string().regex(/^[a-z0-9]$/).or(z.enum(LIVE_CONTROL_NAMED_KEYS)).or(z.enum(LIVE_CONTROL_MODIFIER_KEYS));

/** One planner line, parsed. Commands are the only thing a plan can do. */
export const LiveControlCommandSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("click"), element: ElementIndex }).strict(),
  z.object({ kind: z.literal("type"), element: ElementIndex.optional(), text: z.string().max(LIVE_CONTROL_LIMITS.typedTextMax) }).strict(),
  z.object({ kind: z.literal("select"), element: ElementIndex, option: Label }).strict(),
  z.object({ kind: z.literal("press"), keys: z.array(Key).min(1).max(LIVE_CONTROL_LIMITS.chordKeysMax) }).strict(),
  z.object({ kind: z.literal("scroll"), direction: z.enum(["up", "down"]), steps: z.number().int().min(1).max(LIVE_CONTROL_LIMITS.scrollStepsMax) }).strict(),
  z.object({ kind: z.literal("open"), target: Label }).strict(),
  z.object({ kind: z.literal("focus"), target: Label }).strict(),
  // Tabs of the Matrix Browser. Only tabs the Browser opened for automation are listed or closed.
  z.object({ kind: z.literal("tab_new"), target: Label.optional() }).strict(),
  z.object({ kind: z.literal("tab_switch"), tab: TabNumber }).strict(),
  z.object({ kind: z.literal("tab_close"), tab: z.union([TabNumber, z.enum(["current", "all"])]) }).strict(),
  // Which of the two things a session can look at: the Browser's page or the Matrix desktop.
  z.object({ kind: z.literal("show"), surface: z.enum(["page", "desktop"]) }).strict(),
  z.object({ kind: z.literal("wait"), ms: z.number().int().min(1).max(LIVE_CONTROL_LIMITS.waitMsMax) }).strict(),
  z.object({ kind: z.literal("look") }).strict(),
  z.object({ kind: z.literal("say"), text: Reply }).strict(),
  z.object({ kind: z.literal("done"), summary: Reply }).strict(),
  z.object({ kind: z.literal("point"), element: ElementIndex, label: Label.optional() }).strict(),
  z.object({ kind: z.literal("circle"), element: ElementIndex }).strict(),
  z.object({ kind: z.literal("clear") }).strict(),
]);
export type LiveControlCommand = z.infer<typeof LiveControlCommandSchema>;

/** An interactive control in an observation. A secure field has no value to carry. */
export const LiveControlElementSchema = z.object({
  index: ElementIndex,
  role: z.string().min(1).max(40),
  name: z.string().max(LIVE_CONTROL_LIMITS.labelMax),
  /** Whether the control is ticked or disabled. Never a field's contents. */
  state: z.string().regex(/^(?:checked|unchecked|disabled)(?: disabled)?$/).optional(),
  secure: z.literal(true).optional(),
}).strict();
export type LiveControlElement = z.infer<typeof LiveControlElementSchema>;

export const LiveControlObservationSchema = z.object({
  id: Id,
  elements: z.array(LiveControlElementSchema).max(LIVE_CONTROL_LIMITS.elementsMax),
}).strict();
/** What a client that runs a screen itself sends back for one reading. */
export const LiveControlClientReadingSchema = LiveControlObservationSchema.extend({
  title: Label.optional(),
  /** Visible text. Untrusted, like everything else on a screen. */
  text: z.string().max(LIVE_CONTROL_LIMITS.screenTextMax).optional(),
  /** Names of the buttons closest to the cursor: what Enter is most likely to trigger there. */
  near: z.array(Label).max(12).optional(),
}).strict();
export type LiveControlClientReading = z.infer<typeof LiveControlClientReadingSchema>;
export type LiveControlObservation = z.infer<typeof LiveControlObservationSchema>;

export const LIVE_CONTROL_REVIEW_ACTIONS = ["send", "publish", "delete", "pay", "sign_out"] as const;
export type LiveControlReviewAction = (typeof LIVE_CONTROL_REVIEW_ACTIONS)[number];

/** `mac` is the owner's own Mac, read and driven by their Electron Desktop app. */
export const LIVE_CONTROL_SCREENS = ["matrix_browser", "mac"] as const;
export type LiveControlScreenKind = (typeof LIVE_CONTROL_SCREENS)[number];
/** Why a client-run screen could not read or act. Fixed codes only; no client text reaches the model. */
export const LIVE_CONTROL_SCREEN_FAILURES = ["screen_changed", "unsupported", "unavailable", "needs_permission", "refused"] as const;
export const LIVE_CONTROL_PHASES = ["connecting", "idle", "acting", "reviewing", "paused", "ended"] as const;
export type LiveControlPhase = (typeof LIVE_CONTROL_PHASES)[number];
/** The only error text a client ever receives. Details stay in gateway logs. */
export const LIVE_CONTROL_ERROR_CODES = ["unavailable", "busy", "screen_changed", "refused", "review_timeout", "rate_limited", "invalid_frame", "internal", "owner_page"] as const;
export type LiveControlErrorCode = (typeof LIVE_CONTROL_ERROR_CODES)[number];
export const LIVE_CONTROL_END_REASONS = ["stopped", "superseded", "idle", "expired", "disconnected", "shutdown", "unavailable"] as const;
export type LiveControlEndReason = (typeof LIVE_CONTROL_END_REASONS)[number];

/** Base64 of one chunk of 16 kHz mono PCM16; 32 KiB of audio is one second. */
const AudioChunk = z.string().min(4).max(LIVE_CONTROL_LIMITS.audioChunkBase64Max).regex(/^[A-Za-z0-9+/]+={0,2}$/);

export const LiveControlClientFrameSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("start"), screen: z.enum(LIVE_CONTROL_SCREENS), voiceReplies: z.boolean().optional(),
    /** This client can also read and operate its own Matrix desktop, beside the Matrix Browser. */
    desktop: z.boolean().optional(),
    /** Names of the apps this client can open by name. */
    apps: z.array(Label).max(LIVE_CONTROL_LIMITS.appsMax).optional(),
  }).strict(),
  z.object({ type: z.literal("audio"), data: AudioChunk }).strict(),
  z.object({ type: z.literal("text"), text: z.string().min(1).max(LIVE_CONTROL_LIMITS.requestTextMax) }).strict(),
  z.object({ type: z.literal("stop") }).strict(),
  z.object({ type: z.literal("end") }).strict(),
  z.object({ type: z.literal("review.answer"), reviewId: Id, allow: z.boolean() }).strict(),
  z.object({ type: z.literal("shell.result"), actionId: Id, ok: z.boolean() }).strict(),
  // A client that runs the screen itself (the Mac) answers the brain's reads and commands with these.
  z.object({ type: z.literal("screen.reading"), requestId: Id, reading: LiveControlClientReadingSchema }).strict(),
  z.object({ type: z.literal("screen.result"), requestId: Id, ok: z.literal(true) }).strict(),
  z.object({ type: z.literal("screen.failed"), requestId: Id, code: z.enum(LIVE_CONTROL_SCREEN_FAILURES) }).strict(),
  z.object({ type: z.literal("ping") }).strict(),
]);
export type LiveControlClientFrame = z.infer<typeof LiveControlClientFrameSchema>;

export const LiveControlServerFrameSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("ready"), sessionId: Id }).strict(),
  z.object({ type: z.literal("state"), phase: z.enum(LIVE_CONTROL_PHASES), revision: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER) }).strict(),
  // Also carries overlay commands (point, circle, clear): the client draws those and acts on nothing.
  z.object({ type: z.literal("command"), command: LiveControlCommandSchema, element: LiveControlElementSchema.optional() }).strict(),
  z.object({
    type: z.literal("review.request"), reviewId: Id, action: z.enum(LIVE_CONTROL_REVIEW_ACTIONS),
    element: LiveControlElementSchema.optional(), expiresInMs: z.number().int().min(1).max(LIVE_CONTROL_LIMITS.reviewTimeoutMs),
  }).strict(),
  z.object({ type: z.literal("review.closed"), reviewId: Id, outcome: z.enum(["allowed", "denied", "timeout", "cancelled"]) }).strict(),
  z.object({ type: z.literal("shell.action"), actionId: Id, kind: z.enum(["open", "focus"]), target: Label }).strict(),
  z.object({ type: z.literal("screen.observe"), requestId: Id }).strict(),
  z.object({ type: z.literal("screen.execute"), requestId: Id, readingId: Id, command: LiveControlCommandSchema, element: LiveControlElementSchema.optional() }).strict(),
  z.object({ type: z.literal("say"), text: Reply }).strict(),
  z.object({ type: z.literal("caption"), role: z.enum(["owner", "assistant"]), text: z.string().min(1).max(LIVE_CONTROL_LIMITS.replyMax) }).strict(),
  z.object({ type: z.literal("audio"), data: AudioChunk }).strict(),
  z.object({ type: z.literal("error"), code: z.enum(LIVE_CONTROL_ERROR_CODES) }).strict(),
  z.object({ type: z.literal("ended"), reason: z.enum(LIVE_CONTROL_END_REASONS) }).strict(),
  z.object({ type: z.literal("pong") }).strict(),
]);
export type LiveControlServerFrame = z.infer<typeof LiveControlServerFrameSchema>;

export const LiveControlCapabilitiesSchema = z.object({
  status: z.enum(["ready", "unavailable"]),
  reason: z.enum(["disabled", "no_browser", "no_live_model"]).optional(),
  screens: z.array(z.enum(LIVE_CONTROL_SCREENS)).max(LIVE_CONTROL_SCREENS.length),
}).strict();
export type LiveControlCapabilities = z.infer<typeof LiveControlCapabilitiesSchema>;

export const LIVE_CONTROL_ACTION_SPEEDS = ["deliberate", "balanced", "fast"] as const;
export type LiveControlActionSpeed = (typeof LIVE_CONTROL_ACTION_SPEEDS)[number];
/** Pause before each command, so the owner can follow what happens. */
export const LIVE_CONTROL_ACTION_PACE_MS: Record<LiveControlActionSpeed, number> = { deliberate: 800, balanced: 150, fast: 0 };
export const LIVE_CONTROL_INSTRUCTIONS_MAX = 4000;

/** The owner's Live Control preferences. `revision` guards against a lost update. */
export const LiveControlSettingsSchema = z.object({
  version: z.literal(1),
  revision: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  actionSpeed: z.enum(LIVE_CONTROL_ACTION_SPEEDS),
  /** Play the model's spoken replies. Written replies always show. */
  voiceReplies: z.boolean(),
  /** Standing instructions added to every session. Never sent anywhere but the live model. */
  instructions: z.string().max(LIVE_CONTROL_INSTRUCTIONS_MAX),
}).strict();
export type LiveControlSettings = z.infer<typeof LiveControlSettingsSchema>;
export const DEFAULT_LIVE_CONTROL_SETTINGS: LiveControlSettings = { version: 1, revision: 0, actionSpeed: "balanced", voiceReplies: false, instructions: "" };

/** PostHog flag that shows Live Control in a client. The gateway's own gate is separate. */
export const LIVE_CONTROL_FEATURE_FLAG = "live_control";
