import { z } from "zod/v4";

/**
 * The Store's two mutation switches for one computer's owner, resolved by the platform from
 * PostHog (`matrix-store-install`, `matrix-store-publish`) and read by that computer's gateway.
 * Booleans only: a flag never carries a secret, a limit or personal data.
 */
export const StoreSwitchesSchema = z.strictObject({ install: z.boolean(), publish: z.boolean() });
export type StoreSwitchesAnswer = z.infer<typeof StoreSwitchesSchema>;
