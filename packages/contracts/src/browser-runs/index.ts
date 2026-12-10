import { z } from "zod/v4";

/**
 * Agent browser use (spec 2787 browser-use.md, Figma section 84). One run state machine is shared by
 * the run card, the live view, Activity, the inbox and mobile. The gateway is the single writer;
 * every write carries the run's revision.
 */

const Id = z.string().min(1).max(128).regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/);
const Timestamp = z.string().datetime();
const ComputerId = z.string().min(1).max(128);

export const BROWSER_RUN_STATES = [
  "first_use", "queued", "browsing", "waiting_approval", "handoff", "owner_control", "done", "failed", "stopped", "expired",
] as const;
export const BrowserRunStateSchema = z.enum(BROWSER_RUN_STATES);
export type BrowserRunState = z.infer<typeof BrowserRunStateSchema>;

/** Runs in these states can still change; the rest are terminal. */
export const ACTIVE_BROWSER_RUN_STATES: readonly BrowserRunState[] = ["first_use", "queued", "browsing", "waiting_approval", "handoff", "owner_control"];

/** The broker phase that backs a state (existing shared-browser broker). */
export const BrowserBrokerPhaseSchema = z.enum(["idle", "agent", "pausing", "paused", "human", "resuming", "unavailable"]);
export type BrowserBrokerPhase = z.infer<typeof BrowserBrokerPhaseSchema>;

export const BROWSER_RISK_CLASSES = ["sign_in", "credentials", "purchase", "submit", "send", "download", "upload", "delete", "permission", "unknown"] as const;
export const BrowserRiskClassSchema = z.enum(BROWSER_RISK_CLASSES);
export type BrowserRiskClass = z.infer<typeof BrowserRiskClassSchema>;

/** Only these classes can be pre-approved on a routine. */
export const PREAPPROVABLE_RISK_CLASSES = ["purchase", "submit", "send", "download", "delete"] as const satisfies readonly BrowserRiskClass[];

export const BrowserHarnessSchema = z.enum(["claude", "codex", "pi", "opencode", "hermes", "openclaw"]);

export const BrowserActorSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("chat_agent"), chatId: Id, turnId: Id, harness: BrowserHarnessSchema }),
  z.strictObject({ kind: z.literal("rabbit"), rabbitId: Id, routineId: Id.optional(), routineRevision: z.number().int().nonnegative().optional(), chatId: Id.optional(), turnId: Id.optional() }),
  z.strictObject({ kind: z.literal("matrix_rabbit"), rabbitId: Id, chatId: Id, turnId: Id }),
  z.strictObject({ kind: z.literal("swarm_child"), nodeId: Id, parentNodeId: Id }),
]);
export type BrowserActor = z.infer<typeof BrowserActorSchema>;

/** A site the run touched and what it did there ("united.com · submitted 1 form"), derived from steps. */
export const BrowserTouchedSiteSchema = z.strictObject({
  origin: z.string().max(253),
  /** "submitted 1 form"; empty when the run only read pages. */
  did: z.string().max(80),
});

export const BrowserRunResultSchema = z.strictObject({
  summary: z.string().max(500),
  url: z.string().url().max(2048).nullable(),
  /** Result panel heading (84.6): "Fare held · United 1528 · until Dec 9, 11:59 pm". */
  headline: z.string().max(160).optional(),
  /** One line under the heading: "Confirmation HX42QZ · $412.30 due at booking". */
  detail: z.string().max(200).optional(),
  /** The step the result screenshot comes from. */
  atStep: z.number().int().min(1).max(500).optional(),
  touched: z.array(BrowserTouchedSiteSchema).max(20).optional(),
});
export type BrowserRunResult = z.infer<typeof BrowserRunResultSchema>;

/**
 * One field the agent filled, as the approval shows it. `value` is null for a sensitive field (password,
 * OTP, card, email the owner marked private): the card reads "hidden" and the value never leaves the broker.
 */
export const BrowserApprovalFieldSchema = z.strictObject({
  label: z.string().min(1).max(40),
  value: z.string().max(120).nullable(),
  /** Shown in the mono face (codes, amounts, names read from the page). */
  mono: z.boolean().optional(),
});
export type BrowserApprovalField = z.infer<typeof BrowserApprovalFieldSchema>;

/** A pending risky step. `riskClass` and the amount are server-set, never taken from the agent. */
export const BrowserApprovalSchema = z.strictObject({
  approvalId: Id,
  riskClass: BrowserRiskClassSchema,
  /** "codex wants to submit a form". */
  title: z.string().max(160),
  /** The agent's own reason, shown as "the agent says". */
  why: z.string().max(500).nullable(),
  origin: z.string().max(253),
  amountMinor: z.number().int().nonnegative().optional(),
  currency: z.string().regex(/^[A-Z]{3}$/).optional(),
  expiresAt: Timestamp,
  /** The page the step is on: "Booking details", "Checkout". The card shows "<page> · <origin>". */
  page: z.string().max(80).optional(),
  /** Field names the agent filled, sensitive values hidden (Figma `Browser/Approval` Details). */
  fields: z.array(BrowserApprovalFieldSchema).max(8).optional(),
});
export type BrowserApproval = z.infer<typeof BrowserApprovalSchema>;

export const BrowserRunSchema = z.strictObject({
  runId: Id,
  computerId: ComputerId,
  computerName: z.string().max(64),
  actor: BrowserActorSchema,
  /** "codex", "Pixel": the actor's display name. */
  actorLabel: z.string().max(64),
  windowId: Id.nullable(),
  state: BrowserRunStateSchema,
  phase: BrowserBrokerPhaseSchema,
  title: z.string().max(160),
  url: z.string().max(2048).nullable(),
  lastStep: z.string().max(200).nullable(),
  stepCount: z.number().int().min(0).max(500),
  /** Queue position while `queued` ("2 of 2 windows busy"). */
  queue: z.strictObject({ position: z.number().int().positive(), busyWindows: z.number().int().nonnegative(), totalWindows: z.number().int().positive() }).nullable(),
  approval: BrowserApprovalSchema.nullable(),
  /** One line on what did not happen, set on `failed`, `stopped` and `expired`. */
  reason: z.string().max(200).nullable(),
  result: BrowserRunResultSchema.nullable(),
  revision: z.number().int().nonnegative(),
  startedAt: Timestamp,
  endedAt: Timestamp.nullable(),
  /** Set while `owner_control`: when the owner took this window (84.4 "Control since 10:42"). */
  controlSince: Timestamp.nullable().optional(),
});
export type BrowserRun = z.infer<typeof BrowserRunSchema>;

export const MAX_BROWSER_RUN_STEPS = 500;

export const BrowserRunStepSchema = z.strictObject({
  runId: Id,
  seq: z.number().int().min(1).max(MAX_BROWSER_RUN_STEPS),
  /** "Opened", "Type", "Click". */
  verb: z.string().min(1).max(32),
  /** Sensitive targets arrive as "hidden". */
  targetLabel: z.string().max(200),
  state: z.enum(["done", "running", "needs_you", "failed", "hidden"]),
  riskClass: BrowserRiskClassSchema.nullable(),
  decisionRef: Id.nullable(),
  thumbRef: Id.nullable(),
  durationMs: z.number().int().nonnegative().nullable(),
  at: Timestamp,
});
export type BrowserRunStep = z.infer<typeof BrowserRunStepSchema>;

const Cursor = z.string().min(1).max(256);

export const BrowserRunsListRequestSchema = z.strictObject({
  computerId: ComputerId.optional(),
  chatId: Id.optional(),
  state: BrowserRunStateSchema.optional(),
  cursor: Cursor.optional(),
  limit: z.number().int().min(1).max(100).default(50),
});
export type BrowserRunsListRequest = z.input<typeof BrowserRunsListRequestSchema>;

export const BrowserRunsListResponseSchema = z.strictObject({
  runs: z.array(BrowserRunSchema).max(100),
  nextCursor: Cursor.nullable(),
});
export type BrowserRunsListResponse = z.infer<typeof BrowserRunsListResponseSchema>;

export const BrowserRunStepsRequestSchema = z.strictObject({ runId: Id, cursor: Cursor.optional() });
export const BrowserRunStepsResponseSchema = z.strictObject({
  steps: z.array(BrowserRunStepSchema).max(100),
  nextCursor: Cursor.nullable(),
});
export type BrowserRunStepsResponse = z.infer<typeof BrowserRunStepsResponseSchema>;

/** Stop, take control and hand back are revision-checked writes. */
export const BrowserRunControlRequestSchema = z.strictObject({ runId: Id, baseRevision: z.number().int().nonnegative() });
export type BrowserRunControlRequest = z.infer<typeof BrowserRunControlRequestSchema>;

export const BrowserDecisionSchema = z.enum(["allow_once", "allow_in_chat", "not_now", "cancel"]);
export type BrowserDecision = z.infer<typeof BrowserDecisionSchema>;

/** `allow_in_chat` is never offered for these classes. */
export const NO_CHAT_GRANT_RISK_CLASSES = ["purchase", "delete", "unknown"] as const satisfies readonly BrowserRiskClass[];

export function browserDecisionsFor(riskClass: BrowserRiskClass): BrowserDecision[] {
  return (NO_CHAT_GRANT_RISK_CLASSES as readonly BrowserRiskClass[]).includes(riskClass)
    ? ["allow_once", "not_now", "cancel"]
    : ["allow_once", "allow_in_chat", "not_now", "cancel"];
}

/** The server rejects `allow_in_chat` for a class in `NO_CHAT_GRANT_RISK_CLASSES` (`invalid_action`). */
export const BrowserDecideRequestSchema = z.strictObject({
  runId: Id,
  approvalId: Id,
  decision: BrowserDecisionSchema,
  via: z.enum(["studio", "mobile_action", "channel_link", "voice"]),
});
export type BrowserDecideRequest = z.infer<typeof BrowserDecideRequestSchema>;

export const BrowserAgentAccessSchema = z.strictObject({
  computerId: ComputerId,
  state: z.enum(["unset", "allowed", "denied"]),
  mode: z.enum(["risky", "every_action"]),
  /** Windows in use / cap on this computer. */
  windowsInUse: z.number().int().nonnegative(),
  windowCap: z.number().int().positive(),
  /** Origins with a saved sign-in in the Agents profile. */
  signedInSites: z.array(z.string().max(253)).max(200),
  revision: z.number().int().nonnegative(),
  /** Display name for the Settings list (84.16). */
  computerName: z.string().max(64).optional(),
  /** Plan or kind shown before the windows: "Starter", "Builder", "Your machine (8 GB)". */
  computerKind: z.string().max(48).optional(),
  /** Runs waiting for a window on this computer. */
  queued: z.number().int().nonnegative().max(32).optional(),
  online: z.boolean().optional(),
});
export type BrowserAgentAccess = z.infer<typeof BrowserAgentAccessSchema>;

/**
 * Settings › Browser › Agent access (84.16): every computer the owner has, plus the one approval mode
 * ("When agents ask you") that applies to all of them.
 */
export const BrowserAgentAccessListResponseSchema = z.strictObject({
  computers: z.array(BrowserAgentAccessSchema).max(64),
  mode: z.enum(["risky", "every_action"]),
});
export type BrowserAgentAccessListResponse = z.infer<typeof BrowserAgentAccessListResponseSchema>;

/** Sets the approval mode on every computer at once (one statement server-side). */
export const BrowserAgentModeSetRequestSchema = z.strictObject({ mode: z.enum(["risky", "every_action"]) });
export type BrowserAgentModeSetRequest = z.infer<typeof BrowserAgentModeSetRequestSchema>;

export const BrowserAgentAccessSetRequestSchema = z.strictObject({
  computerId: ComputerId,
  state: z.enum(["allowed", "denied"]),
  mode: z.enum(["risky", "every_action"]),
  baseRevision: z.number().int().nonnegative(),
});
export type BrowserAgentAccessSetRequest = z.infer<typeof BrowserAgentAccessSetRequestSchema>;

export const RoutineBrowserPreapprovalSchema = z.strictObject({
  id: Id,
  rabbitId: Id,
  routineId: Id,
  routineRevision: z.number().int().nonnegative(),
  origin: z.string().max(253),
  actionClass: z.enum(PREAPPROVABLE_RISK_CLASSES),
  maxAmountMinor: z.number().int().nonnegative().optional(),
  currency: z.string().regex(/^[A-Z]{3}$/).optional(),
  createdAt: Timestamp,
  revokedAt: Timestamp.nullable(),
});
export type RoutineBrowserPreapproval = z.infer<typeof RoutineBrowserPreapprovalSchema>;

/** One routine's live pre-approvals, as Settings lists them ("Pixel · Weekly Lighthouse"). */
export const BrowserPreapprovalGroupSchema = z.strictObject({
  rabbitId: Id,
  routineId: Id,
  rabbitName: z.string().max(64),
  routineName: z.string().max(80),
  items: z.array(RoutineBrowserPreapprovalSchema).min(1).max(16),
});
export type BrowserPreapprovalGroup = z.infer<typeof BrowserPreapprovalGroupSchema>;

export const BrowserPreapprovalListResponseSchema = z.strictObject({ groups: z.array(BrowserPreapprovalGroupSchema).max(256) });
export type BrowserPreapprovalListResponse = z.infer<typeof BrowserPreapprovalListResponseSchema>;

/** Revokes every live pre-approval on one routine (owner session only). */
export const BrowserPreapprovalRevokeRequestSchema = z.strictObject({ rabbitId: Id, routineId: Id });
export type BrowserPreapprovalRevokeRequest = z.infer<typeof BrowserPreapprovalRevokeRequestSchema>;

export const BROWSER_RUNS_ERROR_CODES = [
  "queued", "browser_unavailable", "approval_unavailable", "no_access", "rate_limited", "unavailable", "stale_approval", "forbidden", "invalid_action",
] as const;
export const BrowserRunsErrorCodeSchema = z.enum(BROWSER_RUNS_ERROR_CODES);
export type BrowserRunsErrorCode = z.infer<typeof BrowserRunsErrorCodeSchema>;

/** Ordered stream events (WS-2 per-computer stream). */
export const BrowserRunEventSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("browser.run"), runId: Id, computerId: ComputerId, state: BrowserRunStateSchema, stepCount: z.number().int().min(0).max(500), revision: z.number().int().nonnegative() }),
  z.strictObject({ type: z.literal("browser.run.step"), runId: Id, seq: z.number().int().min(1).max(500) }),
  z.strictObject({ type: z.literal("browser.queue"), computerId: ComputerId, depth: z.number().int().nonnegative() }),
]);
export type BrowserRunEvent = z.infer<typeof BrowserRunEventSchema>;

/** Settings › Browser (84.16 tabs, Figma 20.7): the owner's browser choices, one revisioned row. */
export const BrowserPreferencesSchema = z.strictObject({
  defaultRoute: z.enum(["project", "this_mac", "ask"]),
  onRouteLost: z.enum(["ask", "this_mac"]),
  allowStreamed: z.boolean(),
  agentsCanDrive: z.boolean(),
  saveDownloadsTo: z.enum(["routing", "this_mac"]),
  revision: z.number().int().nonnegative(),
});
export type BrowserPreferences = z.infer<typeof BrowserPreferencesSchema>;

/** A computer's browser profile as Settings lists it; read-only. `bytes` is omitted when unknown. */
export const BrowserProfileSummarySchema = z.strictObject({
  computerId: ComputerId,
  computerName: z.string().max(64),
  kind: z.enum(["cloud", "this_mac", "ssh"]),
  profile: z.string().min(1).max(64),
  signIns: z.number().int().nonnegative().max(10_000),
  bytes: z.number().int().nonnegative().optional(),
});
export type BrowserProfileSummary = z.infer<typeof BrowserProfileSummarySchema>;

export const BrowserSettingsResponseSchema = z.strictObject({
  profiles: z.array(BrowserProfileSummarySchema).max(32),
  preferences: BrowserPreferencesSchema,
});
export type BrowserSettingsResponse = z.infer<typeof BrowserSettingsResponseSchema>;

/** A change to some preferences, against the revision the owner saw. */
export const BrowserPreferencesSetRequestSchema = BrowserPreferencesSchema.omit({ revision: true }).partial().extend({
  baseRevision: z.number().int().nonnegative(),
}).strict();
export type BrowserPreferencesSetRequest = z.infer<typeof BrowserPreferencesSetRequestSchema>;

/** `browser.stream.open`: the live view's 60 s single-use ticket, the socket's second factor. */
export const BrowserStreamOpenRequestSchema = z.strictObject({ runId: Id });
export const BrowserStreamOpenResponseSchema = z.strictObject({ ticket: z.string().regex(/^[A-Za-z0-9_-]{43}$/), expiresAt: Timestamp });
export type BrowserStreamOpenResponse = z.infer<typeof BrowserStreamOpenResponseSchema>;

/** `WS /ws/browser/runs/:runId/view` frames. Input frames are accepted only in `owner_control`. */
export const BrowserViewServerFrameSchema = z.discriminatedUnion("t", [
  z.strictObject({ t: z.literal("meta"), runId: Id, windowId: Id }),
  z.strictObject({ t: z.literal("frame"), seq: z.number().int().nonnegative(), cssWidth: z.number().int().positive().max(10_000), cssHeight: z.number().int().positive().max(10_000), scrollX: z.number(), scrollY: z.number(), ts: z.number().int().nonnegative() }),
  z.strictObject({ t: z.literal("state"), state: BrowserRunStateSchema, phase: BrowserBrokerPhaseSchema }),
  z.strictObject({ t: z.literal("stale") }),
]);
const Normalized = z.number().min(0).max(1);
export const BrowserViewClientFrameSchema = z.discriminatedUnion("t", [
  z.strictObject({ t: z.literal("tap"), seq: z.number().int().nonnegative(), x: Normalized, y: Normalized }),
  z.strictObject({ t: z.literal("scroll"), seq: z.number().int().nonnegative(), x: Normalized, y: Normalized, dx: z.number().min(-2000).max(2000), dy: z.number().min(-2000).max(2000) }),
  z.strictObject({ t: z.literal("text"), text: z.string().max(256) }),
  z.strictObject({ t: z.literal("key"), key: z.enum(["Enter", "Tab", "Backspace", "Escape", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"]) }),
]);
export type BrowserViewClientFrame = z.infer<typeof BrowserViewClientFrameSchema>;
