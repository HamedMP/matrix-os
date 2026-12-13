import type { StudioTabKind } from "@matrix-os/contracts/studio";
import { isStudioSpacePageRef, studioProjectPageId, type TabView } from "@matrix-os/ui/studio";
import type { Tab, TabKind } from "../../stores/tabs";
import { studioNativeComputerId } from "./studio-terminal-launch";

const STUDIO_KIND: Record<TabKind, StudioTabKind> = {
  home: "builtin", browser: "builtin", work: "chat", chat: "chat", projects: "project", project: "project",
  terminal: "terminal", terminals: "terminal", files: "builtin", editor: "builtin",
  vscode: "builtin", notes: "app", apps: "app", app: "app", settings: "builtin", shared: "chat", studio: "builtin",
};

export interface StudioComputerChip { name: string; kind: TabView["computer"]["kind"]; connection: TabView["computer"]["connection"] }

/** Electron tabs → Studio tab strip entries; every tab carries the current computer's chip (R10). */
export function desktopTabViews(tabs: readonly Tab[], computer: StudioComputerChip, localLabel?: string, projectTitle?: (id: string) => string | undefined): TabView[] {
  return tabs.map((tab) => ({
    id: tab.id,
    title: projectTitle?.(tab.id) ?? (tab.kind === "work" ? tab.chatTitle ?? tab.title : tab.title),
    kind: studioProjectPageId(tab.studioRef) ? "project"
      : tab.kind === "studio" && tab.studioRef ? tab.studioRef.kind : STUDIO_KIND[tab.kind],
    badge: "none",
    blockTitleReplay: isStudioSpacePageRef(tab.studioRef),
    computer: tab.kind === "terminal" && tab.sessionName && localLabel ? terminalComputer(tab.sessionName, localLabel) ?? computer : computer,
  }));
}

function terminalComputer(sessionName: string, localLabel: string): StudioComputerChip | undefined {
  const id = studioNativeComputerId(sessionName);
  if (!id) return undefined;
  return id === "local" ? { name: localLabel, kind: "local", connection: "connected" }
    : { name: id.slice(4), kind: "ssh", connection: "connected" };
}
