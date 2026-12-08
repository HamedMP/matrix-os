import type { StudioTabKind } from "@matrix-os/contracts/studio";
import type { TabView } from "@matrix-os/ui/studio";
import type { Tab, TabKind } from "../../stores/tabs";
import { LOCAL_TERMINAL_SESSION_PREFIX } from "../../../../shared/local-terminals";

const STUDIO_KIND: Record<TabKind, StudioTabKind> = {
  home: "builtin", browser: "builtin", work: "chat", chat: "chat", projects: "project", project: "project",
  task: "project", terminal: "terminal", terminals: "terminal", files: "builtin", editor: "builtin",
  vscode: "builtin", notes: "app", apps: "app", app: "app", settings: "builtin", shared: "chat", studio: "builtin",
};

export interface StudioComputerChip { name: string; kind: TabView["computer"]["kind"]; connection: TabView["computer"]["connection"] }

/**
 * Electron tabs → Studio tab strip entries; each tab carries its computer's chip (R10): a terminal on this
 * device's core (a `local:` session) carries the local computer, every other tab the current Matrix computer.
 */
export function desktopTabViews(tabs: readonly Tab[], computer: StudioComputerChip, local?: StudioComputerChip): TabView[] {
  return tabs.map((tab) => ({
    id: tab.id,
    title: tab.kind === "work" ? tab.chatTitle ?? tab.title : tab.title,
    kind: tab.kind === "studio" && tab.studioRef ? tab.studioRef.kind : STUDIO_KIND[tab.kind],
    badge: "none",
    computer: local && tab.kind === "terminal" && tab.sessionName?.startsWith(LOCAL_TERMINAL_SESSION_PREFIX) ? local : computer,
  }));
}
