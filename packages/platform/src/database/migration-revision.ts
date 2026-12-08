/** Bump generation and refresh the source fingerprint whenever a core schema
 * step changes. The test covers migrate.ts, core migrations, and their DDL
 * helper. WhatsApp owns an independent revision. Older Cloud Run instances
 * skip newer generations during rollouts.
 * An integration merge needs a generation above both deployed predecessors;
 * refreshing the fingerprint at their generation would fail closed on startup.
 * Dependent branches must rebase and allocate a new generation after landing. */
export const PLATFORM_SCHEMA_REVISION = {
  generation: 57,
  fingerprint: "775548d1e172e983308513c3a59fcd3303be413cda4c2abf136a60bfa9955f30",
  generation: 42,
  fingerprint: "ab39467c5efd98085804c2682fe36d5355c703854b7f98f445c7f13677b74b8c",
} as const;
