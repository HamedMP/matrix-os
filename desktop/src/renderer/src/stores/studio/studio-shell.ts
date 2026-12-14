import { create } from "zustand";
import { useEffect } from "react";
import {
  DEFAULT_STUDIO_LAYOUT_PREFS, DEFAULT_STUDIO_SHELL_PREFS, resolveStudioViewLaunch, StudioShellPrefsV1Schema,
  type ClientViewMode, type StudioLayoutPrefsV1, type StudioShellPrefsV1,
} from "@matrix-os/contracts/studio";
import { invoke } from "../../lib/operator";
import { useDesktopStudioGate } from "../../features/studio/use-desktop-studio-flags";
import { useConnection } from "../connection";
import { useNativeDesktopMode } from "../native-desktop-mode";

const PERSIST_DEBOUNCE_MS = 250;

interface StudioShellState {
  hydrated: boolean;
  active: boolean;
  lastNonStudioView: StudioShellPrefsV1["lastNonStudioView"];
  layout: StudioLayoutPrefsV1;
  load(): Promise<void>;
  /** Select an ordinary view. Studio visits require explicit admission. */
  setView(mode: ClientViewMode): void;
  setLayout(patch: Partial<StudioLayoutPrefsV1>): void;
  flush(): void;
}

let timer: ReturnType<typeof setTimeout> | null = null;

function snapshot({ layout }: Pick<StudioShellState, "layout">): StudioShellPrefsV1 {
  return { version: 1, active: false, lastNonStudioView: useNativeDesktopMode.getState().mode, layout };
}

function write(value: StudioShellPrefsV1): void {
  void invoke("state:set", { key: "studioShell", value }).catch((error: unknown) => {
    // A rejected local write keeps the visible state (spec 2781 §4 optimistic UI); it is logged only.
    console.warn("[studio] prefs persist failed:", error instanceof Error ? error.name : "UnknownError");
  });
}

export const useStudioShell = create<StudioShellState>()((set, get) => {
  let loading: Promise<void> | null = null;
  let pendingView: StudioShellPrefsV1["lastNonStudioView"] | null = null;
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
    active: false,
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
        set({ hydrated: true, lastNonStudioView: view ?? saved.lastNonStudioView,
          layout: { ...(saved.layout ?? DEFAULT_STUDIO_LAYOUT_PREFS), ...layout } });
        if (layout) schedule();
      })().finally(() => { loading = null; });
      return loading;
    },

    setView: (requested) => {
      const { id: mode, refused } = resolveStudioViewLaunch(null, requested);
      if (refused) {
        console.warn("[studio] view launch refused:", refused);
        return;
      }
      if (mode === "studio") return;
      if (!get().hydrated) pendingView = mode;
      useNativeDesktopMode.getState().setMode(mode);
      set({ active: false, lastNonStudioView: mode });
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

export function studioViewOwner({ status, userId, platformHost, authGeneration }: ReturnType<typeof useConnection.getState>): string | null {
  return status === "signed-in" && userId ? JSON.stringify([userId, platformHost, authGeneration]) : null;
}

export function useDesktopStudioViewOwner(): string | null {
  return useConnection(studioViewOwner);
}

export function subscribeToDesktopStudioOwnerChange(listener: () => void): () => void {
  return useConnection.subscribe((next, previous) => {
    if (studioViewOwner(next) !== studioViewOwner(previous)) listener();
  });
}

/** Admit the current owner's explicit View picker or keyboard request. */
export function enterDesktopStudio(owner: string | null): boolean {
  if (!owner || studioViewOwner(useConnection.getState()) !== owner || useDesktopStudioGate.getState().shell !== true) return false;
  useStudioShell.setState({ active: true });
  return true;
}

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
