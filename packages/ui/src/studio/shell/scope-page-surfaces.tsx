import { createContext, useContext, useMemo, useState, type ReactElement, type ReactNode } from "react";
import { Layers, Monitor } from "lucide-react";
import { isHomeRelativeFolderPath, StudioComputerIdSchema, type StudioTabRef } from "@matrix-os/contracts/studio";
import { DEFAULT_SIDEBAR_CONFIG, type SidebarModelConfig } from "../model/sidebar-config.js";
import { buildComputerPageModel, buildSpacePageModel, studioScopeToken } from "../model/scope-pages.js";
import type { SidebarRow, SidebarScope } from "../model/session-tree.js";
import { sidebarSpaceLabel, type SidebarSources } from "../model/sidebar-model.js";
import { registerTabSurface, tabSurfaces, type TabSurfaceProps } from "../registry/registries.js";
import { studioHost } from "../registry/studio-host.js";
import { runAttentionAction, type AttentionNotify } from "./attention-actions.js";
import { EmptyState } from "./EmptyState.js";
import type { StudioAttention } from "./studio-attention.js";
import { StudioComputerPage } from "./StudioComputerPage.js";
import { StudioSpacePage } from "./StudioSpacePage.js";

/**
 * Sidebar slice 5 (fid-shell): the space page (Figma 97.3) and the computer page (97.5) as scoped builtin tabs, opened
 * from a sidebar group header's ↗. Two paths, not one `__scope__`: each page has its own title, icon and (on Web, which
 * keeps one window per path) its own window, so a space page and a computer page can be open side by side.
 *
 * The scope travels as a token param (`space` / `computer`, `studioScopeToken`): tab params allow slugs and UUIDs only,
 * and space ids carry ':' and spaces. The page resolves the token against the host's sidebar sources, which survives a
 * reload. `ref.computerId` is the scope's computer when the contract accepts it, else `local`.
 */

export const STUDIO_SPACE_PAGE_PATH = "__space__";
export const STUDIO_COMPUTER_PAGE_PATH = "__computer__";

/** What a host hands the scope pages: the sidebar's own (attention-placed) sources and its row actions. */
export interface StudioScopePageHost {
  sources: SidebarSources;
  /** The owner's sidebar config (pins, idleShelfDays); defaults when absent. */
  config?: SidebarModelConfig;
  /** The host's sidebar row opener (settle-on-visit included). */
  onOpen: (row: SidebarRow) => void;
  /** The sidebar's row context menu wrapper. */
  wrapRow?: (row: SidebarRow, element: ReactElement) => ReactNode;
  /** The live attention source; Snooze and Archive show only while it is live. */
  attention?: StudioAttention | null;
  notify?: AttentionNotify;
  /** Opens a folder's page (fid-team's folder page); without it, no project Open buttons. */
  openFolder?: (target: { computerId: string; path: string }) => void;
  /**
   * Starts a terminal on a computer, in `folder` (home-relative) when given: the space page passes its linked project's
   * root, so the terminal joins the space by its repo rule. Without it, no New terminal button.
   */
  newTerminal?: (target: { computerId: string; folder?: string }) => void;
  /** Which computers `newTerminal` can start on; all when absent. */
  canStartTerminal?: (computerId: string) => boolean;
  /** Opens a scope page the host's way (Electron also shows the tab); the pages' own space links use it. */
  openScope?: (scope: SidebarScope) => void;
}

export const StudioScopePageContext = createContext<StudioScopePageHost | null>(null);

const DEFAULT_CONFIG: SidebarModelConfig = { ...DEFAULT_SIDEBAR_CONFIG, thenBy: "status" };

const tabComputerId = (computerId: string | undefined) => (computerId && StudioComputerIdSchema.safeParse(computerId).success ? computerId : "local");

/** The fallback tab title for a space id with no sources at hand (`proj:factory` → "factory"). */
const spaceTitle = (spaceId: string) => spaceId.split(":").at(-1) || "Space";

/** Opens (or focuses) a space's page through the bound Studio host. */
export function openStudioSpacePage({ spaceId, computerId, title }: { spaceId: string; computerId?: string; title?: string }): void {
  studioHost.host.openTab(
    { kind: "builtin", computerId: tabComputerId(computerId), path: STUDIO_SPACE_PAGE_PATH, params: { space: studioScopeToken(spaceId) } },
    { title: title ?? spaceTitle(spaceId) },
  );
}

/** Opens (or focuses) a computer's page through the bound Studio host. */
export function openStudioComputerPage({ computerId, title }: { computerId: string; title?: string }): void {
  studioHost.host.openTab(
    { kind: "builtin", computerId: tabComputerId(computerId), path: STUDIO_COMPUTER_PAGE_PATH, params: { computer: studioScopeToken(computerId) } },
    { title: title ?? "Computer" },
  );
}

/** Whether a sidebar scope has a page here (the ↗ shows only then). Project and folder pages are fid-team's. */
export function canOpenStudioScope(scope: SidebarScope): boolean {
  return scope.kind === "space" || scope.kind === "computer";
}

/** A group header's ↗ for a space or computer, titled from the sidebar sources. Other kinds do nothing here. */
export function openStudioScope(scope: SidebarScope, sources?: SidebarSources): void {
  if (scope.kind === "space") {
    openStudioSpacePage({ spaceId: scope.id, ...(scope.computerId ? { computerId: scope.computerId } : {}), ...(sources ? { title: sidebarSpaceLabel(sources, scope.id) } : {}) });
  } else if (scope.kind === "computer") {
    const label = sources?.computers.find((computer) => computer.id === scope.id)?.label;
    openStudioComputerPage({ computerId: scope.id, ...(label ? { title: label } : {}) });
  }
}

/**
 * The folder a project or folder scope stands for, for fid-team's folder page (Hamed 14:4x: a project is its folder): a
 * project's root on the first computer that reports one; a folder group's home-relative folder on the first computer
 * running something there (else the first computer). Null when unknown or outside home.
 */
export function studioScopeFolderTarget(scope: SidebarScope, sources: SidebarSources): { computerId: string; path: string } | null {
  if (scope.kind === "project") {
    for (const computer of sources.computers) {
      const project = computer.projects.find((entry) => entry.id === scope.id);
      if (project?.folder != null && isHomeRelativeFolderPath(project.folder)) return { computerId: computer.id, path: project.folder };
    }
    return null;
  }
  if (scope.kind !== "folder") return null;
  const label = scope.id.trim();
  const path = label === "~" ? "" : label.startsWith("~/") ? label.slice(2) : null;
  if (path === null || !isHomeRelativeFolderPath(path)) return null;
  const here = sources.computers.find((computer) => computer.terminals.some((terminal) => (terminal.currentFolder ?? terminal.cwd) === path)) ?? sources.computers[0];
  return here ? { computerId: here.id, path } : null;
}

/**
 * One ↗ opener for a host's sidebar: space and computer pages here, project and folder pages through `openFolder`
 * (fid-team's `openFolderPage`) when given and the folder is known. `canOpen` hides the ↗ everywhere else.
 */
export function studioScopeOpener(sources: SidebarSources, options: { openFolder?: (target: { computerId: string; path: string }) => void } = {}) {
  const { openFolder } = options;
  return {
    canOpen: (scope: SidebarScope) => canOpenStudioScope(scope) || Boolean(openFolder && studioScopeFolderTarget(scope, sources)),
    open: (scope: SidebarScope) => {
      if (canOpenStudioScope(scope)) { openStudioScope(scope, sources); return; }
      const target = openFolder ? studioScopeFolderTarget(scope, sources) : null;
      if (target) openFolder?.(target);
    },
  };
}

const tokenOf =(ref: StudioTabRef | null | undefined, path: string, key: string): string | null => {
  if (ref?.kind !== "builtin" || ref.path !== path) return null;
  const value = ref.params?.[key];
  return typeof value === "string" && value.length > 0 ? value : null;
};

/** The page's own "Show more" state (a key toggles open). */
function useShowMore(): [Readonly<Record<string, boolean>>, (key: string) => void] {
  const [collapsed, setCollapsed] = useState<Readonly<Record<string, boolean>>>({});
  return [collapsed, (key) => setCollapsed((current) => ({ ...current, [key]: !current[key] }))];
}

function useAttentionAction(host: StudioScopePageHost | null) {
  const live = host?.attention?.live ? host.attention : null;
  const notify = host?.notify;
  return useMemo(() => (live ? (ref: Parameters<typeof runAttentionAction>[1], action: Parameters<typeof runAttentionAction>[2]) => { void runAttentionAction(live, ref, action, notify); } : undefined), [live, notify]);
}

/** The `__space__` tab: the space page from the host's sources, or where it lives when no Studio host is mounted. */
export function StudioSpacePageSurface({ tabRef }: Partial<TabSurfaceProps>) {
  const host = useContext(StudioScopePageContext);
  const token = tokenOf(tabRef, STUDIO_SPACE_PAGE_PATH, "space");
  const [collapsed, toggle] = useShowMore();
  const onAttention = useAttentionAction(host);
  const sources = host?.sources;
  const config = host?.config ?? DEFAULT_CONFIG;
  const model = useMemo(() => (sources && token ? buildSpacePageModel(config, sources, token, { collapsed }) : null), [config, sources, token, collapsed]);
  if (!host || !token) return <EmptyState icon={Layers} title="Open this space in Studio" description="Space pages show in Studio, beside the sidebar that groups your work by space." />;
  const { newTerminal, openFolder } = host;
  const folder = model?.linkedProject?.folder;
  const canStart = newTerminal && folder && (host.canStartTerminal?.(folder.computerId) ?? true);
  return (
    <StudioSpacePage model={model} onOpen={host.onOpen} wrapRow={host.wrapRow} onAttention={onAttention} onShowMore={toggle}
      {...(openFolder ? { onOpenFolder: openFolder } : {})}
      {...(canStart ? { onNewTerminal: () => newTerminal({ computerId: folder.computerId, folder: folder.path }) } : {})} />
  );
}

/** The `__computer__` tab: the computer page from the host's sources, or where it lives when no Studio host is mounted. */
export function StudioComputerPageSurface({ tabRef }: Partial<TabSurfaceProps>) {
  const host = useContext(StudioScopePageContext);
  const token = tokenOf(tabRef, STUDIO_COMPUTER_PAGE_PATH, "computer");
  const [collapsed, toggle] = useShowMore();
  const onAttention = useAttentionAction(host);
  const sources = host?.sources;
  const config = host?.config ?? DEFAULT_CONFIG;
  const model = useMemo(() => (sources && token ? buildComputerPageModel(config, sources, token, { collapsed }) : null), [config, sources, token, collapsed]);
  if (!host || !token) return <EmptyState icon={Monitor} title="Open this computer in Studio" description="Computer pages show in Studio, beside the sidebar that lists your computers." />;
  const { newTerminal, openFolder } = host;
  return (
    <StudioComputerPage model={model} onOpen={host.onOpen} wrapRow={host.wrapRow} onAttention={onAttention} onShowMore={toggle}
      onOpenSpace={(spaceId) => (host.openScope ? host.openScope({ kind: "space", id: spaceId }) : openStudioScope({ kind: "space", id: spaceId }, sources))}
      {...(openFolder ? { onOpenFolder: openFolder } : {})}
      {...(newTerminal && model && (host.canStartTerminal?.(model.id) ?? true) ? { onNewTerminal: () => newTerminal({ computerId: model.id }) } : {})} />
  );
}

/** Registers both scope page surfaces. Idempotent. */
export function registerStudioScopePageSurfaces(): void {
  if (!tabSurfaces.get(`builtin:${STUDIO_SPACE_PAGE_PATH}`)) {
    registerTabSurface({ id: `builtin:${STUDIO_SPACE_PAGE_PATH}`, kind: "builtin", path: STUDIO_SPACE_PAGE_PATH, title: "Space", icon: Layers, component: StudioSpacePageSurface });
  }
  if (!tabSurfaces.get(`builtin:${STUDIO_COMPUTER_PAGE_PATH}`)) {
    registerTabSurface({ id: `builtin:${STUDIO_COMPUTER_PAGE_PATH}`, kind: "builtin", path: STUDIO_COMPUTER_PAGE_PATH, title: "Computer", icon: Monitor, component: StudioComputerPageSurface });
  }
}

/** Whether a tab ref is a scope page (a host's selected state). */
export function isStudioScopePageRef(ref: StudioTabRef | null | undefined): boolean {
  return ref?.kind === "builtin" && (ref.path === STUDIO_SPACE_PAGE_PATH || ref.path === STUDIO_COMPUTER_PAGE_PATH);
}
