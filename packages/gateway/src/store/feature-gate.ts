/**
 * swarm-stub: featureGate from WS-2 (2773 F1, `packages/gateway/src/public-api/feature-gate.ts`).
 * Mirrors the real contract so the swap is mechanical: `MATRIX_FLAGS` is comma-separated with
 * `all` and `-name` for off, a flag is on only when its whole parent chain is on, and the platform
 * snapshot (absent here) would sit after the dev override. Off answers 503 `unavailable`, never 404.
 *
 * That stub is the Store umbrella only (`isStoreEnabled`, issue #4193). The install and publish
 * mutations are real runtime switches: see `createStoreSwitches` below, where `MATRIX_FLAGS` is
 * only the installed capability and PostHog (through the platform) is the switch.
 */
import { StoreError } from "@matrix-os/contracts/store";

const STORE_FLAG_PARENTS = {
  studio_v2: null,
  studio_v2_store: "studio_v2",
  matrix_store: "studio_v2_store",
  matrix_store_install: "studio_v2_store",
  matrix_store_publish: "studio_v2_store",
} as const;

export type StoreFlag = keyof typeof STORE_FLAG_PARENTS;
const STORE_FLAG_NAMES = Object.keys(STORE_FLAG_PARENTS) as StoreFlag[];
const MAX_MATRIX_FLAGS_ENV_CHARS = 4096;

export function parseMatrixFlags(value: string | undefined): Partial<Record<StoreFlag, boolean>> {
  const values: Partial<Record<StoreFlag, boolean>> = {};
  if (!value) return values;
  for (const raw of value.slice(0, MAX_MATRIX_FLAGS_ENV_CHARS).split(",")) {
    const item = raw.trim();
    if (!item) continue;
    const off = item.startsWith("-");
    const name = off ? item.slice(1) : item;
    // D19: "all" never turns on a kill switch; those need their explicit name.
    if (name === "all") { for (const flag of STORE_FLAG_NAMES) if (!flag.endsWith("_kill")) values[flag] = !off; }
    else if (Object.hasOwn(STORE_FLAG_PARENTS, name)) values[name as StoreFlag] = !off;
  }
  return values;
}

export function isStoreFlagEnabled(flag: StoreFlag, env: NodeJS.ProcessEnv = process.env): boolean {
  const values = parseMatrixFlags(env.MATRIX_FLAGS);
  for (let current: StoreFlag | null = flag; current; current = STORE_FLAG_PARENTS[current]) {
    if (values[current] !== true) return false;
  }
  return true;
}

/** The Store umbrella: `studio_v2 && studio_v2_store`. */
export function isStoreEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return isStoreFlagEnabled("studio_v2_store", env);
}

export type StoreSwitchName = "install" | "publish";
/**
 * "unknown": a platform is configured and has not answered since this gateway started. A mutation
 * reads that as off (fail closed); work that is already saved waits for an answer instead.
 */
export type StoreSwitchState = "on" | "off" | "unknown";
export interface StoreSwitches {
  enabled(name: StoreSwitchName): Promise<boolean>;
  state(name: StoreSwitchName): Promise<StoreSwitchState>;
  /**
   * The switch as the platform says it now, for a step that must not act on an answer that can be
   * a minute old (a publication that waited in a queue or for a lock). The platform is asked for
   * this question; "unknown" when it does not answer, whatever it said before. Its answer also
   * replaces the remembered one.
   */
  current(name: StoreSwitchName): Promise<StoreSwitchState>;
  /**
   * The platform itself refused a call as `paused` while this computer still held an allow for
   * `name`: that allow is out of date. The switch is off, and the platform is asked again at the
   * next question instead of after the rest of the cache lifetime.
   */
  refused(name: StoreSwitchName): void;
}

/** How long an answer from the platform is used before it is asked again (2773 F1: 60 s). */
export const STORE_SWITCH_TTL_MS = 60_000;

/**
 * The Store's install and publish runtime switches on a computer. Effective state is
 * **env capability AND PostHog flag** (docs/dev/feature-flags.md):
 *
 * - Capability: `matrix_store_install` / `matrix_store_publish` in `MATRIX_FLAGS` say the feature
 *   is installed on this computer. Off there is off, and the platform is not asked.
 * - Switch: the platform resolves `matrix-store-install` / `matrix-store-publish` for this
 *   computer's owner with `resolveRuntimeSwitch` and answers `GET .../store/switches`. A computer
 *   holds no PostHog key, so it reads the platform's answer (the same order as 2773 F1).
 *
 * | Platform | Result |
 * | --- | --- |
 * | answered within the last 60 s | that answer |
 * | not answering now, answered before | the last answer (an outage changes nothing) |
 * | never answered since this gateway started, or it has no switches call | off (fail closed) |
 * | none configured (local development, self-hosting without a platform) | the capability alone |
 *
 * One request is in flight at a time and nothing is polled: the answer is refreshed by the next
 * mutation after it is due, bounded by the platform client's timeout.
 */
export function createStoreSwitches(options: {
  env: NodeJS.ProcessEnv;
  /** null: no platform is configured. */
  platform: { storeSwitches?(): Promise<Record<StoreSwitchName, boolean>> } | null | undefined;
  now?: () => number;
  ttlMs?: number;
}): StoreSwitches {
  const now = options.now ?? Date.now;
  const ttlMs = options.ttlMs ?? STORE_SWITCH_TTL_MS;
  const platform = options.platform;
  let known: { at: number; value: Record<StoreSwitchName, boolean> } | null = null;
  let refreshing: Promise<boolean> | null = null;

  /** Whether the platform answered. */
  async function refresh(read: () => Promise<Record<StoreSwitchName, boolean>>): Promise<boolean> {
    try {
      const value = await read();
      known = { at: now(), value: { install: value.install === true, publish: value.publish === true } };
      return true;
    } catch (error) {
      // Only a Store answer (unreachable, refused, malformed) is an outage; anything else is a bug.
      if (!(error instanceof StoreError)) throw error;
      console.warn("[store] runtime switches unavailable", known ? "keeping the last answer" : "off until the platform answers");
      return false;
    }
  }

  async function state(name: StoreSwitchName): Promise<StoreSwitchState> {
    if (!isStoreFlagEnabled(`matrix_store_${name}`, options.env)) return "off";
    if (!platform) return "on";
    if (!platform.storeSwitches) return "off";
    if (!known || now() - known.at >= ttlMs) {
      refreshing ??= refresh(() => platform.storeSwitches!()).finally(() => { refreshing = null; });
      await refreshing;
    }
    if (!known) return "unknown";
    return known.value[name] ? "on" : "off";
  }

  return {
    // "unknown" is off for a mutation (fail closed).
    async enabled(name) { return await state(name) === "on"; },
    state,
    async current(name) {
      if (!isStoreFlagEnabled(`matrix_store_${name}`, options.env)) return "off";
      if (!platform) return "on";
      if (!platform.storeSwitches) return "off";
      refreshing ??= refresh(() => platform.storeSwitches!()).finally(() => { refreshing = null; });
      // An earlier answer is not this question's: without one now, nobody knows.
      if (!await refreshing || !known) return "unknown";
      return known.value[name] ? "on" : "off";
    },
    refused(name) {
      // Off from now on, and due: the next question asks the platform, whose answer replaces this.
      known = { at: Number.NEGATIVE_INFINITY, value: { install: known?.value.install === true, publish: known?.value.publish === true, [name]: false } };
    },
  };
}

/**
 * Runs a call to the platform that `name` gates there too. The platform refusing it as `paused`
 * means the switch went off after this computer's last read: the cached allow is dropped.
 */
export async function notingPause<T>(switches: StoreSwitches, name: StoreSwitchName, call: () => Promise<T>): Promise<T> {
  try { return await call(); }
  catch (error) {
    if (error instanceof StoreError && error.code === "paused") switches.refused(name);
    throw error;
  }
}
