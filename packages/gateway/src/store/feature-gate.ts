import { isKilledByEnv, parseMatrixFlagsEnv, resolveStudioV2Flags } from "@matrix-os/contracts/public-api";
import { StoreError } from "@matrix-os/contracts/store";
import type { FeatureGate } from "../public-api/feature-gate.js";

export type StoreSwitchName = "install" | "publish";
/**
 * "unknown": a platform is configured and has not answered since this gateway started. A mutation
 * reads that as off (fail closed); work that is already saved waits for an answer instead.
 */
export type StoreSwitchState = "on" | "off" | "unknown";
export function createStoreGateState(env: NodeJS.ProcessEnv, featureGate: Pick<FeatureGate, "snapshot">): () => Promise<StoreSwitchState> {
  const override = parseMatrixFlagsEnv(env.MATRIX_FLAGS);
  const explicitlyOff = (["studio_v2", "studio_v2_store"] as const)
    .some(flag => override[flag] === false || isKilledByEnv(flag, env));

  return async () => {
    const snapshot = await featureGate.snapshot();
    if (snapshot.flags.studio_v2_store) return "on";
    // Catalog reads and new mutations still fail closed. Only saved work waits for a first answer.
    if (env.PLATFORM_INTERNAL_URL && snapshot.source === "none" && !explicitlyOff) return "unknown";
    return "off";
  };
}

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
 * **Store umbrella AND env capability AND PostHog flag** (docs/dev/feature-flags.md):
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
  storeState?: () => StoreSwitchState | Promise<StoreSwitchState>;
  now?: () => number;
  ttlMs?: number;
}): StoreSwitches {
  const now = options.now ?? Date.now;
  const ttlMs = options.ttlMs ?? STORE_SWITCH_TTL_MS;
  const platform = options.platform;
  const capabilities = parseMatrixFlagsEnv(options.env.MATRIX_FLAGS);
  const storeState = options.storeState ?? (() => resolveStudioV2Flags({
    env: options.env, platform: null, devOverride: capabilities,
  }).studio_v2_store ? "on" : "off");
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

  function admissionState(name: StoreSwitchName): StoreSwitchState | Promise<StoreSwitchState> {
    const flag = `matrix_store_${name}` as const;
    if (capabilities[flag] !== true || isKilledByEnv(flag, options.env)) return "off";
    return storeState();
  }

  async function state(name: StoreSwitchName): Promise<StoreSwitchState> {
    const admission = await admissionState(name);
    if (admission !== "on") return admission;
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
      const admission = await admissionState(name);
      if (admission !== "on") return admission;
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
