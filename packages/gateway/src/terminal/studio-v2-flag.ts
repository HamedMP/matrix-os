// swarm-stub: featureGate(flag) from WS-2 (2773 F1). Until WS-2's flag API
// lands, the dev build turns flags on through `MATRIX_FLAGS` (comma or space
// separated flag ids, or `all`). Both the umbrella flag and WS-1's flag must
// be on. The integrator replaces this module with WS-2's `featureGate`.
export const STUDIO_V2_TERMINALS_FLAGS = ["studio_v2", "studio_v2_terminals"] as const;

const MAX_FLAGS_LENGTH = 4_096;

export function studioV2TerminalsEnabled(env: Partial<Record<string, string | undefined>> = process.env): boolean {
  const raw = env.MATRIX_FLAGS?.slice(0, MAX_FLAGS_LENGTH) ?? "";
  const flags = new Set(raw.split(/[\s,]+/).map((flag) => flag.trim().toLowerCase()).filter(Boolean));
  if (flags.has("all")) return true;
  return STUDIO_V2_TERMINALS_FLAGS.every((flag) => flags.has(flag));
}
