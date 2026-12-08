/** Bump generation and refresh the source fingerprint whenever a core schema
 * step changes. The test covers migrate.ts, core migrations, and their DDL
 * helper. WhatsApp owns an independent revision. Older Cloud Run instances
 * skip newer generations during rollouts.
 * An integration merge needs a generation above both deployed predecessors;
 * refreshing the fingerprint at their generation would fail closed on startup.
 * Dependent branches must rebase and allocate a new generation after landing. */
export const PLATFORM_SCHEMA_REVISION = {
  generation: 45,
  fingerprint: "017c79f1d6f714db6c5dacedbaec71bfafbd5c8754aa93ed402feaba28af8ed8",
  generation: 42,
  fingerprint: "a594126084f39341f420ffb8ba6fc33463b2cc594631937c752aea23be2b8cdc",
} as const;
