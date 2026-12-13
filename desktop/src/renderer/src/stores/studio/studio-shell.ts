import { create } from "zustand";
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
  /** Selects an ordinary view. Studio entry is an explicit action on this renderer. */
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
  let layoutRevision = 0;
  let latestLoad = 0;
  const schedule = () => {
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

    load: async () => {
      const request = ++latestLoad;
      const started = layoutRevision;
      try {
        const result = await invoke("state:get", { key: "studioShell" });
        const parsed = StudioShellPrefsV1Schema.safeParse(result.value);
        if (request !== latestLoad) return;
        if (layoutRevision !== started) { set({ hydrated: true }); return; }
        set(parsed.success
          ? { hydrated: true, lastNonStudioView: parsed.data.lastNonStudioView, layout: parsed.data.layout ?? DEFAULT_STUDIO_LAYOUT_PREFS }
          : { hydrated: true });
      } catch (error: unknown) {
        if (request !== latestLoad) return;
        console.warn("[studio] prefs load failed:", error instanceof Error ? error.name : "UnknownError");
        set({ hydrated: true });
      }
    },

    setView: (requested) => {
      const { id: mode, refused } = resolveStudioViewLaunch(null, requested);
      if (refused) {
        console.warn("[studio] view launch refused:", refused);
        return;
      }
      if (mode === "studio") return;
      useNativeDesktopMode.getState().setMode(mode);
      set({ active: false, lastNonStudioView: mode });
    },

    setLayout: (patch) => {
      layoutRevision += 1;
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

/** Only the mounted View picker and keyboard command admit an explicit Studio visit. */
export function enterDesktopStudio(owner: string | null): boolean {
  if (!owner || studioViewOwner(useConnection.getState()) !== owner || useDesktopStudioGate.getState().shell !== true) return false;
  useStudioShell.setState({ active: true });
  return true;
}

/** The view the user sees: Studio when active, else Desktop's own Desktop/Canvas mode. */
export function useClientViewMode(studioAvailable: boolean): ClientViewMode {
  const active = useStudioShell((state) => state.active);
  const desktopMode = useNativeDesktopMode((state) => state.mode);
  return studioAvailable && active ? "studio" : desktopMode;
}
