import { useEffect } from "react";
import { combineStudioFlags, STUDIO_V2_FIRST_RUN_FLAG, STUDIO_V2_FLAG, STUDIO_V2_SHELL_FLAG } from "@matrix-os/contracts/studio";
import { FEATURE_FLAG_TIMEOUT_MS, useFeatureFlag, type FeatureFlagSource } from "../feature-flags.js";

export interface StudioFlagOptions {
  /**
   * Local-dev overrides parsed from `MATRIX_FLAGS` (see `parseMatrixFlagsList`). An override wins over
   * PostHog for that flag only.
   */
  // swarm-stub: client.flags.get from WS-2 replaces the PostHog source + overrides pair.
  overrides?: ReadonlyMap<string, boolean>;
  timeoutMs?: number;
}

function pick(overrides: ReadonlyMap<string, boolean> | undefined, key: string, value: boolean | null): boolean | null {
  const forced = overrides?.get(key);
  return forced === undefined ? value : forced;
}

export interface StudioFlags {
  /** `studio_v2` AND `studio_v2_shell`: null while resolving, false after the 4 s timeout. */
  shell: boolean | null;
  /** shell AND `studio_v2_first_run`. */
  firstRun: boolean | null;
}

/** The Studio gates (spec 2781 R2, R31). Off when either flag is off or PostHog times out at 4 s. */
export function useStudioFlags(source: FeatureFlagSource | undefined, options: StudioFlagOptions = {}): StudioFlags {
  const timeout = options.timeoutMs ?? FEATURE_FLAG_TIMEOUT_MS;
  // Fail closed: with no PostHog source a Studio flag is on only through the local MATRIX_FLAGS list.
  const remote = (value: boolean | null) => (source ? value : false);
  const program = pick(options.overrides, STUDIO_V2_FLAG, remote(useFeatureFlag(source, STUDIO_V2_FLAG, timeout)));
  const shell = pick(options.overrides, STUDIO_V2_SHELL_FLAG, remote(useFeatureFlag(source, STUDIO_V2_SHELL_FLAG, timeout)));
  const firstRun = pick(options.overrides, STUDIO_V2_FIRST_RUN_FLAG, remote(useFeatureFlag(source, STUDIO_V2_FIRST_RUN_FLAG, timeout)));
  const shellOn = combineStudioFlags([program, shell]);
  return { shell: shellOn, firstRun: combineStudioFlags([shellOn, firstRun]) };
}

export type StudioThemePreference = "system" | "light" | "dark";

/**
 * Sets `data-studio-v2` on the document root while both flags are on (R2). Removing it restores
 * today's look, so rollback is a flag flip. Dark follows the system appearance from the first frame
 * through the CSS media query; `theme` forces a mode.
 */
export function applyStudioRootAttributes(root: HTMLElement, enabled: boolean, theme: StudioThemePreference = "system", material: "vibrancy" | "flat" = "flat"): void {
  if (!enabled) {
    root.removeAttribute("data-studio-v2");
    root.removeAttribute("data-studio-theme");
    root.removeAttribute("data-studio-material");
    return;
  }
  root.setAttribute("data-studio-v2", "");
  if (theme === "system") root.removeAttribute("data-studio-theme");
  else root.setAttribute("data-studio-theme", theme);
  root.setAttribute("data-studio-material", material);
}

const holders: Array<{ theme: StudioThemePreference; material: "vibrancy" | "flat" }> = [];

/**
 * Reference-counted: the gallery and Studio can both hold the attributes; they come off only when the
 * last enabled holder unmounts (the most recent holder's theme and material apply).
 */
export function useStudioRootAttributes(enabled: boolean, theme: StudioThemePreference = "system", material: "vibrancy" | "flat" = "flat"): void {
  useEffect(() => {
    if (typeof document === "undefined" || !enabled) return;
    const root = document.documentElement;
    const holder = { theme, material };
    holders.push(holder);
    applyStudioRootAttributes(root, true, theme, material);
    return () => {
      const index = holders.indexOf(holder);
      if (index >= 0) holders.splice(index, 1);
      const top = holders.at(-1);
      if (top) applyStudioRootAttributes(root, true, top.theme, top.material);
      else applyStudioRootAttributes(root, false);
    };
  }, [enabled, theme, material]);
}
