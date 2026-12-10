import { useEffect, useSyncExternalStore } from "react";
import { combineStudioFlags, STUDIO_V2_FIRST_RUN_FLAG, STUDIO_V2_FLAG, STUDIO_V2_SHELL_FLAG } from "@matrix-os/contracts/studio";
import { FEATURE_FLAG_TIMEOUT_MS, useFeatureFlag, type FeatureFlagSource } from "../feature-flags.js";
import { applyStudioDensity, useStudioDensity } from "./density.js";
import { applyStudioTextSize, useStudioTextSize } from "./text-size.js";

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
    root.removeAttribute("data-studio-density");
    root.removeAttribute("data-studio-text-size");
    return;
  }
  root.setAttribute("data-studio-v2", "");
  if (theme === "system") root.removeAttribute("data-studio-theme");
  else root.setAttribute("data-studio-theme", theme);
  root.setAttribute("data-studio-material", material);
}

type StudioMaterial = "vibrancy" | "flat";

/**
 * The light/dark mode Settings → Appearance painted on the document root as `data-theme` (Web
 * `useTheme`, Electron `applyUnifiedTheme`, single-variant themes included). Null until painted.
 */
export function readAppliedThemeMode(root: HTMLElement): "light" | "dark" | null {
  const mode = root.getAttribute("data-theme");
  return mode === "light" || mode === "dark" ? mode : null;
}

function subscribeAppliedThemeMode(onChange: () => void): () => void {
  if (typeof MutationObserver === "undefined" || typeof document === "undefined") return () => {};
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
  return () => observer.disconnect();
}

/** Live applied Appearance mode; re-renders when Settings → Appearance repaints the root. */
export function useAppliedThemeMode(): "light" | "dark" | null {
  return useSyncExternalStore(
    subscribeAppliedThemeMode,
    () => (typeof document === "undefined" ? null : readAppliedThemeMode(document.documentElement)),
    () => null,
  );
}

const holders: Array<{ theme: StudioThemePreference; material: StudioMaterial | undefined }> = [];

function applyHolders(root: HTMLElement): void {
  if (holders.length === 0) {
    applyStudioRootAttributes(root, false);
    return;
  }
  // The latest holder with an opinion wins, so an outer view host (whose effect runs after the inner
  // Studio root's) cannot reset the root's material or an explicit theme.
  const theme = holders.findLast((holder) => holder.theme !== "system")?.theme ?? "system";
  const material = holders.findLast((holder) => holder.material !== undefined)?.material ?? "flat";
  applyStudioRootAttributes(root, true, theme, material);
}

let activeViews = 0;
let pointerFocusHolders = 0;

const POINTER_FOCUS = "data-studio-pointer-focus";

function markPointerFocus(): void {
  document.documentElement.setAttribute(POINTER_FOCUS, "");
}

function markKeyboardNavigation(event: KeyboardEvent): void {
  if (event.key === "Tab") document.documentElement.removeAttribute(POINTER_FOCUS);
}

/**
 * `data-studio-active` on the document root while a Studio view itself is mounted. `data-studio-v2` only
 * says the feature is on (Desktop/Canvas hold it for the view picker); Studio-only styles and hosted
 * app presentation key on this marker instead. Reference-counted across Studio roots.
 */
export function useStudioActiveViewMarker(active: boolean): void {
  useEffect(() => {
    if (typeof document === "undefined" || !active) return;
    activeViews += 1;
    document.documentElement.setAttribute("data-studio-active", "");
    return () => {
      activeViews = Math.max(0, activeViews - 1);
      if (activeViews === 0) document.documentElement.removeAttribute("data-studio-active");
    };
  }, [active]);
}

/**
 * Reference-counted: the view host, Studio, first run and the gallery can all hold the attributes; they
 * come off only when the last enabled holder unmounts. `theme` defaults to the applied Appearance mode
 * (falling back to the system media query until a mode is painted), so the shell and every surface
 * hosted in it follow Settings → Appearance live.
 */
export function useStudioRootAttributes(enabled: boolean, theme?: StudioThemePreference, material?: StudioMaterial): void {
  const applied = useAppliedThemeMode();
  const resolved: StudioThemePreference = theme ?? applied ?? "system";
  useEffect(() => {
    if (typeof document === "undefined" || !enabled) return;
    const root = document.documentElement;
    const holder = { theme: resolved, material };
    holders.push(holder);
    applyHolders(root);
    return () => {
      const index = holders.indexOf(holder);
      if (index >= 0) holders.splice(index, 1);
      applyHolders(root);
    };
  }, [enabled, resolved, material]);
  useEffect(() => {
    if (typeof document === "undefined" || !enabled) return;
    // Text fields can match :focus-visible after a pointer click. Track pointer focus so
    // invalid fields can keep their error border and show the extra outline on keyboard navigation.
    pointerFocusHolders += 1;
    if (pointerFocusHolders === 1) {
      document.addEventListener("pointerdown", markPointerFocus, true);
      document.addEventListener("keydown", markKeyboardNavigation, true);
    }
    return () => {
      pointerFocusHolders -= 1;
      if (pointerFocusHolders === 0) {
        document.removeEventListener("pointerdown", markPointerFocus, true);
        document.removeEventListener("keydown", markKeyboardNavigation, true);
        document.documentElement.removeAttribute(POINTER_FOCUS);
      }
    };
  }, [enabled]);
  // Settings › Appearance › Layout (Density, Text size), for every view that holds the Studio attributes.
  const [density] = useStudioDensity();
  const [textSize] = useStudioTextSize();
  useEffect(() => {
    if (typeof document === "undefined" || !enabled) return;
    applyStudioDensity(document.documentElement, density);
    applyStudioTextSize(document.documentElement, textSize);
  }, [enabled, density, textSize]);
}
