import { create } from "zustand";
import { persist } from "zustand/middleware";
import { LayoutGridIcon, MonitorIcon, SparklesIcon, type LucideIcon } from "@/lib/hugeicons";
import { normalizeOsViewMode, type OsViewMode } from "@matrix-os/contracts";

export type DesktopMode = OsViewMode;

export interface ModeConfig {
  id: DesktopMode;
  label: string;
  description: string;
  icon: LucideIcon;
}

const MODE_CONFIGS: Record<DesktopMode, ModeConfig> = {
  canvas: {
    id: "canvas",
    label: "Canvas",
    description: "Spatial canvas with zoom, pan, and app grouping",
    icon: LayoutGridIcon,
  },
  desktop: {
    id: "desktop",
    label: "Desktop",
    description: "Full desktop with dock, windows, and sidebar chat",
    icon: MonitorIcon,
  },
  blackboard: {
    id: "blackboard",
    label: "Blackboard",
    description: "An OS you shape by talking to Matrix",
    icon: SparklesIcon,
  },
};

/** Set by the blackboard availability check; kept here so the store has no import cycle. */
let blackboardOffered = (): boolean => false;
export function offerBlackboardWhen(check: () => boolean): void {
  blackboardOffered = check;
}

function liveModes(): ModeConfig[] {
  return [MODE_CONFIGS.canvas, MODE_CONFIGS.desktop, ...(blackboardOffered() ? [MODE_CONFIGS.blackboard] : [])];
}

const DEFAULT_MODE: DesktopMode = "desktop";

/**
 * The native Desktop renderer is the canonical OS view. Keep legacy mode
 * values readable so old snapshots migrate safely; only Desktop and Canvas
 * remain live user preferences.
 */
export function normalizeDesktopMode(value: unknown): DesktopMode {
  return normalizeOsViewMode(value);
}

interface DesktopModeStore {
  mode: DesktopMode;
  previousMode: DesktopMode | null;
  _hydrated: boolean;
  setMode: (mode: DesktopMode) => void;
  allModes: () => ModeConfig[];
  visibleModes: () => ModeConfig[];
}

export const useDesktopMode = create<DesktopModeStore>()(
  persist(
    (set, get) => ({
      mode: DEFAULT_MODE,
      previousMode: null,
      _hydrated: false,
      // The blackboard is selectable only while its gate is open; any other request is ignored.
      setMode: (mode: DesktopMode) => {
        if (mode === "blackboard" && !blackboardOffered()) return;
        set({ previousMode: get().mode, mode });
      },
      // The blackboard is live only while the gateway's gate is open for this owner.
      allModes: () => liveModes(),
      visibleModes: () => liveModes(),
    }),
    {
      name: "matrix-os-desktop-mode",
      onRehydrateStorage: () => (state) => {
        if (state) {
          state.mode = normalizeDesktopMode(state.mode);
          state.previousMode = null;
        }
        // Synchronous storage rehydrates inside create(), before `useDesktopMode` is
        // assigned; defer so the store exists and persist finishes hydration.
        queueMicrotask(() => useDesktopMode.setState({ _hydrated: true }));
      },
    },
  ),
);
