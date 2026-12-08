import { z } from "zod/v4";
import { canonicalSafeLabel } from "#canonical-chat-primitives";
import { RabbitComputerIdSchema, RabbitHandleSchema, RabbitIdSchema } from "#rabbits/ids";
import { RabbitLookSchema } from "#rabbits/look";
import { RabbitStatusSchema } from "#rabbits/status";
import { RabbitNeedsSchema } from "#rabbits/needs";

export const RABBIT_LIST_MAX = 100;
export const RABBIT_LIST_DEFAULT = 50;

export const RabbitScopeSchema = z.enum(["personal", "org"]);

/** Where runs execute (FR-18): "Runs on your Matrix computer · 24/7" or "Local · sleeps at night". */
export const RabbitHomeComputerSchema = z.object({
  computerId: RabbitComputerIdSchema.nullable(),
  label: canonicalSafeLabel(80, 320),
  kind: z.enum(["matrix", "local", "ssh"]),
}).strict();

/**
 * FR-2 "Today": Matrix-funded spend for the owner's local day; never "$0.00" for unknown.
 * `unknown` until spend attribution records a priced usage chunk (A3).
 */
export const RabbitTodayCostSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("usd"), microUsd: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER), day: z.iso.date() }).strict(),
  z.object({ kind: z.literal("paid_through"), account: canonicalSafeLabel(80, 320) }).strict(),
  z.object({ kind: z.literal("unknown") }).strict(),
]);

export const RabbitSummarySchema = z.object({
  rabbitId: RabbitIdSchema,
  handle: RabbitHandleSchema,
  name: canonicalSafeLabel(80, 320),
  career: canonicalSafeLabel(40, 160),
  isMatrixRabbit: z.boolean(),
  scope: RabbitScopeSchema,
  look: RabbitLookSchema,
  status: RabbitStatusSchema,
  home: RabbitHomeComputerSchema,
  today: RabbitTodayCostSchema,
  /** FR-14 meters, computed on the server (the gateway always sends them). */
  needs: RabbitNeedsSchema.optional(),
  revision: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
  createdAt: z.iso.datetime({ offset: true }),
  updatedAt: z.iso.datetime({ offset: true }),
}).strict();
export type RabbitSummary = z.infer<typeof RabbitSummarySchema>;

/** Opaque, bounded pagination cursor (base64url). */
export const RabbitCursorSchema = z.string().min(1).max(512).regex(/^[A-Za-z0-9_-]+$/);

export const RabbitListQuerySchema = z.object({
  cursor: RabbitCursorSchema.optional(),
  limit: z.coerce.number().int().min(1).max(RABBIT_LIST_MAX).default(RABBIT_LIST_DEFAULT),
  /** `rabbits.list({ default: true })` returns only "The rabbit" (FR-40). */
  default: z.enum(["true", "false"]).optional().transform((value) => value === "true"),
}).strict();
export type RabbitListQuery = z.infer<typeof RabbitListQuerySchema>;

export const RabbitListResponseSchema = z.object({
  rabbits: z.array(RabbitSummarySchema).max(RABBIT_LIST_MAX),
  nextCursor: RabbitCursorSchema.nullable(),
  asOf: z.iso.datetime({ offset: true }),
}).strict();
export type RabbitListResponse = z.infer<typeof RabbitListResponseSchema>;

export const RabbitGetResponseSchema = z.object({ rabbit: RabbitSummarySchema }).strict();
