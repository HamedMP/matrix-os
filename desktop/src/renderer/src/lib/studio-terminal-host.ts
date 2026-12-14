// Interim host adapter (D14 option B): swap to client.terminal.tabs.create/rename/delete/interrupt and
// terminal.workspaces.ensure when WS-1/WS-2 land them.
//
// Electron Studio views reach the renderer's connection, session and tab stores through this module only, so the
// D14 view-import ratchet (scripts/review/check-view-imports.mjs) can hold features/studio at zero direct uses.
import { useEffect, useState } from "react";
import { TerminalWorkspaceIdSchema, type TerminalTabUiStatePatch } from "@matrix-os/contracts";
import type { AppOsInput } from "@matrix-os/contracts/app-os";
import { studioComputerIdForSlot } from "@matrix-os/contracts/studio";
import { safeHomeRelativeFolder, usePaneThemeDrafts, type PaneThemeNotices, type PaneThemeWriteOutcome } from "@matrix-os/ui/studio";
import { toast } from "sonner";
import type { ApiClient } from "./api";
import { matrixClientFor } from "./matrix-client";
import { AppError } from "./errors";
import { invoke } from "./operator";
import { useConnection } from "../stores/connection";
import { useRuntimeComputers } from "../stores/runtime-computers";
import { requestShellSessionUiState, useShellSessions, type ShellSessionSummary, type ShellUiStatePatch } from "../stores/shell-sessions";
import { useTabs } from "../stores/tabs";
import { useAppearance } from "../stores/appearance";
import { useTerminalAppearance } from "../stores/terminal-appearance";
import { resolveTerminalTheme } from "@matrix-os/terminal-themes";
import { DEFAULT_TERMINAL_APPEARANCE } from "@matrix-os/contracts/terminal-appearance";
import { getTerminalThemePreset } from "./terminal/terminal-themes";
import { captureRuntimeGeneration, isCurrentRuntimeGeneration } from "../stores/runtime-generation";
import { createComputerTab } from "../features/terminal-window/computer-terminals";

/** True once the session list has answered (or failed) at least once: until then a missing scope is "not loaded yet". */
export function useStudioSessionsLoaded(): boolean {
  return useShellSessions((state) => state.authoritativeRevision > 0 || state.error !== null);
}

/** Studio-owned pane layout per terminal tab; components subscribe to it directly. */
export { useStudioPaneTrees } from "../stores/studio/studio-pane-trees";
export { useLocalPaneThemes } from "../stores/studio/local-pane-themes";
export { desktopTerminalFolderFor, useTerminalAgentEvents } from "../stores/terminal-agent-events";
export { shellSessionForeground } from "../stores/shell-sessions";
export { FILES_WORKSPACE_TAB_SPEC, type Tab } from "../stores/tabs";
export { useConnection, useShellSessions, useTabs, captureRuntimeGeneration, isCurrentRuntimeGeneration };
export type { ShellSessionSummary };

const THEME_NOTICES: PaneThemeNotices = { message: toast, error: toast.error };

export function useStudioPaneThemeInputs(followAppTheme?: boolean) {
  const sessions = useShellSessions((state) => state.sessions);
  const accountId = useTerminalAppearance((state) => state.account?.themeId);
  const localId = useTerminalAppearance((state) => state.themeId);
  const mode = useAppearance((state) => state.resolvedMode);
  const defaultName = accountId || followAppTheme
    ? resolveTerminalTheme({ appearance: DEFAULT_TERMINAL_APPEARANCE, mode, overrideId: accountId }).name
    : getTerminalThemePreset(localId).label;
  const themes = usePaneThemeDrafts(sessions, reloadStudioPaneThemes, writeStudioPaneTheme, THEME_NOTICES);
  return { ...themes, defaultName };
}

async function reloadStudioPaneThemes() {
  const api = studioApi();
  const data = api ? await useShellSessions.getState().load(api) : null;
  return { data: data ?? undefined, isError: data === null };
}

async function writeStudioPaneTheme(name: string, patch: TerminalTabUiStatePatch): Promise<PaneThemeWriteOutcome> {
  const api = studioApi();
  const session = findStudioSession(name);
  if (!api || !session || session.incarnation !== patch.expectedIncarnation) return "unavailable";
  const generation = captureRuntimeGeneration();
  try {
    await requestShellSessionUiState(api, session, patch);
    return isCurrentRuntimeGeneration(generation) ? "saved" : "unavailable";
  } catch (error: unknown) {
    if (!isCurrentRuntimeGeneration(generation)) return "unavailable";
    if (error instanceof AppError && error.httpStatus === 409) return "conflict";
    console.warn("[studio] pane theme unavailable:", error instanceof Error ? error.name : "UnknownError");
    return "unavailable";
  }
}

/**
 * This device's host name (main reads it once; Hamed 16:2x: the local computer's default name), null until main
 * answers, "" when it has none.
 */
export function useStudioDeviceName(): string | null {
  const [name, setName] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    invoke("app:get-device-name", {}).then(
      (result) => { if (live) setName(typeof result?.deviceName === "string" ? result.deviceName : ""); },
      (err: unknown) => {
        console.warn("[studio] device name unavailable", err instanceof Error ? err.name : "unknown");
        if (live) setName("");
      },
    );
    return () => { live = false; };
  }, []);
  return name;
}

/** The signed-in computer's API client, or null while signed out or switching computers. */
export function studioApi(): ApiClient | null {
  return useConnection.getState().api;
}

/** The current computer's terminal session named `workspaceId:tabId`, if the sidebar list has it. */
export function findStudioSession(name: string): ShellSessionSummary | undefined {
  return useShellSessions.getState().sessions.find((session) => session.name === name);
}

/** Renames a current-computer terminal (sidebar inline rename); false when signed out or the gateway refused it. */
export async function renameStudioSession(name: string, nextName: string): Promise<boolean> {
  const api = studioApi();
  if (!api) return false;
  return useShellSessions.getState().rename(api, name, nextName);
}

/** The display names of the current computer's terminals the sidebar lists: a new one is numbered past them. */
export function studioTerminalNames(): string[] {
  return useShellSessions.getState().sessions.flatMap((session) => (session.subtitle ? [session.subtitle] : []));
}

/** Adds a terminal created outside the session store (a split's new pane) to the sidebar list. */
export function adoptStudioSession(name: string): void {
  useShellSessions.getState().adoptCreatedSession(name);
}

/** Starts a new terminal in the `main` workspace; resolves to its session, or null when it could not start. */
export function createStudioSession(api: ApiClient): Promise<ShellSessionSummary | null> {
  return useShellSessions.getState().create(api);
}

/** Optimistic `PATCH …/tabs/:tab/ui-state` (pin); false when signed out or the gateway refused it. */
export async function patchStudioSessionUiState(name: string, patch: ShellUiStatePatch, expectedIncarnation?: string): Promise<boolean> {
  const api = studioApi();
  if (!api) return false;
  return useShellSessions.getState().patchUiState(api, name, patch, expectedIncarnation);
}

/** POST …/tabs/:tab/interrupt: Esc for an agent, else Ctrl+C (herdr parity `interrupt`). */
export async function interruptStudioTerminal(sessionName: string): Promise<void> {
  const api = studioApi();
  const [workspaceId, tabId] = sessionName.split(":");
  if (!api || !workspaceId || !tabId) return;
  await api.post(`/api/terminal/workspaces/${encodeURIComponent(workspaceId)}/tabs/${encodeURIComponent(tabId)}/interrupt`, {})
    .catch((error: unknown) => console.warn("[studio] stop agent failed:", error instanceof Error ? error.name : "UnknownError"));
}

/** A GET that is null when the route is absent (404: Herdr import off until MATRIX_HERDR_IMPORT=1), or failed (logged). */
async function readOptional(api: ApiClient, path: string): Promise<unknown> {
  try {
    return await api.get<unknown>(path);
  } catch (error: unknown) {
    const status = (error as { httpStatus?: unknown } | null)?.httpStatus;
    if (status !== 404) console.warn("[studio] Herdr inventory read failed:", error instanceof Error ? error.name : "UnknownError");
    return null;
  }
}

/**
 * The current computer's Herdr inventory for the sidebar's read-only Herdr group (parse with `parseSidebarHerdr`):
 * discovered sessions and adopted (`scopes=herdr`) workspaces; both null while signed out or Herdr import is off.
 */
export async function readStudioHerdrInventory(): Promise<{ discovered: unknown; adopted: unknown }> {
  const api = studioApi();
  if (!api) return { discovered: null, adopted: null };
  const discovered = await readOptional(api, "/api/terminal/herdr-import");
  if (discovered === null) return { discovered: null, adopted: null };
  return { discovered, adopted: await readOptional(api, "/api/terminal/workspaces?scopes=herdr") };
}

const FOLDER_TIMEOUT_MS = 30_000;

/** The client for a Matrix computer's row: this computer's api, or another computer's through its runtime slot. */
function computerClient(computerId: string): ApiClient | null {
  const { api, runtimeSlot } = useConnection.getState();
  if (!api) return null;
  if (computerId === studioComputerIdForSlot(runtimeSlot ?? "primary")) return api;
  const slot = useRuntimeComputers.getState().computers.find((computer) => studioComputerIdForSlot(computer.runtimeSlot) === computerId)?.runtimeSlot;
  return slot ? api.forRuntime(slot) : null;
}

/** WS-1 logs and restart answer within an API call's usual time. */
const READ_TIMEOUT_MS = 10_000;
const tabPath = (workspaceId: string, tabId: string, suffix: string) =>
  `/api/terminal/workspaces/${encodeURIComponent(workspaceId)}/tabs/${encodeURIComponent(tabId)}${suffix}`;

/**
 * WS-1 Open logs on the row's Matrix computer: `GET …/logs?incarnation=…&lines=200` for an ended tab's exact incarnation;
 * the raw JSON (the Inbox validates it). Throws when that computer is not reachable or the read fails.
 */
export async function readStudioTerminalLogs(computerId: string, target: { workspaceId: string; tabId: string; incarnation: string }, signal: AbortSignal): Promise<unknown> {
  const client = computerClient(computerId);
  if (!client) throw new Error("Computer unavailable");
  const query = new URLSearchParams({ incarnation: target.incarnation, lines: "200" });
  return client.get<unknown>(tabPath(target.workspaceId, target.tabId, `/logs?${query}`), { timeoutMs: READ_TIMEOUT_MS, signal });
}

/**
 * WS-1 Restart on the row's Matrix computer: `POST …/restart {expectedIncarnation, requestId}`; the raw 201 body
 * (`{ tab }`). The caller keeps `requestId` for retries of the same restart.
 */
export async function restartStudioTerminalTab(computerId: string, target: { workspaceId: string; tabId: string; incarnation: string }, requestId: string): Promise<unknown> {
  const client = computerClient(computerId);
  if (!client) throw new Error("Computer unavailable");
  return client.post<unknown>(tabPath(target.workspaceId, target.tabId, "/restart"), { expectedIncarnation: target.incarnation, requestId }, { timeoutMs: READ_TIMEOUT_MS });
}

/** Whether the window reaches this Matrix computer's routes (the current one or another runtime slot). */
export function canReachStudioComputer(computerId: string): boolean {
  return computerClient(computerId) !== null;
}

export async function readStudioResumeCommand(
  computerId: string,
  request: AppOsInput<"agents.sessions.resumeCommand">,
  signal: AbortSignal,
) {
  const generation = captureRuntimeGeneration();
  const api = computerClient(computerId);
  if (!api) return null;
  const result = await matrixClientFor(api).agents.sessions.resumeCommand(request, { signal });
  return isCurrentRuntimeGeneration(generation) ? result : null;
}

/**
 * The sidebar's inline New folder (slice 1d) on a Matrix computer: the exclusive `POST /api/projects/mkdir` New project
 * uses, under `parent` ("" = the route's default ~/projects). Resolves to the canonical home-relative folder, or the
 * route's error code ("offline", "other_computer" for This computer and SSH machines, null when unknown).
 */
export async function mkdirStudioFolder(
  input: StudioFolderCreateInput & { computerId: string },
  signal: AbortSignal,
): Promise<{ ok: true; folder: string } | { ok: false; code: string | null }> {
  const client = computerClient(input.computerId);
  if (!client) return { ok: false, code: "other_computer" };
  return postStudioFolder(client, input, signal);
}

type StudioFolderCreateInput = { name: string; parent: string; requestId: string };

/** Snapshot an exact signed-in runtime for a persistent Space's folder writes and navigation. */
export function bindStudioFolderWrites(computerId: string) {
  const { api, status, runtimeSlot, authGeneration, userId } = useConnection.getState();
  const slot = runtimeSlot ?? "primary";
  if (!api || !userId || status !== "signed-in" || studioComputerIdForSlot(slot) !== computerId) return null;
  const generation = captureRuntimeGeneration();
  const client = api.forSession({ runtimeSlot: slot, authGeneration });
  const isCurrent = () => {
    const state = useConnection.getState();
    return state.api === api && state.userId === userId && state.status === "signed-in"
      && state.authGeneration === authGeneration && (state.runtimeSlot ?? "primary") === slot && isCurrentRuntimeGeneration(generation);
  };
  return {
    bindingKey: JSON.stringify([authGeneration, generation, slot]),
    isCurrent,
    async mkdir(input: StudioFolderCreateInput, signal: AbortSignal) {
      if (signal.aborted || !isCurrent()) return { ok: false as const, code: "other_computer" };
      return postStudioFolder(client, input, signal);
    },
  };
}

async function postStudioFolder(
  client: ApiClient,
  input: StudioFolderCreateInput,
  signal: AbortSignal,
): Promise<{ ok: true; folder: string } | { ok: false; code: string | null }> {
  try {
    const body = await client.post<{ path?: unknown }>(
      "/api/projects/mkdir",
      { name: input.name, ...(input.parent ? { parent: input.parent } : {}), clientRequestId: input.requestId },
      { timeoutMs: FOLDER_TIMEOUT_MS, signal },
    );
    const folder = typeof body.path === "string" ? safeHomeRelativeFolder(body.path) : null;
    if (folder) return { ok: true, folder };
    console.warn("[studio] new folder answer missing a canonical folder");
    return { ok: false, code: null };
  } catch (error: unknown) {
    console.warn("[studio] new folder failed:", error instanceof AppError ? error.category : error instanceof Error ? error.name : "UnknownError");
    if (error instanceof AppError && (error.category === "offline" || error.category === "timeout")) return { ok: false, code: "offline" };
    return { ok: false, code: error instanceof AppError ? error.detail ?? null : null };
  }
}

/**
 * A terminal that starts in `folder` (home-relative, "" = home) on the window's Matrix computer: fid-team's folder page
 * "Open terminal here" and the inline row's Terminal mode. Same create as a split (`createComputerTab`), in the `main`
 * workspace, named after the folder; the new terminal joins the sidebar list. Null for another computer (This computer
 * and SSH run in the local engine; another Matrix computer's list isn't this window's), an unsafe folder, or a failure.
 */
export async function createStudioTerminalInFolder(computerId: string, folder: string): Promise<string | null> {
  const { api, runtimeSlot } = useConnection.getState();
  if (!api || computerId !== studioComputerIdForSlot(runtimeSlot ?? "primary")) return null;
  const cwd = safeHomeRelativeFolder(folder);
  if (cwd === null) return null;
  const generation = captureRuntimeGeneration();
  try {
    const workspaceId = TerminalWorkspaceIdSchema.parse((await api.post<{ workspace?: { id?: unknown } }>("/api/terminal/workspaces/ensure", {})).workspace?.id);
    const name = await createComputerTab(api, { workspaceId, cwd }, studioTerminalNames());
    if (!isCurrentRuntimeGeneration(generation)) return null;
    adoptStudioSession(name);
    return name;
  } catch (error: unknown) {
    console.warn("[studio] terminal in folder failed:", error instanceof AppError ? error.category : error instanceof Error ? error.name : "UnknownError");
    return null;
  }
}

/** The active Studio tab (a terminal tab carries its `sessionName`), if any. */
export function activeStudioTab() {
  const { tabs, activeTabId } = useTabs.getState();
  return tabs.find((tab) => tab.id === activeTabId);
}

/** The active Studio tab's id, or null. */
export function activeStudioTabId(): string | null {
  return useTabs.getState().activeTabId;
}

/** Opens (or focuses) a terminal session's Studio tab, titled as the sidebar names it; returns the active tab id. */
export function openStudioTerminalTab(sessionName: string): string | null {
  useTabs.getState().openTab({ kind: "terminal", title: findStudioSession(sessionName)?.subtitle ?? sessionName, sessionName });
  return useTabs.getState().activeTabId;
}
