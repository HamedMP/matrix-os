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
/**
 * Folder page Share… (ENG-767). Off until WS-11's common picker and an exact-root grant-confirm authority replace the
 * legacy organization-wide project confirmation. Explicit-only: MATRIX_FLAGS `all` never turns it on.
 */
export const STUDIO_V2_FOLDER_SHARE_FLAG = "studio_v2_folder_share" as const;
/** Flags that `all` never turns on: they turn on only by explicit name (like `*_kill`). */
const EXPLICIT_ONLY_FLAGS: ReadonlySet<string> = new Set([STUDIO_V2_FOLDER_SHARE_FLAG]);

export const STUDIO_SHELL_FLAGS = [STUDIO_V2_FLAG, STUDIO_V2_SHELL_FLAG] as const;
export const STUDIO_FIRST_RUN_FLAGS = [STUDIO_V2_FLAG, STUDIO_V2_SHELL_FLAG, STUDIO_V2_FIRST_RUN_FLAG] as const;
export type StudioFlag = (typeof STUDIO_FIRST_RUN_FLAGS)[number];

/** null while any flag is still resolving; false as soon as one is off. */
export function combineStudioFlags(values: ReadonlyArray<boolean | null>): boolean | null {
  if (values.some((value) => value === false)) return false;
  if (values.some((value) => value === null)) return null;
  return values.length > 0;
}

const MAX_MATRIX_FLAGS_ENV_CHARS = 4096;
const FLAG_NAME = /^[a-z0-9_]{1,64}$/;
/** Key that records `all` so flags owned by other workstreams resolve too. */
export const MATRIX_FLAGS_ALL = "*";

/**
 * Reads one flag from a parsed MATRIX_FLAGS list: an explicit entry wins, then `all`, then
 * `fallback` (on only when the host has no PostHog source; fail closed otherwise).
 */
export function lookupMatrixFlag(flags: ReadonlyMap<string, boolean>, name: string, fallback: boolean): boolean {
  const explicit = flags.get(name);
  if (explicit !== undefined) return explicit && (name === "studio_v2" || flags.get("studio_v2") !== false);
  if (flags.get("studio_v2") === false) return false;
  // D19: `all` never turns on a kill switch; those turn on only by explicit name.
  if (name.endsWith("_kill") || EXPLICIT_ONLY_FLAGS.has(name)) return fallback;
  return flags.get(MATRIX_FLAGS_ALL) ?? fallback;
}

/**
 * `MATRIX_FLAGS` for local dev, same grammar as WS-2 `parseMatrixFlagsEnv`: a comma list of flag
 * names, `all` for every flag, and `-name` to force one off. Unknown names are ignored. A flag is on
 * only when its parent (`studio_v2`) is on too, which `useStudioFlags` applies by ANDing.
 */
// swarm-stub: parseMatrixFlagsEnv from WS-2 (@matrix-os/contracts/public-api) replaces this.
export function parseMatrixFlagsList(raw: string | undefined | null): Map<string, boolean> {
  const out = new Map<string, boolean>();
  if (!raw) return out;
  for (const part of raw.slice(0, MAX_MATRIX_FLAGS_ENV_CHARS).split(",")) {
    const item = part.trim();
    if (!item) continue;
    const off = item.startsWith("-");
    const name = off ? item.slice(1) : item;
    if (name === "all") {
      out.set(MATRIX_FLAGS_ALL, !off);
      for (const flag of STUDIO_FIRST_RUN_FLAGS) out.set(flag, !off);
    } else if (FLAG_NAME.test(name)) {
      out.set(name, !off);
    }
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
