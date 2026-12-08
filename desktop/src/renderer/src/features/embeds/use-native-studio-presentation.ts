// Renderer side of the native app theme transport (Studio v2 D41). Native app
// views (WebContentsView) cannot read the host's CSS, so every live app embed
// is sent the Matrix app palette and, while a Studio view shows, the Studio
// mode markers. Main forwards it to the app preload, which applies it live.
import { useEffect, type RefObject } from "react";
import { invoke } from "../../lib/operator";
import { useAppearance } from "../../stores/appearance";
import type { AppliedAppearanceTheme } from "../../stores/appearance-app-theme";
import {
  MAX_PRESENTATION_VARIABLES,
  isPresentationVariableName,
  isSafePresentationValue,
  type StudioPresentation,
  type StudioTheme,
} from "../../../../shared/studio-presentation";

// WS-15's `useAppearance((s) => s.appliedTheme)` is the source of the app
// palette. Before Appearance hydrates (appliedTheme null), project the palette
// painted on the root (chromeToSemanticVars names) onto the same --matrix-*
// keys the Web AppViewer sends (shell/src/lib/os-bridge.ts getThemeVariables).
const DESKTOP_TO_APP_THEME: ReadonlyArray<readonly [string, string]> = [
  ["--matrix-bg", "--bg-app"],
  ["--matrix-fg", "--text-primary"],
  ["--matrix-card", "--bg-surface"],
  ["--matrix-card-bg", "--bg-surface"],
  ["--matrix-card-fg", "--text-primary"],
  ["--matrix-popover", "--bg-overlay"],
  ["--matrix-popover-fg", "--text-primary"],
  ["--matrix-secondary", "--bg-active"],
  ["--matrix-secondary-fg", "--text-primary"],
  ["--matrix-muted", "--muted"],
  ["--matrix-muted-fg", "--text-secondary"],
  ["--matrix-primary", "--accent"],
  ["--matrix-primary-fg", "--text-on-accent"],
  ["--matrix-brand-primary", "--sidebar"],
  ["--matrix-brand-deep", "--bg-sunken"],
  ["--matrix-accent", "--accent"],
  ["--matrix-accent-fg", "--text-on-accent"],
  ["--matrix-destructive", "--danger"],
  ["--matrix-success", "--success"],
  ["--matrix-warning", "--warning"],
  ["--matrix-border", "--border-default"],
  ["--matrix-input", "--border-strong"],
  ["--matrix-input-bg", "--border-strong"],
  ["--matrix-ring", "--accent"],
  ["--matrix-font-sans", "--font-ui"],
  ["--matrix-font-mono", "--font-mono"],
  ["--matrix-radius", "--radius"],
];

// Inside Studio the app sits on Studio surfaces, so its colors come from the
// Studio tokens (packages/brand/src/studio/tokens.css) instead.
const STUDIO_TO_APP_THEME: ReadonlyArray<readonly [string, string]> = [
  ["--matrix-bg", "--studio-surface-base"],
  ["--matrix-fg", "--studio-text-primary"],
  ["--matrix-card", "--studio-surface-raised"],
  ["--matrix-card-bg", "--studio-surface-raised"],
  ["--matrix-card-fg", "--studio-text-primary"],
  ["--matrix-popover", "--studio-surface-raised"],
  ["--matrix-popover-fg", "--studio-text-primary"],
  ["--matrix-border", "--studio-border-default"],
  ["--matrix-muted", "--studio-surface-sunken"],
  ["--matrix-muted-fg", "--studio-text-muted"],
  ["--matrix-primary", "--studio-action-primary"],
  ["--matrix-primary-fg", "--studio-action-primary-fg"],
  ["--matrix-accent", "--studio-brand-accent"],
];

const OBSERVED_ROOT_ATTRIBUTES = ["data-theme", "style", "data-studio-theme", "data-studio-active"];

function themeAttribute(root: Element, name: string): StudioTheme | null {
  const value = root.getAttribute(name);
  return value === "light" || value === "dark" ? value : null;
}

function project(variables: Record<string, string>, style: CSSStyleDeclaration, mapping: ReadonlyArray<readonly [string, string]>): void {
  for (const [appName, sourceName] of mapping) {
    const value = style.getPropertyValue(sourceName).trim();
    if (isSafePresentationValue(value)) variables[appName] = value;
  }
}

/** The presentation for a native app embed as the root is painted right now. */
export function readNativeStudioPresentation(
  root: HTMLElement,
  resolvedMode: StudioTheme,
  style: CSSStyleDeclaration = getComputedStyle(root),
  applied: AppliedAppearanceTheme | null = null,
): StudioPresentation {
  const inStudio = root.hasAttribute("data-studio-active");
  const studioTheme = themeAttribute(root, "data-studio-theme") ?? resolvedMode;
  const variables: Record<string, string> = {};
  if (applied) {
    for (const [name, value] of Object.entries(applied.variables)) if (isSafePresentationValue(value)) variables[name] = value;
  } else {
    project(variables, style, DESKTOP_TO_APP_THEME);
  }
  if (inStudio) project(variables, style, STUDIO_TO_APP_THEME);
  variables["--matrix-color-scheme"] = inStudio ? studioTheme : applied?.mode ?? themeAttribute(root, "data-theme") ?? resolvedMode;
  const bounded = Object.entries(variables)
    .filter(([name]) => isPresentationVariableName(name))
    .slice(0, MAX_PRESENTATION_VARIABLES);
  return { studio: inStudio ? { theme: studioTheme } : null, variables: Object.fromEntries(bounded) };
}

/**
 * Keeps one native app embed's theme in step with Settings → Appearance and
 * the Studio view. `openedRevision` changes whenever the embed is (re)opened.
 */
export function useNativeStudioPresentation(
  embedIdRef: RefObject<string | null>,
  openedRevision: number,
  enabled: boolean,
): void {
  const resolvedMode = useAppearance((state) => state.resolvedMode);
  const applied = useAppearance((state) => state.appliedTheme);
  useEffect(() => {
    if (!enabled || typeof document === "undefined") return;
    const root = document.documentElement;
    let lastSent: string | null = null;
    const send = () => {
      const embedId = embedIdRef.current;
      if (!embedId) return;
      const presentation = readNativeStudioPresentation(root, resolvedMode, getComputedStyle(root), applied);
      const key = `${embedId}\n${JSON.stringify(presentation)}`;
      if (key === lastSent) return;
      lastSent = key;
      void invoke("embed:set-presentation", { embedId, presentation }).catch((error: unknown) => {
        lastSent = null;
        console.warn("[studio-presentation] app theme update failed:", error instanceof Error ? error.name : "UnknownError");
      });
    };
    send();
    const observer = new MutationObserver(send);
    observer.observe(root, { attributes: true, attributeFilter: OBSERVED_ROOT_ATTRIBUTES });
    return () => observer.disconnect();
  }, [applied, embedIdRef, enabled, openedRevision, resolvedMode]);
}
