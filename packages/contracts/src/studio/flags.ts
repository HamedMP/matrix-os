/**
 * Studio shell flags (spec 2781). Studio renders only when the program flag
 * AND the workstream flag are on; the first-run path also needs its own kill
 * switch because it changes the Electron sign-in gate.
 */
// swarm-stub: STUDIO_V2_FLAGS from WS-2 (packages/contracts/src/public-api/flags.ts). The integrator
// re-points these names at WS-2's registry when it lands; the string values are the canonical ids.
export const STUDIO_V2_FLAG = "studio_v2" as const;
export const STUDIO_V2_SHELL_FLAG = "studio_v2_shell" as const;
export const STUDIO_V2_FIRST_RUN_FLAG = "studio_v2_first_run" as const;

export const STUDIO_SHELL_FLAGS = [STUDIO_V2_FLAG, STUDIO_V2_SHELL_FLAG] as const;
export const STUDIO_FIRST_RUN_FLAGS = [STUDIO_V2_FLAG, STUDIO_V2_SHELL_FLAG, STUDIO_V2_FIRST_RUN_FLAG] as const;
export type StudioFlag = (typeof STUDIO_FIRST_RUN_FLAGS)[number];

/** null while any flag is still resolving; false as soon as one is off. */
export function combineStudioFlags(values: ReadonlyArray<boolean | null>): boolean | null {
  if (values.some((value) => value === false)) return false;
  if (values.some((value) => value === null)) return null;
  return values.length > 0;
}

const FLAG_TOKEN = /^[a-z0-9_]{1,64}$/;

/**
 * Parses a local-dev `MATRIX_FLAGS` list ("studio_v2,studio_v2_shell" or
 * "studio_v2=1,studio_v2_shell=0"). Unknown or malformed tokens are ignored;
 * the list is capped so a bad env value cannot grow without bound.
 */
export function parseMatrixFlagsList(raw: string | undefined | null): Map<string, boolean> {
  const out = new Map<string, boolean>();
  if (!raw) return out;
  for (const part of raw.slice(0, 2048).split(",").slice(0, 64)) {
    const [name, value] = part.trim().split("=", 2);
    if (!name || !FLAG_TOKEN.test(name)) continue;
    out.set(name, value === undefined || value === "1" || value === "true" || value === "on");
  }
  return out;
}

/**
 * Production builds keep only the forced-off entries of a `MATRIX_FLAGS` list: PostHog stays the
 * authority (effective state = capability AND flag), while a listed `-name` still switches a flag off.
 * Dev builds pass the list through unchanged.
 */
export function productionSafeFlagOverrides(overrides: ReadonlyMap<string, boolean>, allowForcedOn: boolean): ReadonlyMap<string, boolean> {
  if (allowForcedOn) return overrides;
  return new Map([...overrides].filter(([, value]) => value === false));
}
