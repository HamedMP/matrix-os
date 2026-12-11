import { create } from "zustand";
import { useEffect } from "react";
import {
  DEFAULT_STUDIO_LAYOUT_PREFS, DEFAULT_STUDIO_SHELL_PREFS, resolveStudioViewLaunch, StudioShellPrefsV1Schema,
  type ClientViewMode, type StudioLayoutPrefsV1, type StudioShellPrefsV1,
} from "@matrix-os/contracts/studio";
import { invoke } from "../../lib/operator";
import { useNativeDesktopMode } from "../native-desktop-mode";

const PERSIST_DEBOUNCE_MS = 250;

interface StudioShellState {
  hydrated: boolean;
  active: boolean;
  lastNonStudioView: StudioShellPrefsV1["lastNonStudioView"];
  layout: StudioLayoutPrefsV1;
  load(): Promise<void>;
  /** Desktop ↔ Canvas ↔ Studio. Studio lives in `studioShell.active`, never in `desktopShell.mode`. */
  setView(mode: ClientViewMode): void;
  setLayout(patch: Partial<StudioLayoutPrefsV1>): void;
  flush(): void;
}

let timer: ReturnType<typeof setTimeout> | null = null;

function snapshot(state: Pick<StudioShellState, "active" | "lastNonStudioView" | "layout">): StudioShellPrefsV1 {
  return { version: 1, active: state.active, lastNonStudioView: state.lastNonStudioView, layout: state.layout };
}

function write(value: StudioShellPrefsV1): void {
  void invoke("state:set", { key: "studioShell", value }).catch((error: unknown) => {
    // A rejected local write keeps the visible state (spec 2781 §4 optimistic UI); it is logged only.
    console.warn("[studio] prefs persist failed:", error instanceof Error ? error.name : "UnknownError");
  });
}

export const useStudioShell = create<StudioShellState>()((set, get) => {
  type ViewPreference = Pick<StudioShellPrefsV1, "active" | "lastNonStudioView">;
  let loading: Promise<void> | null = null;
  let pendingView: Partial<ViewPreference> | null = null;
  let pendingLayout: Partial<StudioLayoutPrefsV1> | null = null;
  const schedule = () => {
    if (!get().hydrated) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      write(snapshot(get()));
    }, PERSIST_DEBOUNCE_MS);
  };
  return {
    hydrated: false,
    active: DEFAULT_STUDIO_SHELL_PREFS.active,
    lastNonStudioView: DEFAULT_STUDIO_SHELL_PREFS.lastNonStudioView,
    layout: DEFAULT_STUDIO_LAYOUT_PREFS,

    load: () => {
      if (get().hydrated) return Promise.resolve();
      if (loading) return loading;
      loading = (async () => {
        let saved = DEFAULT_STUDIO_SHELL_PREFS;
        try {
          const result = await invoke("state:get", { key: "studioShell" });
          const parsed = StudioShellPrefsV1Schema.safeParse(result.value);
          if (parsed.success) saved = parsed.data;
        } catch (error: unknown) {
          console.warn("[studio] prefs load failed:", error instanceof Error ? error.name : "UnknownError");
        }
        // A view choice during hydration does not replace the saved layout, and a resize changes only its fields.
        const view = pendingView;
        const layout = pendingLayout;
        pendingView = null;
        pendingLayout = null;
        set({ hydrated: true, active: saved.active, lastNonStudioView: saved.lastNonStudioView, ...view,
          layout: { ...(saved.layout ?? DEFAULT_STUDIO_LAYOUT_PREFS), ...layout } });
        if (view || layout) schedule();
      })().finally(() => { loading = null; });
      return loading;
    },

    setView: (requested) => {
      // Every launch passes the view gate: an unregistered or not-allowed id falls back to Studio.
      const { id: mode, refused } = resolveStudioViewLaunch(null, requested);
      if (refused) console.warn("[studio] view launch refused:", refused);
      if (!get().hydrated) pendingView = mode === "studio" ? { ...pendingView, active: true } : { active: false, lastNonStudioView: mode };
      if (mode === "studio") {
        if (!get().active) set({ active: true });
      } else {
        set({ active: false, lastNonStudioView: mode });
        useNativeDesktopMode.getState().setMode(mode);
      }
      schedule();
    },

    setLayout: (patch) => {
      if (!get().hydrated) pendingLayout = { ...pendingLayout, ...patch };
      set((state) => ({ layout: { ...state.layout, ...patch } }));
      schedule();
    },

    flush: () => {
      if (!timer) return;
      clearTimeout(timer);
      timer = null;
      write(snapshot(get()));
    },
  };
});

/** Load the same installation layout in the signed-in and account-free Studio hosts. */
export function useStudioShellPreferences(enabled = true): void {
  useEffect(() => {
    if (!enabled) return;
    if (!useStudioShell.getState().hydrated) void useStudioShell.getState().load();
    const flush = () => useStudioShell.getState().flush();
    window.addEventListener("beforeunload", flush);
    document.addEventListener("visibilitychange", flush);
    return () => {
      window.removeEventListener("beforeunload", flush);
      document.removeEventListener("visibilitychange", flush);
    };
  }, [enabled]);
}

/** The visible view, including the fallback while Studio preferences are loading. */
export function useClientViewMode(studioAvailable: boolean): ClientViewMode {
  const active = useStudioShell((state) => state.hydrated && state.active);
  const desktopMode = useNativeDesktopMode((state) => state.mode);
  return studioAvailable && active ? "studio" : desktopMode;
}
