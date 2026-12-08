/** Bump generation and refresh the source fingerprint whenever a core schema
 * step changes. The test covers migrate.ts, core migrations, and their DDL
 * helper. WhatsApp owns an independent revision. Older Cloud Run instances
 * skip newer generations during rollouts.
 * An integration merge needs a generation above both deployed predecessors;
 * refreshing the fingerprint at their generation would fail closed on startup.
 * Dependent branches must rebase and allocate a new generation after landing. */
export const PLATFORM_SCHEMA_REVISION = {
  generation: 42,
  fingerprint: "f19455c6f7382c6effde02d4110a02426fc78090aa488a5286c74023ff478bcb",
  fingerprint: "521f3604fd1d23e1946954d256a17ef1153753bbdec30925607fb83fe27a8894",
} as const;
