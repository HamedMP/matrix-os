import type { StudioTabKind } from "@matrix-os/contracts/studio";
import type { TabView, TreeComputer } from "@matrix-os/ui/studio";
import type { Tab, TabKind } from "../../stores/tabs";

const STUDIO_KIND: Record<TabKind, StudioTabKind> = {
  home: "builtin", browser: "builtin", work: "chat", chat: "chat", projects: "project", project: "project",
  task: "project", terminal: "terminal", terminals: "terminal", files: "builtin", editor: "builtin",
  vscode: "builtin", notes: "app", apps: "app", app: "app", settings: "builtin", shared: "chat", studio: "builtin",
};

export interface StudioComputerChip { name: string; kind: TabView["computer"]["kind"]; connection: TabView["computer"]["connection"] }

/** Electron tabs → Studio tab strip entries, including the actual local/SSH terminal computer (R10). */
export function desktopTabViews(tabs: readonly Tab[], computer: StudioComputerChip, localComputers: readonly TreeComputer[] = []): TabView[] {
  return tabs.map((tab) => {
    const localId = tab.kind === "terminal" && tab.sessionName?.startsWith("local:") ? tab.sessionName.slice("local:".length) : null;
    const machine = localId?.includes("/") ? `ssh:${localId.slice(0, localId.indexOf("/"))}` : "local";
    const local = localId ? localComputers.find((candidate) => candidate.id === machine) : undefined;
    return {
      id: tab.id,
      title: tab.kind === "work" ? tab.chatTitle ?? tab.title : tab.title,
      kind: tab.kind === "studio" && tab.studioRef ? tab.studioRef.kind : STUDIO_KIND[tab.kind],
      badge: "none",
      computer: local ? { name: local.label, kind: local.kind, connection: local.connection } : computer,
    };
  });
}
