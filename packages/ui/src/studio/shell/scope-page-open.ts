import type { StudioSpacesController } from "./studio-spaces.js";
import { createContext, type ReactNode } from "react";
import { isHomeRelativeFolderPath, StudioComputerIdSchema, type StudioSpace, type StudioTabRef } from "@matrix-os/contracts/studio";
import { studioScopeToken } from "../model/scope-pages.js";
import type { SidebarModelConfig } from "../model/sidebar-config.js";
import type { SidebarRow, SidebarScope } from "../model/session-tree.js";
import { sidebarSpaceLabel, type SidebarSources } from "../model/sidebar-model.js";
import { isSidebarStatusShelf } from "../model/queue-model.js";
import { shelfLabel, type SidebarStatusShelf } from "../model/sidebar-shelves.js";
import { studioHost } from "../registry/studio-host.js";
import type { AttentionNotify } from "./attention-actions.js";
import type { SpacePageCreateActions } from "./StudioSpacePage.js";
import type { StudioSpaceProjectRepoResolver } from "./StudioSpaceSettingsControls.js";
import type { ScopeRowElement } from "./ScopePageRows.js";
import type { StudioAttention } from "./studio-attention.js";
import type { StudioInboxHost } from "./StudioInbox.js";

/** The Inbox's per-row action adapters; hosts hand their Inbox host, so page rows get the Inbox's exact actions. */
export type StudioScopeRowActionsSource = Pick<StudioInboxHost, "actionsFor" | "openExternal" | "approvals" | "terminalOps" | "notify">;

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
/**
 * Figma 97.6: a Status lens shelf's queue page (`params.shelf`, a shelf id). Its own path, not the Inbox with a tab: the
 * Inbox covers Needs you / Review / Snoozed / Settled, while every shelf (Working, Idle, Done too) has a queue, and 97.6
 * shows it as its own tab ("Needs you") beside the Inbox. Its rows and actions are the Inbox's.
 */
export const STUDIO_QUEUE_PAGE_PATH = "__queue__";

/** What a host hands the scope pages: the sidebar's own (attention-placed) sources and its row actions. */
export type StudioScopeSpaceIdentity = Pick<StudioSpace, "id" | "revision">;

/** One registration belongs to the mounted editor for the active page. */
export function createStudioScopeFolderEditor() {
  let editor: { token: string; show: () => void } | null = null;
  return {
    bind(token: string, show: () => void): () => void {
      const current = { token, show };
      editor = current;
      return () => { if (editor === current) editor = null; };
    },
    open(token: string): void {
      if (editor?.token === token) editor.show();
    },
  };
}

export interface StudioScopePageHost {
  bindInlineFolderEditor?: ReturnType<typeof createStudioScopeFolderEditor>["bind"];
  ownerSpacesController?: StudioSpacesController;
  resolveSpaceProjectRepo?: StudioSpaceProjectRepoResolver;
  sources: SidebarSources;
  /**
   * False until the host's sources have loaded (a reload, a late remote snapshot): a missing scope then shows a loading
   * state instead of "gone". Absent = ready.
   */
  ready?: boolean;
  ownerSpaceList?: { status: "loading" | "ready" | "unavailable"; retry: () => void };
  /** The owner's sidebar config (pins, idleShelfDays); defaults when absent. */
  config?: SidebarModelConfig;
  /** The host's sidebar row opener (settle-on-visit included). */
  onOpen: (row: SidebarRow) => void;
  /** The sidebar's row context menu wrapper. */
  wrapRow?: (row: SidebarRow, element: ScopeRowElement) => ReactNode;
  /** The live attention source; Snooze and Archive show only while it is live. */
  attention?: StudioAttention | null;
  notify?: AttentionNotify;
  /** Opens a folder's page (fid-team's folder page); without it, no project Open buttons. */
  openFolder?: (target: { computerId: string; path: string }, space?: StudioScopeSpaceIdentity) => void;
  canOpenFolder?: (target: { computerId: string; path: string }) => boolean;
  /** ENG-767: Share… for a project's folder (`studioFolderShareOpener(isFlagOn)`); absent hides it. */
  shareFolder?: (target: { computerId: string; path: string }) => void;
  /**
   * Starts a terminal on a computer, in `folder` (home-relative) when given: the space page passes its linked project's
   * root, so the terminal joins the space by its repo rule. Without it, no New terminal button.
   */
  newTerminal?: (target: { computerId: string; folder?: string }, space?: StudioScopeSpaceIdentity) => void;
  /** Which computers `newTerminal` can start on; all when absent. */
  canStartTerminal?: (computerId: string, folder?: string) => boolean;
  /** Inline actions authorized by the host for the exact space and current binding. */
  createActionsForSpace?: (spaceId: string) => SpacePageCreateActions;
  /** Opens a scope page the host's way (Electron also shows the tab); the pages' own space links use it. */
  openScope?: (scope: SidebarScope) => void;
  /**
   * The Inbox's row action adapters (Approve, Open logs, Restart, Reply, Open PR): a page row offers what its Inbox row
   * offers, built by the Inbox's own builders. Without it, rows offer Open (and attention actions) only.
   */
  rowActions?: StudioScopeRowActionsSource | null;
}

export const StudioScopePageContext = createContext<StudioScopePageHost | null>(null);

const tabComputerId = (computerId: string | undefined) => (computerId && StudioComputerIdSchema.safeParse(computerId).success ? computerId : "local");

/** The fallback tab title for a space id with no sources at hand (`proj:factory` → "factory"). */
const spaceTitle = (spaceId: string) => spaceId.split(":").at(-1) || "Space";

/** Opens (or focuses) a space's page through the bound Studio host. */
export function openStudioSpacePage({ spaceId, computerId, title }: { spaceId: string; computerId?: string; title?: string }): void {
  const pageComputerId = spaceId.startsWith("user:") ? "local" : tabComputerId(computerId);
  studioHost.host.openTab(
    { kind: "builtin", computerId: pageComputerId, path: STUDIO_SPACE_PAGE_PATH, params: { space: studioScopeToken(spaceId) } },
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

/** Opens (or focuses) a Status lens shelf's queue page (Figma 97.6), titled with the shelf's name. */
export function openStudioQueuePage(shelf: SidebarStatusShelf): void {
  studioHost.host.openTab({ kind: "builtin", computerId: "local", path: STUDIO_QUEUE_PAGE_PATH, params: { shelf } }, { title: shelfLabel(shelf) });
}

/** Whether a sidebar scope has a page here (the ↗ shows only then). Project and folder pages are fid-team's. */
export function canOpenStudioScope(scope: SidebarScope): boolean {
  return scope.kind === "space" || scope.kind === "computer" || (scope.kind === "status" && isSidebarStatusShelf(scope.id));
}

/** A group header's ↗ for a space, computer or status shelf, titled from the sidebar sources. Other kinds do nothing here. */
export function openStudioScope(scope: SidebarScope, sources?: SidebarSources): void {
  if (scope.kind === "status") {
    if (isSidebarStatusShelf(scope.id)) openStudioQueuePage(scope.id);
  } else if (scope.kind === "space") {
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
      if (scope.computerId && computer.id !== scope.computerId) continue;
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

/** The scope token a page tab carries (`space` / `computer` param), or null for any other ref. */
export function scopePageToken(ref: StudioTabRef | null | undefined, path: string, key: string): string | null {
  if (ref?.kind !== "builtin" || ref.path !== path) return null;
  const value = ref.params?.[key];
  return typeof value === "string" && value.length > 0 ? value : null;
}

/** Whether a tab ref is a shelf's queue page. */
export function isStudioQueuePageRef(ref: StudioTabRef | null | undefined): boolean {
  return ref?.kind === "builtin" && ref.path === STUDIO_QUEUE_PAGE_PATH;
}

/** Whether a tab ref is a scope page (a host's selected state). */
export function isStudioScopePageRef(ref: StudioTabRef | null | undefined): boolean {
  return ref?.kind === "builtin" && (ref.path === STUDIO_SPACE_PAGE_PATH || ref.path === STUDIO_COMPUTER_PAGE_PATH);
}
