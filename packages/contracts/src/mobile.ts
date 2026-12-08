import { z } from "zod/v4";

/**
 * Studio v2 mobile contracts (spec 2794 §5). Push actions use single-use
 * action tokens plus a device proof, so a leaked push payload alone cannot
 * decide anything.
 */

const BASE64URL_32_BYTES = /^[A-Za-z0-9_-]{43}$/;
const SHA256_HEX = /^[0-9a-f]{64}$/;

export const MobileCapabilitySchema = z.enum(["actions_v1", "live_activity_v1", "widget_v1", "nse_badge_v1"]);
export type MobileCapability = z.infer<typeof MobileCapabilitySchema>;

/** `PUT /api/mobile/devices/capabilities`. The secret is sent once, at registration, over TLS. */
export const MobileCapabilitiesRequestSchema = z.object({
  pushTokenHash: z.string().regex(SHA256_HEX),
  capabilities: z.array(MobileCapabilitySchema).max(8),
  appBuild: z.string().min(1).max(32).regex(/^[A-Za-z0-9._+-]+$/),
  deviceSecret: z.string().regex(BASE64URL_32_BYTES),
}).strict();
export type MobileCapabilitiesRequest = z.infer<typeof MobileCapabilitiesRequestSchema>;

export const MobileActionDecisionSchema = z.enum(["approve", "deny"]);
export type MobileActionDecision = z.infer<typeof MobileActionDecisionSchema>;

/**
 * `POST /api/mobile/actions`. `proof = HMAC-SHA256(deviceSecret, tokenHash‖decision‖clientRequestId‖issuedAt)`,
 * base64url without padding, where `tokenHash` is the hex SHA-256 of the raw token.
 */
export const MobileActionRequestSchema = z.object({
  token: z.string().regex(BASE64URL_32_BYTES),
  decision: MobileActionDecisionSchema,
  clientRequestId: z.string().uuid(),
  issuedAt: z.number().int().min(0),
  proof: z.string().regex(BASE64URL_32_BYTES),
}).strict();
export type MobileActionRequest = z.infer<typeof MobileActionRequestSchema>;

export const MobileActionResultSchema = z.discriminatedUnion("result", [
  z.object({ result: z.literal("applied") }).strict(),
  /** `decision` is what won, when the gateway knows it (it is never guessed). */
  z.object({ result: z.literal("already_decided"), decision: MobileActionDecisionSchema.optional() }).strict(),
  z.object({ result: z.literal("expired") }).strict(),
]);
export type MobileActionResult = z.infer<typeof MobileActionResultSchema>;

/** Generic error codes the mobile routes return; the app maps them through an allowlist. */
export const MobileErrorCodeSchema = z.enum([
  "action_expired", "already_decided", "feature_disabled", "rate_limited", "invalid_request", "unavailable", "unauthorized",
]);
export type MobileErrorCode = z.infer<typeof MobileErrorCodeSchema>;

/** The `mobileAction` block a push carries for a device with `actions_v1` (category `matrix.approval`). */
export const PushApprovalPayloadSchema = z.object({
  v: z.literal(1),
  approvalId: z.string().min(1).max(128),
  revision: z.number().int().min(0),
  actionToken: z.string().regex(BASE64URL_32_BYTES),
  diffLines: z.number().int().min(0).max(1_000_000),
}).strict();
export type PushApprovalPayload = z.infer<typeof PushApprovalPayloadSchema>;

export const MOBILE_APPROVAL_CATEGORY = "matrix.approval";
/** An approval whose diff is longer than this offers only Open in Matrix. */
export const MOBILE_ACTION_MAX_DIFF_LINES = 200;
/** Action token lifetime cap; the approval's own expiry and hold end can shorten it. */
export const MOBILE_ACTION_TOKEN_TTL_MS = 30 * 60 * 1000;
/** `issuedAt` must be within this window of the gateway clock. */
export const MOBILE_ACTION_CLOCK_SKEW_MS = 5 * 60 * 1000;

/** The message the device proof signs. */
export function mobileActionProofMessage(tokenHash: string, decision: MobileActionDecision, clientRequestId: string, issuedAt: number): string {
  return `${tokenHash}‖${decision}‖${clientRequestId}‖${issuedAt}`;
}
