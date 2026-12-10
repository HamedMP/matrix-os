/**
 * Whether Web Studio's rail falls back to a session-only copy when there is no signed-in owner (section 91):
 * on development builds and on the local-auth-bypass doors (QA, stable evidence), which have no Clerk owner.
 * Production without the bypass keeps "no owner, no picker". Nothing on the session-only rail is saved.
 */
export function webRailSessionFallback(env: { NODE_ENV?: string; NEXT_PUBLIC_E2E_TEST_BYPASS?: string }): boolean {
  return env.NODE_ENV === "development" || env.NEXT_PUBLIC_E2E_TEST_BYPASS === "1";
}
