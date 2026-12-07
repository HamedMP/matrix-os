// Studio panel layout (ENG-732, spec 2770): left sidebar and right panel
// visibility, remembered locally per renderer like Orca's panel state.
import { create } from "zustand";

const KEY = "matrix.studio-layout.v1";

export interface StudioLayout {
  sidebarOpen: boolean;
  rightPanelOpen: boolean;
}

export const DEFAULT_STUDIO_LAYOUT: StudioLayout = { sidebarOpen: true, rightPanelOpen: false };

export function parseStudioLayout(raw: string | null): StudioLayout {
  if (!raw) return DEFAULT_STUDIO_LAYOUT;
  try {
    const value: unknown = JSON.parse(raw);
    if (!value || typeof value !== "object") return DEFAULT_STUDIO_LAYOUT;
    const record = value as Record<string, unknown>;
    return {
      sidebarOpen: typeof record.sidebarOpen === "boolean" ? record.sidebarOpen : DEFAULT_STUDIO_LAYOUT.sidebarOpen,
      rightPanelOpen: typeof record.rightPanelOpen === "boolean" ? record.rightPanelOpen : DEFAULT_STUDIO_LAYOUT.rightPanelOpen,
    };
  } catch (error) {
    console.warn("[studio-layout] parse failed:", error instanceof Error ? error.name : "UnknownError");
    return DEFAULT_STUDIO_LAYOUT;
  }
}

function read(): StudioLayout {
  try {
    return parseStudioLayout(window.localStorage.getItem(KEY));
  } catch (error) {
    console.warn("[studio-layout] read failed:", error instanceof Error ? error.name : "UnknownError");
    return DEFAULT_STUDIO_LAYOUT;
  }
}

function write(layout: StudioLayout): void {
  try {
    window.localStorage.setItem(KEY, JSON.stringify(layout));
  } catch (error) {
    console.warn("[studio-layout] write failed:", error instanceof Error ? error.name : "UnknownError");
  }
}

interface StudioLayoutStore extends StudioLayout {
  toggleSidebar(): void;
  toggleRightPanel(): void;
  setRightPanelOpen(open: boolean): void;
}

export const useStudioLayout = create<StudioLayoutStore>()((set, get) => {
  const commit = (patch: Partial<StudioLayout>) => {
    set(patch);
    const { sidebarOpen, rightPanelOpen } = get();
    write({ sidebarOpen, rightPanelOpen });
  };
  return {
    ...read(),
    toggleSidebar: () => commit({ sidebarOpen: !get().sidebarOpen }),
    toggleRightPanel: () => commit({ rightPanelOpen: !get().rightPanelOpen }),
    setRightPanelOpen: (open) => commit({ rightPanelOpen: open }),
  };
});
