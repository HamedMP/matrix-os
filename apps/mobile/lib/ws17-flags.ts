import { useEffect, useState } from "react";

import { getAnalyticsClient } from "@/lib/analytics";

/**
 * Studio v2 mobile flags (spec 2794 §7), named as in WS-2's STUDIO_V2_FLAGS.
 * A flag is on only when it and its parents are on: the new IA needs
 * `studio_v2` and `studio_v2_mobile`; the sub-flags gate native
 * features under it. Flags come from PostHog; when PostHog is missing, slow
 * (4 s) or failing, the app keeps today's tabs (fail closed).
 */
export const STUDIO_V2_FLAG = "studio_v2";
export const STUDIO_V2_MOBILE_FLAG = "studio_v2_mobile";
export const WS17_SUB_FLAGS = ["ws17_push_actions", "ws17_live_activities", "ws17_widgets", "ws17_watch"] as const;
export type Ws17SubFlag = (typeof WS17_SUB_FLAGS)[number];

const KNOWN_FLAGS: ReadonlySet<string> = new Set([STUDIO_V2_FLAG, STUDIO_V2_MOBILE_FLAG, ...WS17_SUB_FLAGS]);
export const FLAG_RESOLVE_TIMEOUT_MS = 4_000;

export interface FeatureFlagSource {
  reloadFeatureFlagsAsync(): Promise<unknown>;
  isFeatureEnabled(key: string): boolean | undefined;
}

export type FlagValues = Partial<Record<string, boolean>>;
const MAX_FLAGS_ENV_CHARS = 4096;

/**
 * swarm-stub: parseMatrixFlagsEnv from WS-2 @matrix-os/contracts/public-api.
 * `EXPO_PUBLIC_MATRIX_FLAGS` in dev builds: a comma list of flag names, `all`
 * for every flag, and `-name` to force one off. Release builds ignore it, and
 * unknown names are dropped.
 */
export function parseMatrixFlags(raw: string | undefined, isDev: boolean): FlagValues {
  const values: FlagValues = {};
  if (!isDev || !raw) return values;
  for (const part of raw.slice(0, MAX_FLAGS_ENV_CHARS).split(",")) {
    const item = part.trim();
    if (!item) continue;
    const off = item.startsWith("-");
    const name = off ? item.slice(1) : item;
    if (name === "all") {
      // D19: `all` never turns on a kill switch (`*_kill`).
      for (const flag of KNOWN_FLAGS) if (!flag.endsWith("_kill")) values[flag] = !off;
    } else if (KNOWN_FLAGS.has(name)) {
      values[name] = !off;
    }
  }
  return values;
}

function defaultOverrides(): FlagValues {
  return parseMatrixFlags(process.env.EXPO_PUBLIC_MATRIX_FLAGS, typeof __DEV__ !== "undefined" && __DEV__);
}

let resolved: { identity: string; flags: Promise<Set<string>> } | null = null;

const PARENT: Record<string, string | null> = {
  [STUDIO_V2_FLAG]: null,
  [STUDIO_V2_MOBILE_FLAG]: STUDIO_V2_FLAG,
  ...Object.fromEntries(WS17_SUB_FLAGS.map((flag) => [flag, STUDIO_V2_MOBILE_FLAG])),
};

/** A flag is on only when it and every parent are on. */
function effective(raw: FlagValues): Set<string> {
  const on = new Set<string>();
  for (const flag of KNOWN_FLAGS) {
    let current: string | null = flag;
    let enabled = true;
    while (current !== null) {
      if (raw[current] !== true) {
        enabled = false;
        break;
      }
      current = PARENT[current] ?? null;
    }
    if (enabled) on.add(flag);
  }
  return on;
}

async function loadFlags(source: FeatureFlagSource | null, overrides: FlagValues): Promise<Set<string>> {
  const remote: FlagValues = {};
  const enabled = () => effective({ ...remote, ...overrides });
  if (!source) return enabled();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const loaded = await Promise.race([
      source.reloadFeatureFlagsAsync().then(() => true),
      new Promise<false>((resolve) => {
        timer = setTimeout(() => resolve(false), FLAG_RESOLVE_TIMEOUT_MS);
      }),
    ]);
    if (!loaded) return enabled();
    for (const name of KNOWN_FLAGS) {
      if (source.isFeatureEnabled(name) === true) remote[name] = true;
    }
  } catch (error: unknown) {
    console.warn("[ws17-flags] flag load failed; keeping the current tabs", error instanceof Error ? error.name : typeof error);
  } finally {
    if (timer) clearTimeout(timer);
  }
  return enabled();
}

interface ResolveOptions {
  source?: FeatureFlagSource | null;
  overrides?: FlagValues;
}

// Who the flags are for: PostHog assigns rollouts per person, so flags are read only once the
// app has said who is signed in ("anonymous" when nobody is), and never reused for another account.
let identity: string | null = null;
const identityWaiters = new Set<(value: string) => void>();
const identityListeners = new Set<() => void>();
const MAX_IDENTITY_LISTENERS = 64;

/** Called once Clerk has loaded, after analytics `identify`; a different value forgets the earlier flags. */
export function setWs17FlagIdentity(next: string): void {
  if (next === identity) return;
  identity = next;
  resolved = null;
  for (const wake of [...identityWaiters]) wake(next);
  identityWaiters.clear();
  for (const listener of [...identityListeners]) listener();
}

/** Screens that read flags read them again when the account changes. */
export function onWs17FlagIdentityChange(listener: () => void): () => void {
  if (identityListeners.size >= MAX_IDENTITY_LISTENERS) {
    const oldest = identityListeners.values().next().value;
    if (oldest) identityListeners.delete(oldest);
  }
  identityListeners.add(listener);
  return () => {
    identityListeners.delete(listener);
  };
}

/** The account, or null when the app has not said within the flag timeout (flags then fail closed). */
function currentIdentity(): Promise<string | null> {
  if (identity !== null) return Promise.resolve(identity);
  return new Promise((resolve) => {
    const wake = (value: string) => {
      clearTimeout(timer);
      resolve(value);
    };
    const timer = setTimeout(() => {
      identityWaiters.delete(wake);
      resolve(null);
    }, FLAG_RESOLVE_TIMEOUT_MS);
    identityWaiters.add(wake);
  });
}

/** The enabled Studio v2 flags for the signed-in account, resolved once per account. */
export async function resolveWs17Flags(options: ResolveOptions = {}): Promise<Set<string>> {
  const overrides = options.overrides ?? defaultOverrides();
  const who = await currentIdentity();
  if (who === null) return effective(overrides);
  if (!resolved || resolved.identity !== who) {
    const source = options.source === undefined ? (getAnalyticsClient() as FeatureFlagSource | null) : options.source;
    resolved = { identity: who, flags: loadFlags(source, overrides) };
  }
  return resolved.flags;
}

export async function resolveStudioV2Mobile(options: ResolveOptions = {}): Promise<boolean> {
  const flags = await resolveWs17Flags(options);
  return flags.has(STUDIO_V2_MOBILE_FLAG);
}

export async function resolveWs17SubFlag(flag: Ws17SubFlag, options: ResolveOptions = {}): Promise<boolean> {
  const flags = await resolveWs17Flags(options);
  return flags.has(flag);
}

/** `null` while flags resolve, then whether the Studio v2 IA is on. */
export function useStudioV2Mobile(): boolean | null {
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [account, setAccount] = useState(0);
  useEffect(() => onWs17FlagIdentityChange(() => setAccount((value) => value + 1)), []);
  useEffect(() => {
    let active = true;
    void resolveStudioV2Mobile().then((value) => {
      if (active) setEnabled(value);
    });
    return () => {
      active = false;
    };
  }, [account]);
  return enabled;
}

/** Tests start with a known account unless they pass `identity: null`. */
export function resetStudioV2MobileForTests(options: { identity?: string | null } = {}): void {
  resolved = null;
  identity = options.identity === undefined ? "test-user" : options.identity;
  identityWaiters.clear();
  identityListeners.clear();
}
