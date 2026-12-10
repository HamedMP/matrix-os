// Tab workspace: terminals, tasks, projects, and agent threads open as tabs that
// stay mounted (cached) while inactive, so switching never tears down a running
// terminal or loses editor state. Identity-keyed openTab() focuses an existing
// tab; openTabInstance() is the explicit user gesture for a separate top-level
// app tab with independent mounted UI state.
import { create } from "zustand";
import { leaves } from "@matrix-os/ui/terminal-pane-tree";
import { useStudioPaneTrees } from "./studio/studio-pane-trees";
import type { CollaborativeAppDirectoryItem } from "@matrix-os/contracts";
import { studioTabKey, type StudioTabRef } from "@matrix-os/contracts/studio";
import { LOCAL_TERMINAL_SESSION_PREFIX } from "../../../shared/local-terminals";

export type TabKind =
  | "home"
  | "browser"
  | "work"
  | "chat"
  | "projects"
  | "project"
  | "task"
  | "terminal"
  | "terminals"
  | "files"
  | "editor"
  | "vscode"
  | "notes"
  | "apps"
  | "app"
  | "settings"
  | "shared"
  // A surface registered through @matrix-os/ui/studio registerTabSurface (built-ins, WS-6/7/11 pages).
  | "studio";

export type WorkRoute = "chat" | "projects" | "project";

export interface Tab {
  id: string;
  kind: TabKind;
  title: string;
  icon?: string;
  // Identity payload — at most one tab per (kind + key).
  projectSlug?: string;
  chatId?: string;
  chatTitle?: string;
  sharedScopeId?: string;
  chatView?: "index" | "draft" | "conversation";
  workRoute?: WorkRoute;
  taskId?: string;
  sessionName?: string;
  slug?: string;
  appIdentity?: string;
  sharedAppTarget?: CollaborativeAppDirectoryItem;
  /** Set for kind "studio": the registered surface's tab ref. */
  studioRef?: StudioTabRef;
  closable: boolean;
}

export function isWorkRoute(tab: Tab | undefined, route: WorkRoute): boolean {
  if (!tab) return false;
  if (tab.kind === "work") return tab.workRoute === route;
  return tab.kind === route;
}

export interface TerminalSessionRequest {
  sessionName: string | null;
  requestId: number;
}

export const FILES_WORKSPACE_TAB_SPEC = {
  kind: "files" as const,
  title: "Files",
  slug: "files",
  closable: false,
};

const MAX_TABS = 24;

function identityKey(
  spec: Pick<Tab, "kind" | "projectSlug" | "taskId" | "sessionName" | "slug" | "appIdentity" | "sharedAppTarget" | "studioRef">,
): string {
  if (spec.kind === "work") return "work";
  if (spec.kind === "studio") return `studio|${spec.studioRef ? studioTabKey(spec.studioRef) : ""}`;
  return [
    spec.kind,
    spec.projectSlug ?? "",
    spec.taskId ?? "",
    spec.sessionName ?? "",
    spec.slug ?? "",
    spec.kind === "app" ? spec.sharedAppTarget?.scopeId ?? spec.appIdentity ?? spec.slug ?? "" : "",
  ].join("|");
}

type TabSpec = Omit<Tab, "id" | "closable"> & { closable?: boolean };

function isWorkRouteKind(kind: TabKind): kind is "work" | "chat" | "projects" | "project" {
  return kind === "work" || kind === "chat" || kind === "projects" || kind === "project";
}

function normalizeWorkTabSpec(spec: TabSpec): TabSpec {
  if (!isWorkRouteKind(spec.kind)) return spec;
  const workRoute: WorkRoute = spec.kind === "work" ? spec.workRoute ?? "chat" : spec.kind;
  const chatTitle = workRoute !== "projects" && (spec.chatId || spec.sharedScopeId)
    ? spec.chatTitle ?? (spec.kind === "chat" ? spec.title : undefined)
    : undefined;
  return {
    ...spec,
    kind: "work",
    title: "Chat",
    closable: false,
    workRoute,
    chatTitle,
    ...(workRoute === "project" ? {} : { projectSlug: undefined }),
    ...(workRoute === "projects" ? { chatId: undefined, chatView: undefined } : {}),
  };
}

function normalizeRestoredTabs(tabs: Tab[], activeTabId: string | null) {
  const legacyWorkTabs = tabs.filter((tab) => (
    isWorkRouteKind(tab.kind) && !(tab.kind === "chat" && tab.closable)
  ));
  if (legacyWorkTabs.length === 0) return null;
  const retained = legacyWorkTabs.find((tab) => tab.id === activeTabId) ?? legacyWorkTabs.at(-1)!;
  if (
    legacyWorkTabs.length === 1
    && retained.kind === "work"
    && (retained.title === "Work" || retained.title === "Chat")
    && retained.closable === false
    && retained.workRoute !== undefined
  ) return null;
  const normalizedTab: Tab = {
    ...normalizeWorkTabSpec(retained),
    id: retained.id,
    closable: false,
  };
  const removedIds = new Set(legacyWorkTabs.map((tab) => tab.id));
  const nextTabs = tabs.flatMap((tab) => {
    if (!removedIds.has(tab.id)) return [tab];
    return tab.id === retained.id ? [normalizedTab] : [];
  });
  return { nextTabs, retainedId: retained.id, removedIds };
}

interface TabsState {
  tabs: Tab[];
  activeTabId: string | null;
  navigationScope: string | null;
  terminalSessionRequest: TerminalSessionRequest | null;
  terminalSessionRequestSequence: number;
  openTab(spec: Omit<Tab, "id" | "closable"> & { closable?: boolean }): string;
  openTabInstance(spec: Omit<Tab, "id" | "closable"> & { closable?: boolean }): string;
  /**
   * Like openTab, but never changes the active tab: a tab that finished opening after the user moved on (a
   * terminal that took seconds to start) appears behind their choice in one update. An identical open tab is
   * returned as is.
   */
  openTabInBackground(spec: Omit<Tab, "id" | "closable"> & { closable?: boolean }): string;
  normalizeLegacyTabs(): void;
  updateChatRoute(
    id: string,
    route: { chatId?: string; chatView: "index" | "draft" | "conversation"; title: string },
  ): void;
  updateChatTitle(chatId: string, title: string): void;
  clearActiveTab(id: string): void;
  closeTab(id: string): void;
  closeProjectTabs(projectSlug: string): void;
  focusTab(id: string): void;
  ensureNavigationScope(scope: string): void;
  reconcileTerminalSessions(liveSessionNames: string[]): void;
  requestTerminalSession(sessionName: string): void;
  requestTerminalOverview(): void;
  consumeTerminalSessionRequest(requestId: number): void;
  renameTab(id: string, title: string): void;
  /**
   * Replaces a studio tab's ref in place (ENG-767: a newer shared generation, a bound terminal incarnation). Only a ref
   * with the same tab key: the tab stays the same surface instance. Anything else is ignored.
   */
  replaceStudioRef(id: string, ref: StudioTabRef): void;
}

function appendNewTab(state: TabsState, tab: Tab): Partial<TabsState> {
  let tabs = [...state.tabs, tab];
  if (tabs.length > MAX_TABS) {
    const victim = tabs.find((candidate) => (
      candidate.closable && candidate.id !== tab.id && candidate.id !== state.activeTabId
    ));
    if (victim) tabs = tabs.filter((candidate) => candidate.id !== victim.id);
  }
  return {
    tabs,
    activeTabId: tab.id,
  };
}

let counter = 0;

export const useTabs = create<TabsState>()((set, get) => ({
  tabs: [],
  activeTabId: null,
  navigationScope: null,
  terminalSessionRequest: null,
  terminalSessionRequestSequence: 0,

  openTab: (spec) => {
    get().normalizeLegacyTabs();
    const normalizedSpec = normalizeWorkTabSpec(spec);
    const key = identityKey(normalizedSpec);
    const existing = get().tabs.find((t) => identityKey(t) === key);
    if (existing) {
      set((state) => {
        const routeOwnsChatSelection = normalizedSpec.kind === "work"
          || normalizedSpec.kind === "chat"
          || normalizedSpec.kind === "project";
        const nextChatId = routeOwnsChatSelection || normalizedSpec.chatId !== undefined
          ? normalizedSpec.chatId
          : existing.chatId;
        const nextChatView = normalizedSpec.kind === "work"
          ? normalizedSpec.workRoute === "chat"
            ? normalizedSpec.chatView ?? (nextChatId ? "conversation" : "index")
            : normalizedSpec.chatView
          : existing.chatView;
        const nextSharedScopeId = routeOwnsChatSelection
          ? normalizedSpec.sharedScopeId
          : existing.sharedScopeId;
        const nextChatTitle = nextChatId || nextSharedScopeId ? normalizedSpec.chatTitle : undefined;
        const nextIcon = normalizedSpec.icon ?? existing.icon;
        const tabs = existing.title === normalizedSpec.title
          && existing.icon === nextIcon
          && existing.chatId === nextChatId
          && existing.chatTitle === nextChatTitle
          && existing.chatView === nextChatView
          && existing.sharedScopeId === nextSharedScopeId
          && existing.projectSlug === normalizedSpec.projectSlug
          && existing.workRoute === normalizedSpec.workRoute
          && existing.sharedAppTarget?.buildId === normalizedSpec.sharedAppTarget?.buildId
          && existing.sharedAppTarget?.shareRevision === normalizedSpec.sharedAppTarget?.shareRevision
          ? state.tabs
          : state.tabs.map((tab) => tab.id === existing.id
            ? {
                ...tab,
                title: normalizedSpec.title,
                icon: nextIcon,
                projectSlug: normalizedSpec.projectSlug,
                chatId: nextChatId,
                chatTitle: nextChatTitle,
                chatView: nextChatView,
                sharedScopeId: nextSharedScopeId,
                workRoute: normalizedSpec.workRoute,
                sharedAppTarget: normalizedSpec.sharedAppTarget,
              }
            : tab);
        return {
          tabs,
          activeTabId: existing.id,
        };
      });
      return existing.id;
    }
    counter += 1;
    const id = `tab-${counter}`;
    const tab: Tab = { ...normalizedSpec, id, closable: normalizedSpec.closable ?? true };
    set((state) => appendNewTab(state, tab));
    return id;
  },

  openTabInstance: (spec) => {
    counter += 1;
    const id = `tab-${counter}`;
    const tab: Tab = { ...spec, id, closable: spec.closable ?? true };
    set((state) => appendNewTab(state, tab));
    return id;
  },

  openTabInBackground: (spec) => {
    get().normalizeLegacyTabs();
    const normalizedSpec = normalizeWorkTabSpec(spec);
    const key = identityKey(normalizedSpec);
    const existing = get().tabs.find((t) => identityKey(t) === key);
    if (existing) return existing.id;
    counter += 1;
    const id = `tab-${counter}`;
    const tab: Tab = { ...normalizedSpec, id, closable: normalizedSpec.closable ?? true };
    set((state) => ({ ...appendNewTab(state, tab), activeTabId: state.activeTabId }));
    return id;
  },

  normalizeLegacyTabs: () => set((state) => {
    const normalized = normalizeRestoredTabs(state.tabs, state.activeTabId);
    if (!normalized) return state;
    const activeTabId = normalized.removedIds.has(state.activeTabId ?? "")
      ? normalized.retainedId
      : state.activeTabId;
    return {
      tabs: normalized.nextTabs,
      activeTabId,
    };
  }),

  updateChatRoute: (id, route) => set((state) => ({
    tabs: state.tabs.map((tab) => tab.id === id && (tab.kind === "chat" || (tab.kind === "work" && tab.workRoute === "chat"))
      ? {
          ...tab,
          title: tab.kind === "work" ? "Chat" : route.title,
          chatId: route.chatId,
          chatTitle: tab.kind === "work" && route.chatId ? route.title : undefined,
          chatView: route.chatView,
          sharedScopeId: undefined,
        }
      : tab),
  })),

  updateChatTitle: (chatId, title) => set((state) => ({
    tabs: state.tabs.map((tab) => tab.chatId === chatId
      ? {
          ...tab,
          chatTitle: title,
          ...(tab.kind === "chat" ? { title } : {}),
        }
      : tab),
  })),

  clearActiveTab: (id) => set((state) => (
    state.activeTabId === id ? { activeTabId: null } : state
  )),

  closeTab: (id) =>
    set((state) => {
      const idx = state.tabs.findIndex((t) => t.id === id);
      if (idx === -1) return state;
      if (!state.tabs[idx]!.closable) return state;
      const tabs = state.tabs.filter((t) => t.id !== id);
      let activeTabId = state.activeTabId;
      if (activeTabId === id) {
        // Focus the left neighbour; if the closed tab was first, prefer the new first.
        const next = tabs[idx - 1] ?? tabs[idx] ?? tabs[tabs.length - 1] ?? null;
        activeTabId = next?.id ?? null;
      }
      return { tabs, activeTabId };
    }),

  closeProjectTabs: (projectSlug) =>
    set((state) => {
      const projectTabs = state.tabs.filter((tab) => tab.projectSlug === projectSlug);
      if (projectTabs.length === 0) return state;
      const retainedWorkId = projectTabs.find((tab) => tab.kind === "work")?.id;
      const tabs = state.tabs.flatMap((tab) => {
        if (tab.projectSlug !== projectSlug) return [tab];
        if (tab.id !== retainedWorkId) return [];
        return [{
          ...tab,
          title: "Chat",
          workRoute: "chat" as const,
          projectSlug: undefined,
          chatId: undefined,
          chatTitle: undefined,
          chatView: "draft" as const,
          closable: false,
        }];
      });
      const home = tabs.find((tab) => tab.kind === "home");
      const activeTabId = state.activeTabId === retainedWorkId
        ? retainedWorkId
        : home?.id ?? tabs[0]?.id ?? null;
      return { tabs, activeTabId };
    }),

  focusTab: (id) => set((state) => {
    const tab = state.tabs.find((candidate) => candidate.id === id);
    if (!tab) return state;
    return {
      activeTabId: id,
    };
  }),

  ensureNavigationScope: (scope) => set((state) => {
    if (state.navigationScope === scope) return state;
    return {
      navigationScope: scope,
      terminalSessionRequest: null,
      terminalSessionRequestSequence: 0,
    };
  }),

  reconcileTerminalSessions: (liveSessionNames) => set((state) => {
    const liveNames = new Set(liveSessionNames);
    // The device core owns both local and SSH sessions. The gateway lists neither.
    const missingFromGateway = (name?: string) =>
      !name || (!name.startsWith(LOCAL_TERMINAL_SESSION_PREFIX) && !liveNames.has(name));
    const removedIds: Record<string, true> = {};
    for (const tab of state.tabs) {
      if (tab.kind === "terminal" && !tab.sharedScopeId && missingFromGateway(tab.sessionName)) {
        // The gateway can observe a confirmed End before its reply reaches the pane.
        const tree = useStudioPaneTrees.getState().trees[tab.id];
        if (tree && tree.origin === tab.sessionName && leaves(tree.tab.root).some((leaf) => !missingFromGateway(leaf.terminal))) continue;
        removedIds[tab.id] = true;
      }
    }

    const hasRemovedTabs = Object.keys(removedIds).length > 0;
    const tabs = hasRemovedTabs
      ? state.tabs.filter((tab) => !removedIds[tab.id])
      : state.tabs;
    let activeTabId = state.activeTabId;
    if (activeTabId && removedIds[activeTabId]) {
      const activeIndex = state.tabs.findIndex((tab) => tab.id === activeTabId);
      const left = state.tabs
        .slice(0, Math.max(0, activeIndex))
        .reverse()
        .find((tab) => !removedIds[tab.id]);
      const right = state.tabs
        .slice(Math.max(0, activeIndex + 1))
        .find((tab) => !removedIds[tab.id]);
      activeTabId = left?.id ?? right?.id ?? null;
    }

    const terminalSessionRequest = state.terminalSessionRequest
      && state.terminalSessionRequest.sessionName !== null
      && missingFromGateway(state.terminalSessionRequest.sessionName)
      ? null
      : state.terminalSessionRequest;
    if (!hasRemovedTabs && terminalSessionRequest === state.terminalSessionRequest) {
      return state;
    }

    return {
      tabs,
      activeTabId,
      terminalSessionRequest,
    };
  }),

  requestTerminalSession: (sessionName) => set((state) => {
    const requestId = state.terminalSessionRequestSequence + 1;
    return {
      terminalSessionRequest: { sessionName, requestId },
      terminalSessionRequestSequence: requestId,
    };
  }),

  requestTerminalOverview: () => set((state) => {
    const requestId = state.terminalSessionRequestSequence + 1;
    return {
      terminalSessionRequest: { sessionName: null, requestId },
      terminalSessionRequestSequence: requestId,
    };
  }),

  consumeTerminalSessionRequest: (requestId) => set((state) => (
    state.terminalSessionRequest?.requestId === requestId
      ? { terminalSessionRequest: null }
      : state
  )),

  renameTab: (id, title) =>
    set((state) => ({ tabs: state.tabs.map((t) => (t.id === id ? { ...t, title } : t)) })),

  replaceStudioRef: (id, ref) => set((state) => {
    const tab = state.tabs.find((t) => t.id === id);
    if (tab?.kind !== "studio" || !tab.studioRef || tab.studioRef === ref || studioTabKey(tab.studioRef) !== studioTabKey(ref)) return state;
    return { tabs: state.tabs.map((t) => (t.id === id ? { ...t, studioRef: ref } : t)) };
  }),
}));
