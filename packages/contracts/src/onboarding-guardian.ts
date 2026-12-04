import { z } from "zod/v4";
import { SAFE_SLUG } from "#contract-primitives";

/**
 * Wire contracts for the Onboarding Guardian (spec 2711). The platform's
 * internal Guardian API, the central Guardian service and the VPS watcher all
 * parse these schemas, so a summary or message has one shape everywhere.
 */

/** Clerk user ID as accepted by account deletion and the onboarding guardian. */
export const GuardianOwnerIdSchema = z.string().regex(/^user_[A-Za-z0-9_-]{1,150}$/);
/** A Matrix computer handle, as the platform's internal routes accept it. */
export const GuardianHandleSchema = z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/);
const SlugSchema = z.string().regex(SAFE_SLUG);
const IsoSchema = z.iso.datetime();

export const GUARDIAN_JOURNEY_PHASES = [
  "account_required",
  "plan_required",
  "payment_settling",
  "install_choices_required",
  "provisioning",
  "provisioning_failed",
  "first_run",
  "ready",
] as const;
export const GuardianJourneyPhaseSchema = z.enum(GUARDIAN_JOURNEY_PHASES);

export const GUARDIAN_WATCHED_SERVICES = ["matrix-gateway", "matrix-shell", "matrix-sync-agent", "matrix-code"] as const;

export const GUARDIAN_MESSAGE_MAX_CHARS = 600;
export const GUARDIAN_INCIDENT_CURSOR_PATTERN = /^(\d{1,20}):(\d{1,19})$/;
// Not a bigint literal: the shell imports this module and targets below ES2020.
const INT8_MAX = BigInt("9223372036854775807");

/** `<xid8>:<seq>`, both within signed 64-bit range so Postgres casts cannot fail. */
export const GuardianIncidentCursorSchema = z.string().max(40).refine((value) => {
  const match = GUARDIAN_INCIDENT_CURSOR_PATTERN.exec(value);
  return match !== null && BigInt(match[1]!) <= INT8_MAX && BigInt(match[2]!) <= INT8_MAX;
});

/**
 * Fixed incident summary a VPS watcher sends. It carries only rule metadata,
 * counts and a redacted fingerprint: never log lines, chat, file or terminal text.
 */
export const IncidentSummarySchema = z.strictObject({
  handle: GuardianHandleSchema,
  clerkUserId: GuardianOwnerIdSchema,
  ruleId: SlugSchema,
  errorClass: SlugSchema,
  phase: GuardianJourneyPhaseSchema,
  service: z.enum(GUARDIAN_WATCHED_SERVICES),
  /** A route or feature name, never free text. */
  action: z.string().min(1).max(80).regex(/^[A-Za-z0-9_./:-]+$/),
  count: z.number().int().min(1).max(10_000),
  fingerprint: z.string().regex(/^[a-f0-9]{16}$/),
  at: IsoSchema,
});
export type IncidentSummary = z.infer<typeof IncidentSummarySchema>;

export const GuardianIncidentResponseSchema = z.object({
  status: z.enum(["inserted", "duplicate", "inactive"]),
  windowEndsAt: IsoSchema.nullable(),
});

export const GuardianMuteRequestSchema = z.strictObject({
  handle: GuardianHandleSchema,
  clerkUserId: GuardianOwnerIdSchema,
  muted: z.boolean(),
});

export const GuardianWindowResponseSchema = z.object({ windowEndsAt: IsoSchema.nullable() });

/**
 * A phase as the users page reports it. Readers accept phases they do not know
 * yet, so one new platform phase cannot reject a whole page; they skip such users.
 */
export const GuardianReportedPhaseSchema = z.union([GuardianJourneyPhaseSchema, z.string().regex(/^[a-z0-9_]{1,64}$/)]);

export const GuardianUserSummarySchema = z.object({
  clerkUserId: GuardianOwnerIdSchema,
  handle: GuardianHandleSchema.nullable(),
  journey: z.object({ phase: GuardianReportedPhaseSchema }).passthrough(),
  phaseEnteredAt: IsoSchema,
  stalledSince: IsoSchema.nullable(),
  muted: z.boolean(),
  messagesToday: z.number().int().min(0),
  /** Null until the first chat succeeds; absent from platforms that predate it. */
  firstChatOkAt: IsoSchema.nullable().optional(),
  windowEndsAt: IsoSchema.optional(),
});

export const GuardianUsersResponseSchema = z.object({
  users: z.array(GuardianUserSummarySchema),
  nextCursor: GuardianOwnerIdSchema.nullable(),
});

export const GuardianStallRuleSchema = z.object({
  phase: z.string().min(1).max(64),
  maxDurationSeconds: z.number().int().positive(),
  severity: z.string().min(1).max(32),
});

export const GuardianStallRulesResponseSchema = z.object({ rules: z.array(GuardianStallRuleSchema) });

/** An incident as the platform's `GET /internal/guardian/incidents` returns it. */
export const GuardianIncidentRecordSchema = z.object({
  id: z.string().regex(/^ginc_[a-f0-9]{32}$/),
  clerkUserId: GuardianOwnerIdSchema,
  handle: GuardianHandleSchema.nullable(),
  source: z.string().min(1).max(32).regex(/^[a-z0-9_-]+$/),
  ruleId: SlugSchema,
  errorClass: z.string().min(1).max(160).regex(/^[A-Za-z0-9_.:-]+$/),
  phase: z.string().min(1).max(64).nullable(),
  payload: z.record(z.string(), z.unknown()),
  dedupKey: z.string().min(1).max(512),
  receivedAt: IsoSchema,
});
export type GuardianIncidentRecord = z.infer<typeof GuardianIncidentRecordSchema>;

export const GuardianIncidentsResponseSchema = z.object({
  incidents: z.array(GuardianIncidentRecordSchema),
  nextCursor: GuardianIncidentCursorSchema.nullable(),
});

/** Central-chosen incident key; one user message per incident. */
export const GuardianIncidentIdSchema = z.string().min(1).max(128).regex(/^[A-Za-z0-9_:-]+$/);

// Ruling R22: Guardian user messages are English-only. Only printable ASCII,
// newline and ’ ‘ “ ” – — … may appear. An allowlist closes every look-alike,
// invisible, combining and homoglyph trick at once, which a denylist cannot.
const GUARDIAN_MESSAGE_CHARS = /^[\x20-\x7E\n\u2018\u2019\u201C\u201D\u2013\u2014\u2026]+$/;

/**
 * The one character allowlist every hop applies to a Guardian user message
 * (central safe-message, the platform's internal messages route and the VPS
 * gateway): 1-600 characters of printable ASCII, newline and ’ ‘ “ ” – — ….
 */
export function isGuardianMessageText(text: string): boolean {
  return text.length <= GUARDIAN_MESSAGE_MAX_CHARS && GUARDIAN_MESSAGE_CHARS.test(text);
}

/** Plain text only, within the shared allowlist. */
const GuardianTextSchema = z.string().trim().min(1).max(GUARDIAN_MESSAGE_MAX_CHARS)
  .refine(isGuardianMessageText);

/** Where a Guardian message is shown: the pre-VPS help card or the VPS Guardian thread. */
export const GUARDIAN_MESSAGE_SURFACES = ["pre_vps", "vps"] as const;
export const GuardianMessageSurfaceSchema = z.enum(GUARDIAN_MESSAGE_SURFACES);
export type GuardianMessageSurface = z.infer<typeof GuardianMessageSurfaceSchema>;

export const GuardianMessageRequestSchema = z.strictObject({
  clerkUserId: GuardianOwnerIdSchema,
  incidentId: GuardianIncidentIdSchema,
  text: GuardianTextSchema,
  /** The surface central gated automatic send on; the platform refuses to deliver anywhere else. */
  surface: GuardianMessageSurfaceSchema,
});

/** `vps_asleep`/`vps_unreachable` are answered before reserving, so no slot is spent. */
export const GUARDIAN_MESSAGE_STATUSES = [
  "delivered",
  "stored",
  "muted",
  "daily_limit",
  "duplicate",
  "inactive",
  "vps_refused",
  "vps_unreachable",
  "vps_asleep",
  /** Reserved (slot spent) but the VPS did not take it; final, never retried. */
  "vps_delivery_failed",
  /** The platform would deliver on another surface than central gated on; not reserved, final for the case. */
  "surface_mismatch",
] as const;
export type GuardianMessageStatus = (typeof GUARDIAN_MESSAGE_STATUSES)[number];
export const GuardianMessageResponseSchema = z.object({ status: z.enum(GUARDIAN_MESSAGE_STATUSES) });

/** Platform -> VPS gateway `POST /api/guardian/message` body. */
export const GuardianVpsMessageSchema = z.strictObject({
  id: z.string().regex(/^gmsg_[a-f0-9]{32}$/),
  incidentId: GuardianIncidentIdSchema,
  text: GuardianTextSchema,
});
export type GuardianVpsMessage = z.infer<typeof GuardianVpsMessageSchema>;

const GUARDIAN_TIP_MESSAGE_ID = /^msg_guardian_[a-f0-9]{32}$/;

/**
 * Chat message ID of a delivered Guardian tip. One platform message maps to one
 * chat message, so a retried delivery finds the row instead of appending twice.
 */
export function guardianTipMessageId(guardianMessageId: GuardianVpsMessage["id"]): string {
  return `msg_guardian_${guardianMessageId.slice("gmsg_".length)}`;
}

/** True only for a Guardian tip's chat message, which shows "Stop these tips". */
export function isGuardianTipMessageId(id: string): boolean {
  return GUARDIAN_TIP_MESSAGE_ID.test(id);
}
