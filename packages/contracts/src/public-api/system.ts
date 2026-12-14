import { z } from "zod/v4";
import { StudioV2FlagSchema } from "#public-api/flags";

export const PUBLIC_API_VERSION = 1;
export const MAX_DESCRIBED_OPERATIONS = 512;

// Older API v1 hosts predate Team Chat sharing. Normalize that omission only.
const descriptionFlags = z.preprocess(
  (flags) => typeof flags === "object" && flags !== null && !Array.isArray(flags) && !Object.hasOwn(flags, "team_chat_shares")
    ? { ...flags, team_chat_shares: false }
    : flags,
  z.record(StudioV2FlagSchema, z.boolean()),
);

/** What `system.describe` answers on a gateway or the platform (spec 2773 F2, S1). */
export const SystemDescriptionSchema = z.object({
  apiVersion: z.number().int().min(1),
  server: z.enum(["gateway", "platform"]),
  /** Host bundle or platform build version, or `dev`. */
  version: z.string().min(1).max(64),
  /** Effective Studio v2 flags for the caller's owner. */
  flags: descriptionFlags,
  /** `none` means the platform snapshot was never fetched, so platform flags read as off. */
  flagSource: z.enum(["platform", "last_known_good", "none"]),
  operations: z.array(z.object({
    name: z.string().min(1).max(128),
    kind: z.enum(["call", "subscribe"]),
  })).max(MAX_DESCRIBED_OPERATIONS),
});
export type SystemDescription = z.infer<typeof SystemDescriptionSchema>;
