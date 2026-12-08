import { z } from "zod/v4";

/**
 * `GET /api/account/sign-out-readiness` (spec 2792 LC-21, Figma L13.1
 * 3187:145629): what would be lost or left behind by signing out now. At most
 * 50 items. `checked` names what was looked at, so an empty list is only ever
 * shown as "nothing waiting" for sources that actually answered.
 */
export const SIGN_OUT_ITEM_KINDS = ["files", "chat", "terminal", "upload"] as const;
export const MAX_SIGN_OUT_ITEMS = 50;

export const SignOutReadinessItemSchema = z.object({
  kind: z.enum(SIGN_OUT_ITEM_KINDS),
  label: z.string().min(1).max(64),
}).strict();

export const SignOutReadinessSchema = z.object({
  items: z.array(SignOutReadinessItemSchema).max(MAX_SIGN_OUT_ITEMS),
  /** Source ids that answered ("home_mirror", …); a source that failed is absent. */
  checked: z.array(z.string().regex(/^[a-z_]{1,32}$/)).max(16),
  observedAt: z.iso.datetime(),
}).strict();
export type SignOutReadiness = z.infer<typeof SignOutReadinessSchema>;
export type SignOutReadinessItem = z.infer<typeof SignOutReadinessItemSchema>;
