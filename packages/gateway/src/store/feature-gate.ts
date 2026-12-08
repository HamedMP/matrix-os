/**
 * swarm-stub: featureGate from WS-2 (2773 F1). Order: host kill switch, then the dev
 * `MATRIX_FLAGS` list. The real gate adds the owner's platform flag snapshot between the two.
 * A disabled gate answers 503 `unavailable`, never 404.
 */
export const STORE_FLAGS = ["studio_v2", "studio_v2_store"] as const;

export function parseMatrixFlags(value: string | undefined): Set<string> {
  return new Set((value ?? "").split(/[\s,]+/).map(flag => flag.trim()).filter(flag => /^[a-z0-9_-]{1,64}$/.test(flag)).slice(0, 128));
}

export function isStoreEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.MATRIX_STUDIO_V2_STORE === "off") return false;
  const flags = parseMatrixFlags(env.MATRIX_FLAGS);
  return STORE_FLAGS.every(flag => flags.has(flag));
}
