/** Bump generation and refresh the source fingerprint whenever a core schema
 * step changes. The test covers migrate.ts, core migrations, and their DDL
 * helper. WhatsApp owns an independent revision. Older Cloud Run instances
 * skip newer generations during rollouts.
 * An integration merge needs a generation above both deployed predecessors;
 * refreshing the fingerprint at their generation would fail closed on startup.
 * Dependent branches must rebase and allocate a new generation after landing. */
export const PLATFORM_SCHEMA_REVISION = {
  generation: 43,
  fingerprint: "ae063c7a9b9f557defd2b5b11391005c127aa658e11d4a2ed25f8ad581b00cd7",
  generation: 42,
  fingerprint: "4f22eaa12fba1cac83ec7c38b2e2925db9537b694e0c76224f6a8d2fb958baf0",
  fingerprint: "3320309d68b02f08612c5674a8bcdb05ef78b801c478dbe2b91b71a5697528e5",
} as const;
