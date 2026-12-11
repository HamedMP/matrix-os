import { terminalTabLaunchFields, isTerminalAgentId } from "@matrix-os/ui/terminal-launch";
import { create } from "zustand";
import { AppError, type AppErrorCategory } from "../../../shared/app-error";
import type { ApiClient } from "../lib/api";
import { terminalNameForFolder, type TerminalRef, type TerminalTabUiStatePatch } from "@matrix-os/contracts";
import { matchingTerminalSidebarFacts } from "@matrix-os/ui/terminal-agents";
import { TerminalCurrentFolderSchema, type TerminalCurrentFolder } from "@matrix-os/contracts/terminal-agent-status";
import { TerminalThemeIdSchema } from "@matrix-os/contracts/terminal-themes";
import { captureRuntimeGeneration, isCurrentRuntimeGeneration } from "./runtime-generation";
import { useTerminalAgentEvents } from "./terminal-agent-events";

export function shellSessionForeground(runtimeSlot: string, target: TerminalRef & { incarnation: string }) {
  const state = useTerminalAgentEvents.getState();
  return state.runtimeSlot === runtimeSlot ? matchingTerminalSidebarFacts(state, target)?.foreground : undefined;
}

export type ShellSessionPlacement = "active" | "background";
export type ShellVisualStatus = "running" | "waiting" | "finished" | "idle";

export interface ShellSessionSummary {
  incarnation?: string;
  name: string;
  workspaceId: string;
  tabId: string;
  revision: number;
  workspaceRevision: number;
  projectId?: string;
  cwd: string;
  currentFolder?: TerminalCurrentFolder | null;
  pinned?: boolean;
  themeOverrideId?: string | null;
  status?: "active" | "exited" | "degraded";
  placement?: ShellSessionPlacement;
  createdAt?: string;
  updatedAt?: string;
  attachedClients?: number;
  latestSeq?: number | null;
  lastSeenSeq?: number | null;
  unread?: boolean;
  visualStatus?: ShellVisualStatus;
  /** Live agent status from the terminal events stream; wins over `visualStatus`. Never persisted. */
  agentVisualStatus?: ShellVisualStatus;
  agent?: "claude" | "codex" | "hermes" | "opencode" | "pi";
  subtitle?: string;
  lastAction?: string;
  agentUpdatedAt?: string;
  model?: string;
  strength?: string;
  project?: string;
  repository?: string;
  branch?: string;
  pullRequest?: { number: number; url?: string };
  /** WS-1: the program's exit code once it ended; null = ended without one. */
  exitCode?: number | null;
  attachCommand?: string;
  tabs?: Array<{ idx: number; name?: string; focused?: boolean }>;
}

export type ShellUiStatePatch = Partial<Pick<ShellSessionSummary, "placement" | "lastSeenSeq" | "pinned" | "themeOverrideId">>;
export interface ShellSessionCreateOptions {
  inventoryRefresh?: "background";
  cmd?: string;
  managedAgent?: import("@matrix-os/ui/terminal-launch").TerminalAgentId;
  agent?: NonNullable<ShellSessionSummary["agent"]>;
}

interface ShellSessionsState {
  sessions: ShellSessionSummary[];
  loading: boolean;
  creating: boolean;
  error: AppErrorCategory | null;
  loadSequence: number;
  authoritativeRevision: number;
  load(api: ApiClient): Promise<ShellSessionSummary[] | null>;
  create(api: ApiClient, options?: ShellSessionCreateOptions): Promise<ShellSessionSummary | null>;
  adoptCreatedSession(name: string): void;
  deleteSession(api: ApiClient, name: string): Promise<boolean>;
  rename(api: ApiClient, name: string, nextName: string): Promise<boolean>;
  reorder(api: ApiClient, fromName: string, toName: string): Promise<boolean>;
  patchUiState(api: ApiClient, name: string, patch: ShellUiStatePatch, expectedIncarnation?: string): Promise<boolean>;
}

const DEFAULT_CWD = "projects";
const TERMINAL_REF_KEY_PATTERN = /^tws_[0-9a-f]{32}:tt_[0-9a-f]{32}$/;

export function isValidShellSessionName(name: string): boolean {
  return TERMINAL_REF_KEY_PATTERN.test(name);
}

// Provider handoff may only target a durable workspace/tab reference that an
// existing terminal list can resolve. Keep the named contract separate from
// display-name validation so callers cannot accidentally accept legacy names.
export function isExistingShellSessionName(name: string): boolean {
  return isValidShellSessionName(name);
}

export function isValidShellDisplayName(name: string): boolean {
  const trimmed = name.trim();
  return trimmed.length >= 1 && trimmed.length <= 120 && !/[\u0000-\u001f\u007f]/.test(trimmed);
}

function shellConnectCommand(shell: Pick<ShellSessionSummary, "projectId" | "tabId">): string {
  return `matrix shell connect --project ${shell.projectId ?? "main"} --tab ${shell.tabId}`;
}

/** A new terminal is named after its start folder, numbered past the display names this computer lists. */
function nextShellName(sessions: readonly ShellSessionSummary[]): string {
  return terminalNameForFolder(DEFAULT_CWD, sessions.flatMap((session) => (session.subtitle ? [session.subtitle] : [])));
}

function errorCategory(err: unknown): AppErrorCategory {
  return err instanceof AppError ? err.category : "server";
}

function asArray<T>(value: unknown): T[] {
  return Array.isArray(value) ? (value as T[]) : [];
}

function isSafeDisplayCwd(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 4096 || value.includes("\0")) return false;
  if (value === "" || value === "~") return true;
  if (value.startsWith("/") || value.startsWith("\\")) return false;
  return !value.split(/[\\/]/).some((segment) => segment === "..");
}

function asShellSession(value: unknown, workspace: { id: string; revision: number; projectId?: string }): ShellSessionSummary | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  if (typeof record.id !== "string" || !/^tt_[0-9a-f]{32}$/.test(record.id)
    || typeof record.name !== "string" || !isSafeDisplayCwd(record.cwd)) return null;
  const shell: ShellSessionSummary = {
    name: `${workspace.id}:${record.id}`,
    workspaceId: workspace.id,
    tabId: record.id,
    incarnation: typeof record.incarnation === "string" && /^ti_[a-f0-9]{32}$/.test(record.incarnation) ? record.incarnation : undefined,
    revision: typeof record.revision === "number" ? record.revision : 0,
    workspaceRevision: workspace.revision,
    ...(workspace.projectId ? { projectId: workspace.projectId } : {}),
    cwd: record.cwd,
    subtitle: record.name,
  };
  const folder = TerminalCurrentFolderSchema.nullable().safeParse(record.currentFolder);
  if (folder.success) shell.currentFolder = folder.data;
  const uiState = record.uiState && typeof record.uiState === "object"
    ? record.uiState as Record<string, unknown>
    : null;
  const agent = record.agent && typeof record.agent === "object"
    ? record.agent as Record<string, unknown>
    : null;
  if (typeof uiState?.pinned === "boolean") shell.pinned = uiState.pinned;
  const override = TerminalThemeIdSchema.safeParse(uiState?.themeOverrideId);
  if (override.success) shell.themeOverrideId = override.data;
  if (record.status === "starting" || record.status === "running" || record.status === "idle" || record.status === "active") {
    shell.status = "active";
  } else if (record.status === "failed" || record.status === "unavailable" || record.status === "degraded") {
    shell.status = "degraded";
  } else if (record.status === "exited") {
    shell.status = "exited";
  }
  if (Number.isSafeInteger(record.exitCode) || record.exitCode === null) shell.exitCode = record.exitCode as number | null;
  if (uiState?.placement === "active" || uiState?.placement === "background") shell.placement = uiState.placement;
  if (typeof record.createdAt === "string") shell.createdAt = record.createdAt;
  if (typeof record.updatedAt === "string") shell.updatedAt = record.updatedAt;
  if (typeof record.attachedClients === "number" && Number.isFinite(record.attachedClients)) shell.attachedClients = record.attachedClients;
  if (typeof record.latestSeq === "number" && Number.isFinite(record.latestSeq)) shell.latestSeq = record.latestSeq;
  else if (record.latestSeq === null) shell.latestSeq = null;
  if (typeof uiState?.lastSeenSeq === "number" && Number.isFinite(uiState.lastSeenSeq)) shell.lastSeenSeq = uiState.lastSeenSeq;
  else if (uiState?.lastSeenSeq === null) shell.lastSeenSeq = null;
  if (typeof record.unread === "boolean") shell.unread = record.unread;
  if (
    record.visualStatus === "running" ||
    record.visualStatus === "waiting" ||
    record.visualStatus === "finished" ||
    record.visualStatus === "idle"
  ) {
    shell.visualStatus = record.visualStatus;
  }
  shell.attachCommand = shellConnectCommand(shell);
  if (isTerminalAgentId(agent?.providerId)) {
    shell.agent = agent.providerId;
  }
  if (typeof record.subtitle === "string") shell.subtitle = record.subtitle;
  if (typeof record.lastAction === "string") shell.lastAction = record.lastAction;
  if (typeof record.agentUpdatedAt === "string") shell.agentUpdatedAt = record.agentUpdatedAt;
  if (typeof record.model === "string") shell.model = record.model;
  if (typeof record.strength === "string") shell.strength = record.strength;
  if (typeof record.project === "string") shell.project = record.project;
  if (typeof record.repository === "string") shell.repository = record.repository;
  if (typeof record.branch === "string") shell.branch = record.branch;
  if (record.pullRequest && typeof record.pullRequest === "object") {
    const pullRequest = record.pullRequest as Record<string, unknown>;
    if (Number.isSafeInteger(pullRequest.number) && (pullRequest.number as number) > 0) {
      shell.pullRequest = {
        number: pullRequest.number as number,
        ...(typeof pullRequest.url === "string" ? { url: pullRequest.url } : {}),
      };
    }
  }
  if (Array.isArray(record.tabs)) {
    const tabs: NonNullable<ShellSessionSummary["tabs"]> = [];
    for (const tab of record.tabs) {
      if (!tab || typeof tab !== "object") continue;
      const tabRecord = tab as Record<string, unknown>;
      if (!Number.isInteger(tabRecord.idx)) continue;
      tabs.push({
        idx: tabRecord.idx as number,
        ...(typeof tabRecord.name === "string" ? { name: tabRecord.name } : {}),
        ...(typeof tabRecord.focused === "boolean" ? { focused: tabRecord.focused } : {}),
      });
    }
    if (tabs.length > 0) shell.tabs = tabs;
  }
  return deriveUnread(shell);
}

function parseShellSessions(value: unknown): ShellSessionSummary[] {
  return asArray<Record<string, unknown>>(value).flatMap((entry) => {
    if (typeof entry.id !== "string" || !/^tws_[0-9a-f]{32}$/.test(entry.id) || !Array.isArray(entry.tabs)) return [];
    const workspace = {
      id: entry.id,
      revision: typeof entry.revision === "number" ? entry.revision : 0,
      ...(typeof entry.projectId === "string" ? { projectId: entry.projectId } : {}),
    };
    return entry.tabs.flatMap((tab) => {
      const shell = asShellSession(tab, workspace);
      return shell ? [shell] : [];
    });
  });
}

function deriveUnread(shell: ShellSessionSummary): ShellSessionSummary {
  if (shell.latestSeq === undefined || shell.latestSeq === null || shell.lastSeenSeq === undefined || shell.lastSeenSeq === null) {
    return shell;
  }
  return { ...shell, unread: shell.latestSeq > shell.lastSeenSeq };
}

function optimisticRename(shell: ShellSessionSummary, nextName: string): ShellSessionSummary {
  return {
    ...shell,
    subtitle: nextName,
  };
}

function originalDisplayName(sessions: ShellSessionSummary[], name: string): string | undefined {
  return sessions.find((session) => session.name === name)?.subtitle;
}

function applyUiPatch(shell: ShellSessionSummary, patch: ShellUiStatePatch): ShellSessionSummary {
  return deriveUnread({ ...shell, ...patch });
}

function moveSession(sessions: ShellSessionSummary[], fromName: string, toName: string): ShellSessionSummary[] | null {
  const fromIndex = sessions.findIndex((session) => session.name === fromName);
  const toIndex = sessions.findIndex((session) => session.name === toName);
  if (fromIndex < 0 || toIndex < 0 || fromIndex === toIndex) return null;
  const next = [...sessions];
  const [moved] = next.splice(fromIndex, 1);
  if (!moved) return null;
  next.splice(toIndex, 0, moved);
  return next;
}

function insertSessionAt(sessions: ShellSessionSummary[], session: ShellSessionSummary, index: number): ShellSessionSummary[] {
  if (sessions.some((entry) => entry.name === session.name)) return sessions;
  const next = [...sessions];
  next.splice(Math.max(0, Math.min(index, next.length)), 0, session);
  return next;
}

function rollbackRename(
  sessions: ShellSessionSummary[],
  original: ShellSessionSummary,
  originalIndex: number,
  optimisticName: string,
): ShellSessionSummary[] {
  if (sessions.some((session) => session.name === original.name)) return sessions;
  const optimisticIndex = sessions.findIndex((session) => session.name === optimisticName);
  if (optimisticIndex < 0) return insertSessionAt(sessions, original, originalIndex);
  return sessions.map((session, index) => (index === optimisticIndex ? original : session));
}

function rollbackOrder(current: ShellSessionSummary[], previousOrder: ShellSessionSummary[]): ShellSessionSummary[] {
  const restored = previousOrder.flatMap((session) => {
    const currentSession = current.find((entry) => entry.name === session.name);
    return currentSession ? [currentSession] : [];
  });
  const additions = current.filter((session) => !previousOrder.some((entry) => entry.name === session.name));
  return [...restored, ...additions];
}

function rollbackUiPatch(
  current: ShellSessionSummary[],
  name: string,
  previous: ShellSessionSummary,
  optimisticPatch: ShellUiStatePatch,
): ShellSessionSummary[] {
  return current.map((session) => {
    if (session.name !== name || session.incarnation !== previous.incarnation || session.revision !== previous.revision) return session;
    let restored: ShellSessionSummary = session;
    for (const key of Object.keys(optimisticPatch) as Array<keyof ShellUiStatePatch>) {
      if (Object.is(session[key], optimisticPatch[key])) {
        restored = { ...restored, [key]: previous[key] };
      }
    }
    return deriveUnread(restored);
  });
}

export async function readShellSessions(api: ApiClient): Promise<ShellSessionSummary[]> {
  const response = await api.get<{ workspaces: unknown }>("/api/terminal/workspaces?cwd=live");
  return parseShellSessions(response.workspaces);
}

export function requestShellSessionUiState(
  api: ApiClient,
  session: Pick<ShellSessionSummary, "workspaceId" | "tabId">,
  patch: TerminalTabUiStatePatch,
): Promise<{ tab?: unknown }> {
  return api.patch(`/api/terminal/workspaces/${session.workspaceId}/tabs/${session.tabId}/ui-state`, patch);
}

export const useShellSessions = create<ShellSessionsState>()((set, get) => ({
  sessions: [],
  loading: false,
  creating: false,
  error: null,
  loadSequence: 0,
  authoritativeRevision: 0,

  load: async (api) => {
    const generation = captureRuntimeGeneration();
    const sequence = get().loadSequence + 1;
    set({ loading: true, error: null, loadSequence: sequence });
    try {
      const sessions = await readShellSessions(api);
      if (!isCurrentRuntimeGeneration(generation) || sequence !== get().loadSequence) return null;
      set((state) => ({
        sessions,
        loading: false,
        error: null,
        authoritativeRevision: state.authoritativeRevision + 1,
      }));
      return sessions;
    } catch (err: unknown) {
      if (!isCurrentRuntimeGeneration(generation) || sequence !== get().loadSequence) return null;
      console.error("[shell-sessions] Failed to load shell sessions:", err);
      set({ loading: false, error: errorCategory(err) });
      return null;
    }
  },

  create: async (api, options = {}) => {
    if (get().creating) return null;
    // A computer switch advances the runtime generation and clears this store;
    // a create that settles afterwards belongs to the previous computer and
    // must not repopulate the new one (the transition already reset `creating`).
    const generation = captureRuntimeGeneration();
    set({ creating: true, error: null });
    const displayName = nextShellName(get().sessions);
    try {
      const ensured = await api.post<{ workspace?: Record<string, unknown> }>("/api/terminal/workspaces/ensure", {});
      if (!isCurrentRuntimeGeneration(generation)) return null;
      const workspaceId = typeof ensured.workspace?.id === "string" ? ensured.workspace.id : "";
      if (!/^tws_[0-9a-f]{32}$/.test(workspaceId)) throw new Error("Invalid terminal workspace response");
      const response = await api.post<{ tab?: unknown }>(`/api/terminal/workspaces/${workspaceId}/tabs`, {
        name: displayName,
        cwd: DEFAULT_CWD,
        ...terminalTabLaunchFields(options),
      });
      if (!isCurrentRuntimeGeneration(generation)) return null;
      const created = asShellSession(response.tab, {
        id: workspaceId,
        revision: typeof ensured.workspace?.revision === "number" ? ensured.workspace.revision : 0,
      });
      if (!created) throw new Error("Invalid terminal tab response");
      const refreshInBackground = options.inventoryRefresh === "background";
      const sequence = get().loadSequence + 1;
      const createdName = created.name;
      const confirmedSessions = insertSessionAt(get().sessions, created, 0);
      set((state) => ({
        sessions: confirmedSessions,
        loadSequence: sequence,
        creating: !refreshInBackground,
        loading: true,
        authoritativeRevision: state.authoritativeRevision + 1,
      }));

      async function refreshInventory(): Promise<void> {
        try {
          const sessions = await readShellSessions(api);
          if (!isCurrentRuntimeGeneration(generation) || sequence !== get().loadSequence) return;
          // A rename or reorder may have settled while the inventory was in flight.
          // Keep the newer local rows until the next regular poll.
          if (get().sessions !== confirmedSessions) {
            set({ loading: false });
            return;
          }
          set((state) => ({
            sessions: sessions.some((session) => session.name === createdName) ? sessions : confirmedSessions,
            loading: false,
            authoritativeRevision: state.authoritativeRevision + 1,
          }));
        } catch (err: unknown) {
          if (!isCurrentRuntimeGeneration(generation) || sequence !== get().loadSequence) return;
          console.error("[shell-sessions] Failed to refresh after shell create:", err);
          set({ loading: false, error: errorCategory(err) });
        }
      }

      if (refreshInBackground) {
        void refreshInventory();
      } else {
        await refreshInventory();
        if (!isCurrentRuntimeGeneration(generation)) return null;
        set({ creating: false });
      }
      return created;
    } catch (err: unknown) {
      if (!isCurrentRuntimeGeneration(generation)) return null;
      console.error("[shell-sessions] Failed to create shell session:", err);
      set({ creating: false, error: errorCategory(err) });
      return null;
    }
  },

  adoptCreatedSession: (name) => {
    if (!isValidShellSessionName(name)) return;
    const [workspaceId, tabId] = name.split(":") as [string, string];
    set((state) => (
      state.sessions.some((session) => session.name === name)
        ? state
        : {
            sessions: [{
              name,
              workspaceId,
              tabId,
              revision: 0,
              workspaceRevision: 0,
              cwd: "",
              status: "active",
              placement: "active",
              attachCommand: shellConnectCommand({ tabId }),
            }, ...state.sessions],
            // A session-list fetch that started before this confirmed create
            // can return a stale snapshot without the new session. Advance
            // the sequence so it cannot overwrite this optimistic entry.
            loadSequence: state.loadSequence + 1,
            authoritativeRevision: state.authoritativeRevision + 1,
          }
    ));
  },

  deleteSession: async (api, name) => {
    const generation = captureRuntimeGeneration();
    const deleted = get().sessions.find((session) => session.name === name);
    set({ error: null });
    try {
      if (!deleted) throw new Error("Terminal tab not found");
      await api.delete(`/api/terminal/workspaces/${deleted.workspaceId}/tabs/${deleted.tabId}`);
      if (!isCurrentRuntimeGeneration(generation)) return false;
      set((state) => ({
        sessions: state.sessions.filter((session) => session.name !== name),
        // A list requested while shutdown was pending may still contain the tab.
        loadSequence: state.loadSequence + 1,
        authoritativeRevision: state.authoritativeRevision + 1,
        loading: false,
      }));
      return true;
    } catch (err: unknown) {
      if (!isCurrentRuntimeGeneration(generation)) return false;
      console.error("[shell-sessions] Failed to delete shell session:", err);
      set({ error: errorCategory(err) });
      return false;
    }
  },

  rename: async (api, name, nextNameRaw) => {
    const nextName = nextNameRaw.trim();
    if (originalDisplayName(get().sessions, name) === nextName) return true;
    if (nextName.length < 1 || nextName.length > 120) {
      set({ error: "server" });
      return false;
    }
    const generation = captureRuntimeGeneration();
    const previous = get().sessions;
    const originalIndex = previous.findIndex((session) => session.name === name);
    const original = originalIndex >= 0 ? previous[originalIndex] : undefined;
    set({
      sessions: previous.map((session) => (session.name === name ? optimisticRename(session, nextName) : session)),
      error: null,
    });
    try {
      if (!original) throw new Error("Terminal tab not found");
      const response = await api.patch<{ tab?: unknown }>(`/api/terminal/workspaces/${original.workspaceId}/tabs/${original.tabId}`, {
        name: nextName,
        baseRevision: original.revision,
      });
      if (!isCurrentRuntimeGeneration(generation)) return false;
      const renamed = asShellSession(response.tab, {
        id: original.workspaceId,
        revision: original.workspaceRevision,
        ...(original.projectId ? { projectId: original.projectId } : {}),
      });
      if (renamed) {
        set((state) => ({
          sessions: state.sessions.map((session) => (session.name === name ? renamed : session)),
          error: null,
        }));
      }
      return true;
    } catch (err: unknown) {
      if (!isCurrentRuntimeGeneration(generation)) return false;
      console.error("[shell-sessions] Failed to rename shell session:", err);
      set((state) => ({
        sessions: original ? state.sessions.map((session) => session.name === name ? original : session) : state.sessions,
        error: errorCategory(err),
      }));
      return false;
    }
  },

  reorder: async (api, fromName, toName) => {
    const previous = get().sessions;
    const next = moveSession(previous, fromName, toName);
    if (!next) return true;
    const moved = previous.find((session) => session.name === fromName);
    const target = previous.find((session) => session.name === toName);
    if (!moved || !target || moved.workspaceId !== target.workspaceId) return false;
    // A runtime switch clears this store while the PUT is in flight; the old
    // computer's response must not repopulate the new computer's list.
    const runtimeGeneration = captureRuntimeGeneration();
    set({ sessions: next, error: null });
    try {
      const workspaceTabs = next.filter((session) => session.workspaceId === moved.workspaceId);
      await api.put<{ workspace?: unknown }>(`/api/terminal/workspaces/${moved.workspaceId}/tabs/order`, {
        tabIds: workspaceTabs.map((session) => session.tabId),
        baseRevision: moved.workspaceRevision,
      });
      if (!isCurrentRuntimeGeneration(runtimeGeneration)) return true;
      return true;
    } catch (err: unknown) {
      if (!isCurrentRuntimeGeneration(runtimeGeneration)) return false;
      console.error("[shell-sessions] Failed to reorder shell sessions:", err);
      set((state) => ({ sessions: rollbackOrder(state.sessions, previous), error: errorCategory(err) }));
      return false;
    }
  },

  patchUiState: async (api, name, patch, expectedIncarnation) => {
    const generation = captureRuntimeGeneration();
    const previous = get().sessions;
    const previousSession = previous.find((session) => session.name === name);
    if (!previousSession || (expectedIncarnation !== undefined && previousSession.incarnation !== expectedIncarnation)) return false;
    set({
      sessions: previous.map((session) => (session.name === name ? applyUiPatch(session, patch) : session)),
      error: null,
    });
    try {
      const response = await requestShellSessionUiState(api, previousSession, {
        ...patch,
        ...(expectedIncarnation ? { expectedIncarnation } : {}),
        baseRevision: previousSession.revision,
      });
      if (!isCurrentRuntimeGeneration(generation)) return true;
      const updated = asShellSession(response.tab, {
        id: previousSession.workspaceId,
        revision: previousSession.workspaceRevision,
        ...(previousSession.projectId ? { projectId: previousSession.projectId } : {}),
      });
      if (updated && updated.incarnation === previousSession.incarnation) {
        set((state) => ({
          sessions: state.sessions.map((session) => session.name === updated.name && session.incarnation === updated.incarnation
            && session.revision <= updated.revision ? updated : session),
          error: null,
        }));
      }
      return true;
    } catch (err: unknown) {
      if (!isCurrentRuntimeGeneration(generation)) return false;
      console.error("[shell-sessions] Failed to update shell session UI state:", err);
      set((state) => ({
        sessions: rollbackUiPatch(state.sessions, name, previousSession, patch),
        error: errorCategory(err),
      }));
      return false;
    }
  },
}));
