import type { StudioTabKind } from "@matrix-os/contracts/studio";
import type { TabView } from "@matrix-os/ui/studio";
import type { Tab, TabKind } from "../../stores/tabs";

const STUDIO_KIND: Record<TabKind, StudioTabKind> = {
  home: "builtin", browser: "builtin", work: "chat", chat: "chat", projects: "project", project: "project",
  task: "project", terminal: "terminal", terminals: "terminal", files: "builtin", editor: "builtin",
  vscode: "builtin", notes: "app", apps: "app", app: "app", settings: "builtin", shared: "chat", studio: "builtin", discover: "builtin",
};

export interface StudioComputerChip { name: string; kind: TabView["computer"]["kind"]; connection: TabView["computer"]["connection"] }

/** Electron tabs → Studio tab strip entries; every tab carries the current computer's chip (R10). */
export function desktopTabViews(tabs: readonly Tab[], computer: StudioComputerChip): TabView[] {
  return tabs.map((tab) => ({
    id: tab.id,
    title: tab.kind === "work" ? tab.chatTitle ?? tab.title : tab.title,
    kind: tab.kind === "studio" && tab.studioRef ? tab.studioRef.kind : STUDIO_KIND[tab.kind],
    badge: "none",
    computer,
  }));
}
