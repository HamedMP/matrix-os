/** Bump generation and refresh the source fingerprint whenever a core schema
 * step changes. The test covers migrate.ts, core migrations, and their DDL
 * helper. WhatsApp owns an independent revision. Older Cloud Run instances
 * skip newer generations during rollouts.
 * An integration merge needs a generation above both deployed predecessors;
 * refreshing the fingerprint at their generation would fail closed on startup.
 * Dependent branches must rebase and allocate a new generation after landing. */
export const PLATFORM_SCHEMA_REVISION = {
  generation: 53,
  fingerprint: "a3e0f98f115862594dbdda6140f1b17eee691e74aa5727aca5bd5299143b057c",
  generation: 42,
  fingerprint: "b58955d693769cc36ae5d81eb37e1df57a093a214c0f8087ecb966c5262b654e",
  fingerprint: "2a74e1eba434997689960b22051d1313f1fff32570e431a3fbcd3ee53acb71b5",
} as const;
