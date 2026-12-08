import type { ComponentType, ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import { isStudioBuiltinPath, type StudioTabRef, type StudioTabKind } from "@matrix-os/contracts/studio";
import { createRegistry } from "./create-registry.js";

/** Owner flag: an entry whose flag resolves off is hidden, never shown disabled (R7, R39). */
export interface Flagged { flag?: string }

// ── Rail (R7) ────────────────────────────────────────────────────────────────
export const RAIL_ORDER = ["studio", "agents", "team", "rabbits", "brain", "schedules", "apps", "more", "settings"] as const;
export type RailSlot = (typeof RAIL_ORDER)[number];

export interface RailItem extends Flagged {
  id: string;
  label: string;
  icon: LucideIcon;
  /** Opens the item's page or pane. */
  onSelect?: () => void;
  /** Badge dot; WS-4 registers the Agents dot from `agents.inbox.counts` (shown only when > 0). */
  useBadge?: () => number;
  shortcut?: string;
}

function railRank(id: string): number {
  const index = (RAIL_ORDER as readonly string[]).indexOf(id);
  if (index >= 0) return index;
  return RAIL_ORDER.indexOf("more") - 0.5;
}

export const railItems = createRegistry<RailItem>("rail", (a, b) => railRank(a.id) - railRank(b.id) || a.id.localeCompare(b.id));
export const registerRailItem = (item: RailItem) => railItems.register(item);

// ── Sidebar panes (apps, rabbits, brain, team; R12) ─────────────────────────
export interface SidebarPane extends Flagged {
  id: string;
  /** The rail item that shows this pane. */
  railId: string;
  title: string;
  component: ComponentType;
}
export const sidebarPanes = createRegistry<SidebarPane>("sidebar-panes");
export const registerSidebarPane = (pane: SidebarPane) => sidebarPanes.register(pane);

// ── Tab surfaces (R25) ───────────────────────────────────────────────────────
/** `tabRef` (not `ref`, which React reserves) is the tab's validated StudioTabRef. */
export interface TabSurfaceProps { tabId: string; tabRef: StudioTabRef; active: boolean }
export interface TabSurface extends Flagged {
  /** One surface per tab kind, or a kind + builtin path ("builtin:__terminal__"). */
  id: string;
  kind: StudioTabKind;
  path?: string;
  /** Default tab title and icon (Electron's SurfaceIcon reads the icon). */
  title?: string;
  icon?: LucideIcon;
  component: ComponentType<TabSurfaceProps>;
}
export const tabSurfaces = createRegistry<TabSurface>("tab-surfaces");
/** Built-in surfaces must name a `__name__` path (retired `__workspace__` is refused); one surface per kind/path. */
export const registerTabSurface = (surface: TabSurface) => {
  if (surface.kind === "builtin" && !isStudioBuiltinPath(surface.path)) {
    throw new Error(`[studio:tab-surfaces] invalid built-in path "${String(surface.path)}"`);
  }
  if (surface.kind !== "builtin" && surface.path !== undefined) {
    throw new Error(`[studio:tab-surfaces] only built-in surfaces take a path ("${surface.id}")`);
  }
  const clash = tabSurfaces.list().find((s) => s.kind === surface.kind && s.path === surface.path);
  if (clash) throw new Error(`[studio:tab-surfaces] "${surface.id}" duplicates "${clash.id}" for ${surface.kind}${surface.path ? ` ${surface.path}` : ""}`);
  return tabSurfaces.register(surface);
};

/** Built-in paths render through their registered surface, never `AppViewer` (R25). */
export function resolveTabSurface(ref: StudioTabRef, list = tabSurfaces.list()): TabSurface | null {
  if (ref.kind === "builtin") return list.find((s) => s.kind === "builtin" && s.path === ref.path) ?? null;
  return list.find((s) => s.kind === ref.kind && !s.path) ?? null;
}

// ── Right panel tabs (R41) ───────────────────────────────────────────────────
/**
 * What a right-panel tab sees (program D22): the computer and project of the active tab, the tab itself,
 * and `openFile`, implemented by the host on that computer. Re-rendered when the active tab changes.
 */
export interface RightPanelContext {
  computerId: string;
  projectPath: string | null;
  activeTab: StudioTabRef | null;
  openFile(path: string, at?: { line: number; column?: number }): void;
}
export interface RightPanelTab extends Flagged { id: string; label: string; icon: LucideIcon; component: ComponentType<{ context: RightPanelContext }>; order?: number }
export const rightPanelTabs = createRegistry<RightPanelTab>("right-panel-tabs", (a, b) => (a.order ?? 100) - (b.order ?? 100));
export const registerRightPanelTab = (tab: RightPanelTab) => rightPanelTabs.register(tab);

// ── Status bar segments (R11) ───────────────────────────────────────────────
export interface StatusSegment extends Flagged { id: string; side: "left" | "right"; order?: number; component: ComponentType }
export const statusSegments = createRegistry<StatusSegment>("status-segments", (a, b) => (a.order ?? 100) - (b.order ?? 100));
export const registerStatusSegment = (segment: StatusSegment) => statusSegments.register(segment);

// ── Commands: palette, shortcut sheet and Shortcuts settings (R28, R29) ────
export interface StudioCommand extends Flagged {
  id: string;
  title: string;
  group: string;
  shortcut?: string;
  icon?: LucideIcon;
  keywords?: readonly string[];
  /** Shown as palette row context ("matrix-os · Main computer"). */
  context?: string;
  run: () => void;
}
export const studioCommands = createRegistry<StudioCommand>("commands");
export const registerStudioCommand = (command: StudioCommand) => studioCommands.register(command);

// ── Create actions: the New… menu (R39) ─────────────────────────────────────
export interface CreateAction extends Flagged { id: string; label: string; icon: LucideIcon; run: () => void; order?: number }
export const createActions = createRegistry<CreateAction>("create-actions", (a, b) => (a.order ?? 100) - (b.order ?? 100));
export const registerCreateAction = (action: CreateAction) => createActions.register(action);

// ── Sidebar row menus (L10.6 order) ─────────────────────────────────────────
export const ROW_MENU_GROUPS = ["open", "place", "share", "edit", "destructive"] as const;
export type RowMenuGroup = (typeof ROW_MENU_GROUPS)[number];
export type SidebarRowKind = "computer" | "project" | "workspace" | "session" | "chat" | "app" | "rabbit" | "brain" | "team";

export interface RowMenuContext { rowKind: SidebarRowKind; id: string; computerId?: string; projectId?: string; ref?: StudioTabRef }

export interface SidebarRowMenuItem extends Flagged {
  id: string;
  rowKinds: readonly SidebarRowKind[];
  group: RowMenuGroup;
  label: string;
  icon?: LucideIcon;
  shortcut?: string;
  /** Hide for some rows (e.g. archive on a project without a server). */
  when?: (ctx: RowMenuContext) => boolean;
  run: (ctx: RowMenuContext) => void;
}
export const sidebarRowMenus = createRegistry<SidebarRowMenuItem>("row-menus");
export const registerSidebarRowMenu = (item: SidebarRowMenuItem) => sidebarRowMenus.register(item);

// ── Pane menu (terminal pane header ⋯, WS-1) ────────────────────────────────
export interface PaneMenuItem extends Flagged { id: string; label: string; group: RowMenuGroup; run: (ref: StudioTabRef) => void }
export const paneMenuItems = createRegistry<PaneMenuItem>("pane-menu");
export const registerPaneMenuItem = (item: PaneMenuItem) => paneMenuItems.register(item);

// ── Shell banners (one gateway-unreachable banner, engine migration; R19) ──
export interface ShellBanner extends Flagged { id: string; priority: number; useVisible: () => boolean; component: ComponentType }
export const shellBanners = createRegistry<ShellBanner>("shell-banners", (a, b) => b.priority - a.priority);
export const registerShellBanner = (banner: ShellBanner) => shellBanners.register(banner);

// ── First-run steps (R31-R38) ────────────────────────────────────────────────
export interface FirstRunStep extends Flagged { id: string; order: number; component: ComponentType }
export const firstRunSteps = createRegistry<FirstRunStep>("first-run-steps", (a, b) => a.order - b.order);
export const registerFirstRunStep = (step: FirstRunStep) => firstRunSteps.register(step);

// ── Settings → Computers columns (R23; WS-1 "Link" column) ─────────────────
export interface ComputersColumn extends Flagged { id: string; header: string; render: (computerId: string) => ReactNode }
export const computersColumns = createRegistry<ComputersColumn>("computers-columns");
export const registerComputersColumn = (column: ComputersColumn) => computersColumns.register(column);

/** Hidden, never disabled: drops entries whose owner flag is off. */
export function visibleEntries<T extends Flagged>(entries: readonly T[], isFlagOn: (flag: string) => boolean): T[] {
  return entries.filter((entry) => !entry.flag || isFlagOn(entry.flag));
}

export interface RowMenuSection { group: RowMenuGroup; items: SidebarRowMenuItem[] }

/** Builds a row menu in L10.6 order: open, place, share, edit, then destructive below a line. */
export function buildRowMenu(ctx: RowMenuContext, entries: readonly SidebarRowMenuItem[], isFlagOn: (flag: string) => boolean): RowMenuSection[] {
  const items = visibleEntries(entries, isFlagOn).filter((item) => item.rowKinds.includes(ctx.rowKind) && (!item.when || item.when(ctx)));
  return ROW_MENU_GROUPS.map((group) => ({ group, items: items.filter((item) => item.group === group) })).filter((section) => section.items.length > 0);
}
