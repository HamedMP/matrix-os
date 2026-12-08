import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { FEATURE_FLAG_TIMEOUT_MS, type FeatureFlagSource } from "../feature-flags.js";
import { settingsPages, type SettingsRegistry } from "./registry.js";

/**
 * The Settings hosts' flag reader (fail closed; request from WS-7). A page's
 * flag is on only when the installed capability lists it AND its PostHog
 * rollout is on (`studio_v2_brain` → `studio-v2-brain`). Unknown, still
 * loading after 4 s, or erroring reads as off. With no PostHog source (local
 * dev) the capability alone decides.
 *
 * swarm-stub: client.flags.get from WS-2 (follow-up #4193) replaces the
 * capability parse and the PostHog source.
 */
const FLAG_TOKEN = /^[a-z0-9_]{1,64}$/;
const MAX_FLAGS = 64;

/** MATRIX_FLAGS rules: `name` on, `-name` off, `all` turns on Studio v2 flags (never `*_kill`), and `studio_v2_*` needs `studio_v2`. */
export function settingsFlagCapability(flag: string, raw: string | undefined | null): boolean {
  if (!FLAG_TOKEN.test(flag) || !raw) return false;
  const items = new Set(raw.slice(0, 4096).split(",").map((item) => item.trim()).filter(Boolean));
  const listed = (name: string) => {
    if (items.has(`-${name}`)) return false;
    if (items.has(name)) return true;
    return items.has("all") && (name === "studio_v2" || name.startsWith("studio_v2_")) && !name.endsWith("_kill");
  };
  if (!listed(flag)) return false;
  return flag === "studio_v2" || !flag.startsWith("studio_v2_") || listed("studio_v2");
}

export const settingsFlagPostHogKey = (flag: string) => flag.replaceAll("_", "-");

const NO_PAGES = (): never[] => [];

/**
 * A `flagOn` for SettingsFrame / SettingsRegistryNav. `local` answers flags
 * the host owns (hosted-only pages, installs available); every other page
 * flag goes through capability AND PostHog. Re-renders when a rollout changes.
 */
export function useSettingsFlagReader({ source, raw, local, registry = settingsPages, timeoutMs = FEATURE_FLAG_TIMEOUT_MS }: {
  source: FeatureFlagSource | undefined;
  raw: string | undefined | null;
  local: Readonly<Record<string, boolean>>;
  registry?: SettingsRegistry;
  timeoutMs?: number;
}): (flag: string) => boolean {
  const pages = useSyncExternalStore(registry.subscribe, registry.list, NO_PAGES);
  const remote = useMemo(() => {
    const flags = new Set<string>();
    for (const page of pages) {
      if (page.flag && !Object.hasOwn(local, page.flag) && settingsFlagCapability(page.flag, raw)) flags.add(page.flag);
    }
    return [...flags].sort().slice(0, MAX_FLAGS);
  }, [pages, local, raw]);
  const remoteKey = remote.join(",");
  const [rollout, setRollout] = useState<Readonly<Record<string, boolean>>>({});

  useEffect(() => {
    if (!source || !remoteKey) return;
    const flags = remoteKey.split(",");
    const unsubscribes = flags.map((flag) => {
      try {
        return source.subscribe(settingsFlagPostHogKey(flag), (enabled) => {
          setRollout((current) => (current[flag] === (enabled === true) ? current : { ...current, [flag]: enabled === true }));
        });
      } catch (error: unknown) {
        console.warn("[settings] flag subscription failed", error instanceof Error ? error.name : typeof error);
        return () => undefined;
      }
    });
    // Unanswered after the timeout stays off; rollout entries are never set to true by the timer.
    const timer = setTimeout(() => setRollout((current) => {
      const next = { ...current };
      for (const flag of flags) next[flag] ??= false;
      return next;
    }), timeoutMs);
    return () => {
      clearTimeout(timer);
      for (const unsubscribe of unsubscribes) unsubscribe();
    };
  }, [source, remoteKey, timeoutMs]);

  return (flag: string) => {
    if (Object.hasOwn(local, flag)) return local[flag] === true;
    if (!settingsFlagCapability(flag, raw)) return false;
    return source ? rollout[flag] === true : true;
  };
}
