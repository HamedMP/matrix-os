"use client";

import { useQuery } from "@tanstack/react-query";
import { dispatchStudioOpenBeside, STUDIO_TERMINAL_CREATED_EVENT } from "@/components/terminal/studio-client-panes";
import { useCallback, useEffect } from "react";
import { getGatewayUrl } from "@/lib/gateway";
import { useWindowManager } from "@/hooks/useWindowManager";
import { enqueueExistingTerminalRef } from "@/lib/provider-terminal-session";
import { enqueueTerminalLaunch } from "@/lib/terminal-launch";
import { createProjectTerminal } from "@/lib/web-project-terminal";
import { webProjects, webTerminalSessions } from "./web-studio-terminals";

const API_TIMEOUT_MS = 10_000;
const SESSIONS_REFRESH_MS = 5_000;
const PROJECTS_REFRESH_MS = 30_000;

async function readGatewayJson(path: string): Promise<unknown> {
  const response = await fetch(`${getGatewayUrl()}${path}`, { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(API_TIMEOUT_MS) });
  if (!response.ok) throw new Error(`Request failed (${response.status})`);
  return response.json();
}

/** This computer's terminal tabs and projects for the Studio sidebar, refreshed while the page is visible. */
export function useWebStudioTerminals() {
  const sessions = useQuery({
    queryKey: ["web-studio-terminals", getGatewayUrl()],
    queryFn: async () => webTerminalSessions(await readGatewayJson("/api/terminal/workspaces")),
    refetchInterval: SESSIONS_REFRESH_MS,
    refetchIntervalInBackground: false,
    retry: 1,
  });
  // A split's new terminal: refresh now so its pane header and sidebar row get the name (not the 5 s poll).
  const refetchSessions = sessions.refetch;
  useEffect(() => {
    const onCreated = () => { void refetchSessions(); };
    window.addEventListener(STUDIO_TERMINAL_CREATED_EVENT, onCreated);
    return () => window.removeEventListener(STUDIO_TERMINAL_CREATED_EVENT, onCreated);
  }, [refetchSessions]);
  const projects = useQuery({
    queryKey: ["web-studio-projects", getGatewayUrl()],
    queryFn: async () => webProjects(await readGatewayJson("/api/workspace/projects")),
    refetchInterval: PROJECTS_REFRESH_MS,
    refetchIntervalInBackground: false,
    retry: 1,
  });
  const refetch = sessions.refetch;
  const refresh = useCallback(() => { void refetch(); }, [refetch]);
  return {
    sessions: sessions.data ?? [],
    projects: projects.data ?? [],
    failed: sessions.isError,
    refresh,
  };
}

/** Herdr F2: renames a terminal tab (`workspaceId:tabId`) at the revision the sidebar last read. */
export async function renameWebTerminal(terminalRef: string, name: string, baseRevision: number): Promise<void> {
  const [workspaceId, tabId] = terminalRef.split(":");
  if (!workspaceId || !tabId) throw new Error("Not a terminal reference");
  const response = await fetch(`${getGatewayUrl()}/api/terminal/workspaces/${encodeURIComponent(workspaceId)}/tabs/${encodeURIComponent(tabId)}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name, baseRevision }),
    signal: AbortSignal.timeout(API_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`Rename failed (${response.status})`);
}

/** The Terminal tab that hosts attached terminals (not a shared-app or ephemeral setup one). */
function hostTerminalWindow() {
  return useWindowManager.getState().windows.find((w) => w.path === "__terminal__" && !w.sharedTerminalScopeId && w.terminalPersistence !== "ephemeral");
}

/** New terminal: focuses the Terminal tab and starts a new terminal there (not the one it last showed). */
export function openNewWebTerminal(): void {
  const existing = hostTerminalWindow();
  if (existing) useWindowManager.getState().restoreAndFocusWindow(existing.id);
  else useWindowManager.getState().openWindow("Terminal", "__terminal__", 0);
  requestAnimationFrame(() => enqueueTerminalLaunch("shell", hostTerminalWindow()?.id));
}

/**
 * L5.1/L5.2: opens a new terminal in a project's own workspace and shows it in the Studio Terminal tab.
 * Resolves to the terminal ref, or null when it could not be created (the caller tells the owner).
 */
export async function openWebTerminalInProject(project: { slug: string; id?: string }): Promise<string | null> {
  const ref = await createProjectTerminal(project);
  if (ref) openWebTerminalRef(ref);
  return ref;
}

/**
 * L10.2 "Open to the side": shows a terminal beside the focused pane of the Studio Terminal tab (a client split).
 * With no Terminal tab open yet, it simply opens the terminal there.
 */
export function openWebTerminalBeside(terminalRef: string): void {
  const existing = hostTerminalWindow();
  if (!existing) { openWebTerminalRef(terminalRef); return; }
  useWindowManager.getState().restoreAndFocusWindow(existing.id);
  requestAnimationFrame(() => dispatchStudioOpenBeside(terminalRef, existing.id));
}

/** Opens a sidebar terminal (`workspaceId:tabId`): focuses the Terminal tab and attaches it there. */
export function openWebTerminalRef(terminalRef: string): void {
  const existing = hostTerminalWindow();
  if (existing) useWindowManager.getState().restoreAndFocusWindow(existing.id);
  else useWindowManager.getState().openWindow("Terminal", "__terminal__", 0);
  // The window id exists once the store has applied the open; the mounted Terminal drains its queue on the event.
  requestAnimationFrame(() => {
    if (!enqueueExistingTerminalRef(terminalRef, hostTerminalWindow()?.id)) console.warn("[studio] terminal ref was not queued");
  });
}
