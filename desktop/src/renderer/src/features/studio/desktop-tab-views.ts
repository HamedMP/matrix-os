import type { StudioTabKind } from "@matrix-os/contracts/studio";
import { STUDIO_KIND_ICONS, surfaceProjectFor, tabSurfaceMeta, type ActiveTabScope, type ComputerIdentity, type SidebarSources, type StudioPaletteItem, type TabView, type TreeComputer } from "@matrix-os/ui/studio";
import type { Tab, TabKind } from "../../stores/tabs";
import { LOCAL_TERMINAL_SESSION_PREFIX } from "../../../../shared/local-terminals";

const STUDIO_KIND: Record<TabKind, StudioTabKind> = {
  home: "builtin", browser: "builtin", work: "chat", chat: "chat", projects: "project", project: "project",
  task: "project", terminal: "terminal", terminals: "terminal", files: "builtin", editor: "builtin",
  vscode: "builtin", notes: "app", apps: "app", app: "app", settings: "builtin", shared: "chat", studio: "builtin",
};

export type StudioComputerChip = TabView["computer"];

/** A This computer or SSH terminal's computer (`local`, `ssh:<name>`), from its herdr session name; else null. */
function localTerminalComputerId(tab: Tab): string | null {
  if (tab.kind !== "terminal" || !tab.sessionName?.startsWith(LOCAL_TERMINAL_SESSION_PREFIX)) return null;
  const localId = tab.sessionName.slice(LOCAL_TERMINAL_SESSION_PREFIX.length);
  return localId.includes("/") ? `ssh:${localId.slice(0, localId.indexOf("/"))}` : "local";
}

/**
 * The active tab's own computer and project for the right panel (D22): a registered surface's ref, a This
 * Mac or SSH terminal's machine, otherwise the connected computer. The project id is looked up on that
 * computer only (`projectPathsByComputer`), so a slug the connected computer also has never crosses over.
 */
export function desktopTabScope(tab: Tab | undefined, connectedComputerId: string): ActiveTabScope {
  if (!tab) return { computerId: connectedComputerId, projectId: null, activeTab: null };
  const ref = tab.studioRef ?? null;
  // ENG-767: a shared tab is on another owner's runtime. Its panel computer is a synthetic id that matches none of
  // this owner's computers, so nothing (Files, Tests & CI…) falls back to the connected one; no project.
  if (ref?.kind === "shared") return { computerId: `shared:${ref.scopeId}`, projectId: null, activeTab: ref };
  // A tab without its own project takes the one its surface declares (a file's diff tab, fid-files-office 3h.1).
  if (ref) return { computerId: ref.computerId, projectId: ref.kind === "project" ? ref.projectId : tab.projectSlug ?? surfaceProjectFor(ref), activeTab: ref };
  return { computerId: localTerminalComputerId(tab) ?? connectedComputerId, projectId: tab.projectSlug ?? null, activeTab: null };
}

/** Restored tabs already mounted in Studio can be activated before inventory has loaded them. */
export function desktopRestoredPaletteItems(tabs: readonly Tab[], sources: SidebarSources, connectedComputerId: string,
  inventory: readonly StudioPaletteItem[], activate: (tabId: string) => void): StudioPaletteItem[] {
  return [...tabs].reverse().flatMap((tab) => {
    const terminal = tab.kind === "terminal";
    if ((!terminal && tab.kind !== "work" && tab.kind !== "chat") || tab.sharedScopeId) return [];
    const { computerId, projectId } = desktopTabScope(tab, connectedComputerId);
    const ref = terminal ? tab.sessionName : tab.chatId;
    if (ref && inventory.some(({ id }) => id === `${terminal ? "terminal" : "chat"}:${computerId}:${ref}`)) return [];
    const computer = sources.computers.find(({ id }) => id === computerId);
    const project = computer?.projects.find(({ id }) => id === projectId)?.name ?? projectId;
    return [{
      id: `tab:${tab.id}`,
      label: tab.kind === "work" ? tab.chatTitle ?? tab.title : tab.title,
      icon: terminal ? STUDIO_KIND_ICONS.terminal : STUDIO_KIND_ICONS.chat,
      context: [project, computer?.label].filter(Boolean).join(" · "),
      run: () => activate(tab.id),
    }];
  });
}

/**
 * Electron tabs → Studio tab strip entries, including the actual local/SSH terminal computer (R10) with its
 * identity mark (Figma section 89), and a registered surface's scope chip (D68).
 */
export function desktopTabViews(
  tabs: readonly Tab[],
  computer: StudioComputerChip,
  localComputers: readonly TreeComputer[] = [],
  identityFor: (computerId: string) => ComputerIdentity | undefined = () => undefined,
  /** The hosted terminal's verified title and presence, for its label, mark and badge. */
  presenceFor: (tab: Tab) => { agent: string | null; badge: TabView["badge"]; title?: string | null } | null = () => null,
): TabView[] {
  return tabs.map((tab) => {
    const machine = localTerminalComputerId(tab);
    const local = machine ? localComputers.find((candidate) => candidate.id === machine) : undefined;
    const presence = tab.kind === "terminal" ? presenceFor(tab) : null;
    return {
      id: tab.id,
      title: tab.kind === "work" ? tab.chatTitle ?? tab.title : presence?.title ?? tab.title,
      kind: tab.kind === "studio" && tab.studioRef ? tab.studioRef.kind : STUDIO_KIND[tab.kind],
      badge: presence?.badge ?? "none",
      agent: presence?.agent ?? null,
      scope: tab.kind === "studio" && tab.studioRef ? tabSurfaceMeta(tab.studioRef).scope : null,
      icon: tab.kind === "studio" && tab.studioRef ? tabSurfaceMeta(tab.studioRef).icon : null,
      computer: local ? { name: local.label, kind: local.kind, connection: local.connection, identity: identityFor(local.id) } : computer,
    };
  });
}
