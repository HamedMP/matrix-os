import { z } from "zod";
import { Model } from "../chat.ts";

// Only the host operator can pin a locally tested CLI and supply its passive login check.
const profile = z.strictObject({
  version: z.string().max(120),
  statusArgs: z.array(z.string().max(256)).min(1).max(16),
  models: Model.omit({ efforts: true }).array().min(1).max(24),
});
const registry = profile.extend({
  binary: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,80}$/),
  args: z.array(z.string().max(4096)).max(64),
});
const profiles = z.strictObject({
  cursor: profile.optional(),
  kiro: profile.optional(),
  muse: profile.optional(),
  fx: profile.optional(),
  opencode: profile.optional(),
  pi: profile.optional(),
  acp: registry.optional(),
});

export function localProfiles(env = process.env): z.infer<typeof profiles> {
  const value = env.MATRIX_CHAT_PROFILES;
  if (!value || value.length > 65536) return {};
  try {
    return profiles.safeParse(JSON.parse(value)).data ?? {};
  } catch (error) {
    if (error instanceof SyntaxError) return {};
    throw error;
  }
}
