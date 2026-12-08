/** Bump generation and refresh the source fingerprint whenever a core schema
 * step changes. The test covers migrate.ts, core migrations, and their DDL
 * helper. WhatsApp owns an independent revision. Older Cloud Run instances
 * skip newer generations during rollouts.
 * An integration merge needs a generation above both deployed predecessors;
 * refreshing the fingerprint at their generation would fail closed on startup.
 * Dependent branches must rebase and allocate a new generation after landing. */
export const PLATFORM_SCHEMA_REVISION = {
  generation: 55,
  fingerprint: "334de66210399193f01c749ef2f6164b4586bec0524807ec508bc8f43149a055",
  generation: 42,
  fingerprint: "b1add54ae883f8c14d21ccda9088368fb55eeafb4a6d01c1eeb1626324c3bc23",
} as const;
