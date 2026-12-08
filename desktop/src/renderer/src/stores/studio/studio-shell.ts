import { create } from "zustand";
import {
  DEFAULT_STUDIO_LAYOUT_PREFS, DEFAULT_STUDIO_SHELL_PREFS, resolveStudioViewLaunch, StudioShellPrefsV1Schema,
  type ClientViewMode, type StudioLayoutPrefsV1, type StudioShellPrefsV1,
} from "@matrix-os/contracts/studio";
import { invoke } from "../../lib/operator";
import { useNativeDesktopMode } from "../native-desktop-mode";

const PERSIST_DEBOUNCE_MS = 250;

interface StudioShellState {
  hydrated: boolean;
  /** True after a load found no saved view choice: new Studio v2 users land in Studio (Hamed, 2026-12-08). */
  noSavedChoice: boolean;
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
  let revision = 0;
  const schedule = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      write(snapshot(get()));
    }, PERSIST_DEBOUNCE_MS);
  };
  return {
    hydrated: false,
    noSavedChoice: false,
    active: DEFAULT_STUDIO_SHELL_PREFS.active,
    lastNonStudioView: DEFAULT_STUDIO_SHELL_PREFS.lastNonStudioView,
    layout: DEFAULT_STUDIO_LAYOUT_PREFS,

    load: async () => {
      const started = revision;
      // A view or layout chosen before the prefs loaded (sign-in from signed-out Studio opens Studio) is newer
      // than the saved value: keep it and save it instead of reading the old one over it.
      if (started > 0) {
        set({ hydrated: true });
        schedule();
        return;
      }
      try {
        const result = await invoke("state:get", { key: "studioShell" });
        const parsed = StudioShellPrefsV1Schema.safeParse(result.value);
        if (revision !== started) { set({ hydrated: true }); return; }
        set(parsed.success
          ? { hydrated: true, noSavedChoice: false, active: parsed.data.active, lastNonStudioView: parsed.data.lastNonStudioView, layout: parsed.data.layout ?? DEFAULT_STUDIO_LAYOUT_PREFS }
          : { hydrated: true, noSavedChoice: result.value == null });
      } catch (error: unknown) {
        console.warn("[studio] prefs load failed:", error instanceof Error ? error.name : "UnknownError");
        set({ hydrated: true });
      }
    },

    setView: (requested) => {
      // Every launch passes the view gate: an unregistered or not-allowed id falls back to Studio.
      const { id: mode, refused } = resolveStudioViewLaunch(null, requested);
      if (refused) console.warn("[studio] view launch refused:", refused);
      revision += 1;
      // Any view choice is a saved choice from now on: never land in Studio again by default.
      if (get().noSavedChoice) set({ noSavedChoice: false });
      if (mode === "studio") {
        if (!get().active) set({ active: true });
      } else {
        set({ active: false, lastNonStudioView: mode });
        useNativeDesktopMode.getState().setMode(mode);
      }
      schedule();
    },

    setLayout: (patch) => {
      revision += 1;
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

/** The view the user sees: Studio when active, else Desktop's own Desktop/Canvas mode. */
export function useClientViewMode(studioAvailable: boolean): ClientViewMode {
  const active = useStudioShell((state) => state.active);
  const desktopMode = useNativeDesktopMode((state) => state.mode);
  return studioAvailable && active ? "studio" : desktopMode;
}
