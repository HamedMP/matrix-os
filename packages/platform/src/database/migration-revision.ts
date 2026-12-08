/** Bump generation and refresh the source fingerprint whenever a core schema
 * step changes. The test covers migrate.ts, core migrations, and their DDL
 * helper. WhatsApp owns an independent revision. Older Cloud Run instances
 * skip newer generations during rollouts.
 * An integration merge needs a generation above both deployed predecessors;
 * refreshing the fingerprint at their generation would fail closed on startup.
 * Dependent branches must rebase and allocate a new generation after landing. */
export const PLATFORM_SCHEMA_REVISION = {
  generation: 52,
  fingerprint: "14dffd77bfd53fe2c2da8eb915a93eec39d2e88925fbd15acf47d5b0416d171b",
  generation: 42,
  fingerprint: "7e1d20cadd7fed132ecc38db112e52c00eaf92b986f0ea6b97deaf94e16b60cc",
} as const;
