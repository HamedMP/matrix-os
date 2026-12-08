import { z } from "zod/v4";
import { StoreListingIdSchema } from "./listing.js";

/** Most listings one kill list names; more is refused rather than truncated. */
export const STORE_KILL_LIST_MAX = 1000;

/**
 * The platform's signed list of quarantined listings (spec 2786: kill-list trust). Signed with the
 * artifact keyring; `sequence` only grows, so a replayed older list is ignored.
 */
export const StoreKillListSchema = z.strictObject({
  format: z.literal("matrix-store-kill/1"),
  sequence: z.number().int().min(0),
  issuedAt: z.iso.datetime(),
  listingIds: z.array(StoreListingIdSchema).max(STORE_KILL_LIST_MAX),
  keyId: z.string().regex(/^[a-z0-9-]{1,40}$/),
  signature: z.string().min(1).max(200),
});
export type StoreKillList = z.infer<typeof StoreKillListSchema>;

/** The exact bytes that are signed: ids sorted, so equal lists sign the same. */
export function storeKillListPayload(input: Pick<StoreKillList, "sequence" | "issuedAt" | "listingIds">): string {
  return ["matrix-store-kill/1", String(input.sequence), input.issuedAt, ...[...input.listingIds].sort()].join("\n");
}

export const StoreKillActionSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("quarantine"), listingId: StoreListingIdSchema, reason: z.string().trim().min(1).max(300) }),
  z.strictObject({ type: z.literal("release"), listingId: StoreListingIdSchema }),
]);
export type StoreKillAction = z.infer<typeof StoreKillActionSchema>;
