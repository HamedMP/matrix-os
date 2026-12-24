import { z } from "zod/v4";

export const RETENTION_BOUNDS = {
  audioDays: { min: 1, max: 90, default: 30 },
  screenshotDays: { min: 7, max: 365, default: 90 },
  neverRecordAppsMax: 100,
} as const;

/** R38/R39. Review-before-share and blur-typed-text are locked on, so they are literals. */
export const DiscoverySettingsSchema = z.strictObject({
  revision: z.number().int().positive(),
  reviewBeforeShare: z.literal(true),
  blurTypedText: z.literal(true),
  hideNamesByDefault: z.boolean(),
  emailCodesForOutsiders: z.boolean(),
  voicePersona: z.string().max(40).nullable(),
  retention: z.strictObject({
    audioDays: z.number().int().min(RETENTION_BOUNDS.audioDays.min).max(RETENTION_BOUNDS.audioDays.max),
    screenshotDays: z.number().int().min(RETENTION_BOUNDS.screenshotDays.min).max(RETENTION_BOUNDS.screenshotDays.max),
  }),
  neverRecordApps: z.array(z.string().trim().min(1).max(120)).max(RETENTION_BOUNDS.neverRecordAppsMax),
});
export type DiscoverySettings = z.infer<typeof DiscoverySettingsSchema>;

export const DEFAULT_DISCOVERY_SETTINGS: Omit<DiscoverySettings, "revision"> = {
  reviewBeforeShare: true,
  blurTypedText: true,
  hideNamesByDefault: true,
  emailCodesForOutsiders: true,
  voicePersona: null,
  retention: { audioDays: RETENTION_BOUNDS.audioDays.default, screenshotDays: RETENTION_BOUNDS.screenshotDays.default },
  neverRecordApps: ["1Password", "Keychain Access", "Bitwarden"],
};
