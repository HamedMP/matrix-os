import { z } from "zod/v4";
import { canonicalReferenceId, canonicalSafeLabel } from "#canonical-chat-primitives";
import { IsoTimestampSchema } from "#contract-primitives";

export const NATIVE_LOGIN_ADOPTION_PATH = "/api/ai/provider-settings/native-login-adoption";
export const NativeLoginHarnessSchema = z.enum(["claude", "codex"]);
const OfferIdSchema = z.uuid();
const LoginIdSchema = z.uuid();
const RevisionSchema = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const LoginIdsSchema = z.array(LoginIdSchema).min(1).max(2).refine(ids => new Set(ids).size === ids.length);
export const NativeLoginAdoptionRequestSchema = z.object({
  offerId: OfferIdSchema,
  loginIds: LoginIdsSchema,
  idempotencyKey: canonicalReferenceId(128),
}).strict();
export const NativeLoginAdoptionRowSchema = z.object({
  harness: NativeLoginHarnessSchema,
  state: z.enum(["signed_in", "ready", "needs_sign_in", "not_installed", "checking", "unavailable"]),
  modelLabel: canonicalSafeLabel(120, 480).optional(),
}).strict();
export const FirstRunProviderChoicesSchema = z.object({
  matrixAi: z.enum(["ready", "credit_required", "unavailable"]),
  freeStarter: z.object({ modelId: canonicalReferenceId(160), modelLabel: canonicalSafeLabel(120, 480) }).strict().optional(),
}).strict();
export const NativeLoginAdoptionReviewSchema = z.object({
  choices: FirstRunProviderChoicesSchema.optional(),
  rows: z.array(NativeLoginAdoptionRowSchema).max(2),
  loginDiscovery: z.literal("none").optional(),
  offer: z.object({
    id: OfferIdSchema,
    expiresAt: IsoTimestampSchema,
    logins: z.array(z.object({ id: LoginIdSchema, harness: NativeLoginHarnessSchema, label: z.enum(["Claude", "Codex"]) }).strict()).min(1).max(2),
  }).strict().nullable(),
}).strict();
export const NativeLoginAdoptionResultSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("pending") }).strict(),
  z.object({ status: z.literal("review_required") }).strict(),
  z.object({ status: z.literal("settled"), revision: RevisionSchema,
    results: z.array(z.object({ loginId: LoginIdSchema, status: z.literal("adopted") }).strict()).min(1).max(2) }).strict(),
]);
export type NativeLoginHarness = z.infer<typeof NativeLoginHarnessSchema>;
export type NativeLoginAdoptionRow = z.infer<typeof NativeLoginAdoptionRowSchema>;
export type NativeLoginAdoptionRequest = z.infer<typeof NativeLoginAdoptionRequestSchema>;
export type NativeLoginAdoptionReview = z.infer<typeof NativeLoginAdoptionReviewSchema>;
export type NativeLoginAdoptionResult = z.infer<typeof NativeLoginAdoptionResultSchema>;
