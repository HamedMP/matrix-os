/** Bump generation and refresh the source fingerprint whenever a core schema
 * step changes. The test covers migrate.ts, core migrations, and their DDL
 * helper. WhatsApp owns an independent revision. Older Cloud Run instances
 * skip newer generations during rollouts.
 * An integration merge needs a generation above both deployed predecessors;
 * refreshing the fingerprint at their generation would fail closed on startup.
 * Dependent branches must rebase and allocate a new generation after landing. */
export const PLATFORM_SCHEMA_REVISION = {
  generation: 49,
  fingerprint: "ac6519b0f588c187f8f219656999607c4910704962d4bca705ed2dbab3cf9ca7",
  generation: 42,
  fingerprint: "a6c27c95380bf6db0964c10c0d1d084bc879d251b66d4169cfca6f16224224e9",
} as const;
