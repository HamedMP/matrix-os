import type { MatrixClient } from "@matrix-os/client";
import { useEffect } from "react";
import { create } from "zustand";
import { useClient } from "./client";
import { launchParams } from "./launch";
import { notify } from "./notifications";
import { readPersisted, writePersisted } from "./persist";

const RESYNC_MIN_MS = 1_000;
const RESYNC_MAX_MS = 60_000;
const RESYNC_QUIET_MS = 30_000;

/**
 * Light/Dark follows the computer's theme setting (`themes.active`, `themes.events`),
 * "system" follows the OS, and `?theme=` forces one for captures.
 */
export type ThemePreference = "light" | "dark" | "system";

interface AppearanceState {
  preference: ThemePreference;
  revision: number | null;
  systemDark: boolean;
  setPreference(client: MatrixClient, preference: ThemePreference): Promise<void>;
}

const media = typeof matchMedia === "undefined" ? null : matchMedia("(prefers-color-scheme: dark)");

const THEME_KEY = "theme.v1";
const isPreference = (value: unknown): value is ThemePreference => value === "light" || value === "dark" || value === "system";
/** The last preference this window saw, so the first paint is already in the right mode (no flash while themes.active loads). */
function savedPreference(): ThemePreference | undefined {
  const value = readPersisted(THEME_KEY);
  return isPreference(value) ? value : undefined;
}

/** Light or dark for the very first paint: forced, last known, then the OS. Call before render. */
export function bootTheme(): "light" | "dark" {
  const preference = launchParams.theme ?? savedPreference() ?? "system";
  return preference === "system" ? (media?.matches ? "dark" : "light") : preference;
}

export const useAppearance = create<AppearanceState>((set, get) => ({
  preference: launchParams.theme ?? savedPreference() ?? "system",
  revision: null,
  systemDark: media?.matches ?? false,
  async setPreference(client, preference) {
    const previous = get().preference;
    set({ preference });
    if (launchParams.theme) return;
    try {
      const active = await client.themes.apply({ baseRevision: get().revision ?? 0, mode: preference });
      set({ preference: active.mode, revision: active.revision });
    } catch (error: unknown) {
      console.error("[studio] themes.apply failed", error);
      set({ preference: previous });
      notify({ tone: "error", title: "Couldn't change the appearance", body: "Try again in a moment." });
    }
  },
}));

export const resolvedTheme = (state: AppearanceState): "light" | "dark" =>
  state.preference === "system" ? (state.systemDark ? "dark" : "light") : state.preference;

/** Mount once: reads the gateway theme, follows its changes and writes data-theme on <html>. */
export function useThemeController(): void {
  const client = useClient();
  const theme = useAppearance(resolvedTheme);
  const preference = useAppearance((state) => state.preference);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  // Remember the computer's choice for the next launch's first paint (forced captures don't count).
  useEffect(() => {
    if (!launchParams.theme) writePersisted(THEME_KEY, preference);
  }, [preference]);

  useEffect(() => {
    if (!media) return;
    const onChange = () => useAppearance.setState({ systemDark: media.matches });
    media.addEventListener("change", onChange);
    return () => media.removeEventListener("change", onChange);
  }, []);

  useEffect(() => {
    if (launchParams.theme) return;
    let cancelled = false;
    const load = async () => {
      try {
        const active = await client.themes.active();
        if (!cancelled) useAppearance.setState({ preference: active.mode, revision: active.revision });
        return undefined;
      } catch (error: unknown) {
        console.warn("[studio] themes.active unavailable; following the system appearance", error);
        return undefined;
      }
    };
    void load();
    // The SDK re-opens the stream right after every resync, so a stream the server keeps
    // refusing (429) became ~3 reconnects a second. Resyncs that come back to back wait
    // longer each time (1 s doubling to 60 s); 30 quiet seconds start over.
    let resyncDelay = 0;
    let lastResync = 0;
    let wait: ReturnType<typeof setTimeout> | null = null;
    const resync = async () => {
      const now = Date.now();
      resyncDelay = now - lastResync < RESYNC_QUIET_MS ? Math.min(Math.max(resyncDelay * 2, RESYNC_MIN_MS), RESYNC_MAX_MS) : 0;
      lastResync = now;
      if (resyncDelay) await new Promise<void>((resolve) => { wait = setTimeout(resolve, resyncDelay); });
      wait = null;
      // Quiet is measured from when this resync went ahead, not from when it was asked for.
      lastResync = Date.now();
      return cancelled ? undefined : load();
    };
    let subscription: { close(): void } | null = null;
    try {
      subscription = client.subscribe("themes.events", {
        onEvent: () => void load(),
        resync,
        onError: (code) => console.warn("[studio] themes.events refused", code),
      });
    } catch (error: unknown) {
      console.warn("[studio] themes.events unavailable", error);
    }
    return () => {
      cancelled = true;
      if (wait) clearTimeout(wait);
      subscription?.close();
    };
  }, [client]);
}
