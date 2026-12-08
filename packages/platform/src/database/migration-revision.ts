/** Bump generation and refresh the source fingerprint whenever a core schema
 * step changes. The test covers migrate.ts, core migrations, and their DDL
 * helper. WhatsApp owns an independent revision. Older Cloud Run instances
 * skip newer generations during rollouts.
 * An integration merge needs a generation above both deployed predecessors;
 * refreshing the fingerprint at their generation would fail closed on startup.
 * Dependent branches must rebase and allocate a new generation after landing. */
export const PLATFORM_SCHEMA_REVISION = {
  generation: 73,
  fingerprint: "fc3d944b4b0d5eb4ddda858ed0a359a24496fa89cacd6713150107c36b544db1",
  generation: 42,
  fingerprint: "626898a89bf31aa7efe450d3248301d090b36fd764d2faba55b7b2e2281e066b",
} as const;
