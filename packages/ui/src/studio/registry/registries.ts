import type { ComponentType, ReactElement, ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import { isStudioBuiltinPath, type StudioTabRef, type StudioTabKind } from "@matrix-os/contracts/studio";
import { createRegistry } from "./create-registry.js";
import { setStudioMode, type StudioMode } from "../shell/studio-mode.js";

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
  /** Offered under "Not pinned" in Customize the rail until the owner pins it (D66). */
  defaultHidden?: boolean;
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
  /**
   * `"simple"`: shown only in Simple mode (Figma section 52), in place of the Computers pane for the Studio rail,
   * with the shell's "Simple mode · Switch to Studio" footer. Omitted: shown in Studio mode, as before.
   */
  mode?: StudioMode;
}
export const sidebarPanes = createRegistry<SidebarPane>("sidebar-panes");
/** Registering a Simple pane also offers "Switch to Simple mode" in the palette, for as long as it is registered. */
export const registerSidebarPane = (pane: SidebarPane) => {
  const unregister = sidebarPanes.register(pane);
  if (pane.mode !== "simple") return unregister;
  const unregisterCommand = studioCommands.register({
    id: `studio.mode.simple.${pane.id}`, title: "Switch to Simple mode", group: "View", flag: pane.flag,
    keywords: ["simple", "mode", "non-technical"], run: () => setStudioMode("simple"),
  });
  return () => { unregisterCommand(); unregister(); };
};

// ── Tab surfaces (R25) ───────────────────────────────────────────────────────
/** `tabRef` (not `ref`, which React reserves) is the tab's validated StudioTabRef. */
export interface TabSurfaceProps {
  tabId: string;
  tabRef: StudioTabRef;
  active: boolean;
  /** A `page` surface's "Back to app" (Figma 4.3): returns to the tab shown before the page. Unset otherwise. */
  onBack?: () => void;
}
export interface TabSurface extends Flagged {
  /** One surface per tab kind, or a kind + builtin path ("builtin:__terminal__"). */
  id: string;
  kind: StudioTabKind;
  path?: string;
  /** Default tab title and icon (Electron's SurfaceIcon reads the icon). */
  title?: string;
  icon?: LucideIcon;
  component: ComponentType<TabSurfaceProps>;
  /** D68: the rail this tab belongs to; activating the tab selects it (Discover → "team"). */
  railId?: string;
  /** D68: a scope chip on the tab ("Company"); null or empty shows none. Presentation only. */
  scopeLabel?: (ref: StudioTabRef) => string | null;
  /**
   * A full page (Figma 4.3 Agents, like Settings): while its tab is active the host hides the computer
   * sidebar and the tab strip, keeps the rail and status bar, and passes `onBack` ("Back to app").
   */
  page?: boolean;
  /**
   * The project this tab belongs to (a project slug or id on the tab's computer), for the right panel's Files and
   * Search when the tab itself carries none (fid-files-office 3h.1: a file's diff tab). Null when unknown.
   */
  projectFor?: (ref: StudioTabRef) => string | null;
}

/** The project a tab's registered surface declares for `ref`; null when it has none, or its lookup throws. */
export function surfaceProjectFor(ref: StudioTabRef | null, list = tabSurfaces.list()): string | null {
  const surface = ref ? resolveTabSurface(ref, list) : null;
  if (!surface?.projectFor || !ref) return null;
  try {
    return surface.projectFor(ref) || null;
  } catch (error: unknown) {
    console.warn("[studio] tab surface project lookup failed:", surface.id, error instanceof Error ? error.name : "UnknownError");
    return null;
  }
}

/** The D68 metadata of the surface that renders `ref`. */
export function tabSurfaceMeta(ref: StudioTabRef | null, list = tabSurfaces.list()): { railId: string | null; scope: string | null; icon: LucideIcon | null; page: boolean } {
  const surface = ref ? resolveTabSurface(ref, list) : null;
  if (!surface || !ref) return { railId: null, scope: null, icon: null, page: false };
  const scope = surface.scopeLabel?.(ref) ?? null;
  // The tab shows its surface's own icon (Figma 3b.1/4.3), else its home rail item's.
  const icon = surface.icon ?? (surface.railId ? railItems.get(surface.railId)?.icon : undefined) ?? null;
  return { railId: surface.railId ?? null, scope: scope && scope.trim() ? scope.trim().slice(0, 32) : null, icon, page: surface.page === true };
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
  /** The project's folder as its computer records it (absolute on a gateway computer): Source control, terminal cwd. */
  projectPath: string | null;
  /** The active tab's project on that computer; Files/Search resolve their home-relative root from it (files-location). */
  project?: { id: string | null; slug: string } | null;
  activeTab: StudioTabRef | null;
  openFile(path: string, at?: { line: number; column?: number }): void;
}
export interface RightPanelTab extends Flagged { id: string; label: string; icon: LucideIcon; component: ComponentType<{ context: RightPanelContext }>; order?: number; /** A hook: the number shown after the label (Figma 83.7 "Changes 3"); null hides it. */ useCount?: (context: RightPanelContext) => number | null }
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
  /**
   * `"surface"`: the focused surface binds `shortcut` itself (a Chat composer key such as Esc or ⌘⇧M). The sheet lists
   * it, but the shell's chord dispatch never runs it, so the key stays with whatever surface has focus.
   */
  keyBinding?: "surface";
  /** Listed by the shortcut sheet and Settings → Shortcuts only, never the palette: a typed trigger ("@") runs nothing. */
  sheetOnly?: boolean;
  run: () => void;
}
export const studioCommands = createRegistry<StudioCommand>("commands");
export const registerStudioCommand = (command: StudioCommand) => studioCommands.register(command);

// ── Create actions: the New… menu (R39) ─────────────────────────────────────
/**
 * `group` places it in Figma L7.1's sections: "start" (after the host's New chat and New terminal: New agent session),
 * "create" (project, rabbit, app; the default) or "file" (doc, sheet, schedule, folder).
 */
export interface CreateAction extends Flagged {
  id: string; label: string; icon: LucideIcon; run: () => void; order?: number; group?: "start" | "create" | "file";
  /** The key the owner binds (a StudioCommand with the same key runs it), shown in the New… menu per platform. */
  shortcut?: string;
}
export const createActions = createRegistry<CreateAction>("create-actions", (a, b) => (a.order ?? 100) - (b.order ?? 100));
export const registerCreateAction = (action: CreateAction) => createActions.register(action);

// ── Sidebar row menus (L10.6 order) ─────────────────────────────────────────
export const ROW_MENU_GROUPS = ["open", "place", "share", "edit", "destructive"] as const;
export type RowMenuGroup = (typeof ROW_MENU_GROUPS)[number];
export type SidebarRowKind = "computer" | "project" | "workspace" | "session" | "chat" | "app" | "rabbit" | "brain" | "team" | "folder";

export interface RowMenuContext {
  incarnation?: string;
  rowKind: SidebarRowKind;
  id: string;
  computerId?: string;
  projectId?: string;
  ref?: StudioTabRef;
  /** Folder rows (a project or folder group header): the home-relative folder it stands for, on that computer. */
  folder?: { computerId: string; path: string };
  /** Chat rows: the chat is in the sidebar's Pinned section (Pin vs Unpin). */
  pinned?: boolean;
}

/** One entry of a row submenu, e.g. a project under "Move to project ›" (L10.1). */
export interface SidebarRowMenuChild {
  id: string;
  label: string;
  icon?: LucideIcon;
  disabled?: boolean;
  run: (ctx: RowMenuContext) => void;
}

/** A submenu shows at most this many children. */
export const ROW_MENU_MAX_CHILDREN = 50;

interface SidebarRowMenuItemBase extends Flagged {
  id: string;
  rowKinds: readonly SidebarRowKind[];
  /** More owner flags that must ALL be on, beside `flag` (ENG-767 Share…: team sharing and folder share). */
  flags?: readonly string[];
  group: RowMenuGroup;
  label: string;
  icon?: LucideIcon;
  /** The key hint the menu shows, through `formatShortcut` ("Enter" → ↵ on macOS). */
  shortcut?: string;
  /**
   * Keys that run this entry while its menu is open (L10.1 Delete: ⌫), matched with `matchesShortcut`. Enter needs
   * none: it runs the focused entry.
   */
  keys?: readonly string[];
  /** Hide for some rows (e.g. archive on a project without a server). */
  when?: (ctx: RowMenuContext) => boolean;
  /** Shown but greyed for some rows (e.g. busy). */
  disabled?: (ctx: RowMenuContext) => boolean;
  /**
   * Asynchronous visibility (WS-4 L10.2 copy-resume): asked once each time the menu opens, with the row's context and
   * a signal aborted when the menu closes or the row changes. Hidden while pending, on false and on error; the next open
   * asks again. `run` re-reads whatever it needs; nothing from the answer is kept.
   */
  resolve?: (ctx: RowMenuContext, signal: AbortSignal) => Promise<boolean>;
  /** Red. Omitted: red when the group is "destructive" (Archive sets false; Delete true). */
  destructive?: boolean;
  /** Within its group, lower first; equal orders keep registration order. Default 100. */
  order?: number;
}

/** A row menu entry: an action (`run`), or a submenu (`children`, computed when the menu opens). */
export type SidebarRowMenuItem = SidebarRowMenuItemBase & (
  | { run: (ctx: RowMenuContext) => void; children?: undefined }
  | { children: (ctx: RowMenuContext) => readonly SidebarRowMenuChild[]; run?: undefined }
);
export const sidebarRowMenus = createRegistry<SidebarRowMenuItem>("row-menus");
export const registerSidebarRowMenu = (item: SidebarRowMenuItem) => sidebarRowMenus.register(item);

// ── Pane menu (terminal pane header ⋯, WS-1) ────────────────────────────────
export interface PaneMenuItem extends Flagged { id: string; label: string; group: RowMenuGroup; run: (ref: StudioTabRef) => void }
export const paneMenuItems = createRegistry<PaneMenuItem>("pane-menu");
export const registerPaneMenuItem = (item: PaneMenuItem) => paneMenuItems.register(item);

// ── Shell banners (one gateway-unreachable banner, engine migration; R19) ──
/**
 * A signed-in Studio banner (R12). Either `useVisible` (eligibility) plus a `component`, or, for a banner whose
 * eligibility and view share owner state (WS-16 81.4/81.5/81.8), one `useContent` hook that returns the element to
 * show or null. The outlet calls it only when the priority chain reaches the banner; null hands over to the next.
 */
export type ShellBanner = Flagged & { id: string; priority: number } & (
  | { useVisible: () => boolean; component: ComponentType; useContent?: never }
  | { useContent: () => ReactElement | null; useVisible?: never; component?: never }
);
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

const EMPTY_RESOLVED: ReadonlySet<string> = new Set();

/** The entries that apply to this row (flag, row kind, `when`), before any `resolve` answer. */
export function rowMenuCandidates(ctx: RowMenuContext, entries: readonly SidebarRowMenuItem[], isFlagOn: (flag: string) => boolean): SidebarRowMenuItem[] {
  return visibleEntries(entries, isFlagOn).filter((item) => item.rowKinds.includes(ctx.rowKind) && (!item.flags || item.flags.every(isFlagOn)) && (!item.when || item.when(ctx)));
}

/** Builds a row menu in L10.6 order: open, place, share, edit, then destructive below a line. */
export function buildRowMenu(
  ctx: RowMenuContext, entries: readonly SidebarRowMenuItem[], isFlagOn: (flag: string) => boolean,
  /** Ids of `resolve` items that answered true for this open; any other `resolve` item is hidden. */
  resolved: ReadonlySet<string> = EMPTY_RESOLVED,
): RowMenuSection[] {
  const items = rowMenuCandidates(ctx, entries, isFlagOn).filter((item) => !item.resolve || resolved.has(item.id));
  // Array sort is stable, so equal orders keep registration order.
  return ROW_MENU_GROUPS.map((group) => ({ group, items: items.filter((item) => item.group === group).sort((a, b) => (a.order ?? 100) - (b.order ?? 100)) }))
    .filter((section) => section.items.length > 0);
}
