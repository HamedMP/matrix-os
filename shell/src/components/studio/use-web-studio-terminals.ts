"use client";

import { useQuery } from "@tanstack/react-query";
import { dispatchStudioOpenBeside, STUDIO_TERMINAL_CREATED_EVENT } from "@/components/terminal/studio-client-panes";
import { useCallback, useEffect } from "react";
import { toast } from "sonner";
import { usePaneThemeDrafts, type PaneThemeNotices } from "@matrix-os/ui/studio";
import { webTerminalInventoryKey, type HostedWebTerminalBinding } from "@/lib/web-terminal-binding";
import { getGatewayUrl } from "@/lib/gateway";
import { useWindowManager } from "@/hooks/useWindowManager";
import { enqueueExistingTerminalRef } from "@/lib/provider-terminal-session";
import { enqueueTerminalLaunch } from "@/lib/terminal-launch";
import { createFolderTerminal, createProjectTerminal } from "@/lib/web-project-terminal";
import { renameStudioProject, readStudioProjects, readStudioTerminalWorkspaces, renameStudioTerminalTab, writeStudioPaneTheme } from "@/lib/studio-terminal-host";
import { webProjects, webTerminalSessions, type WebTerminalSession } from "./web-studio-terminals";
import { useWebProjectDiscovery } from "./use-web-project-discovery";

const SESSIONS_REFRESH_MS = 5_000;
const PROJECTS_REFRESH_MS = 30_000;
const NO_TERMINALS: WebTerminalSession[] = [];
const THEME_NOTICES: PaneThemeNotices = { message: toast, error: toast.error };

/** This computer's terminal tabs and projects for the Studio sidebar, refreshed while the page is visible. */
export function useWebStudioTerminals(binding?: HostedWebTerminalBinding | null, bindingRequired = false) {
  const enabled = !!binding || !bindingRequired;
  const sessions = useQuery({
    queryKey: webTerminalInventoryKey("web-studio-terminals", binding),
    enabled,
    queryFn: async ({ signal }) => webTerminalSessions(await readStudioTerminalWorkspaces(binding, signal)),
    refetchInterval: SESSIONS_REFRESH_MS,
    refetchIntervalInBackground: false,
    retry: 1,
  });
  // A split's new terminal: refresh now so its pane header and sidebar row get the name (not the 5 s poll).
  const reloadSessions = sessions.refetch;
  useEffect(() => {
    if (!enabled) return;
    const onCreated = () => { void reloadSessions(); };
    window.addEventListener(STUDIO_TERMINAL_CREATED_EVENT, onCreated);
    return () => window.removeEventListener(STUDIO_TERMINAL_CREATED_EVENT, onCreated);
  }, [enabled, reloadSessions]);
  const projects = useQuery({
    queryKey: ["web-studio-projects", binding?.gatewayUrl ?? getGatewayUrl(), binding?.generation],
    enabled,
    queryFn: async ({ signal }) => webProjects(await readStudioProjects(binding, signal)),
    refetchInterval: PROJECTS_REFRESH_MS,
    refetchIntervalInBackground: false,
    retry: 1,
  });
  useWebProjectDiscovery(binding, sessions.data ?? NO_TERMINALS, sessions.isSuccess && projects.isSuccess, () => { void projects.refetch(); });
  const refresh = useCallback(() => { if (enabled) void reloadSessions(); }, [enabled, reloadSessions]);
  const themes = usePaneThemeDrafts(enabled ? sessions.data ?? NO_TERMINALS : NO_TERMINALS, reloadSessions, writeStudioPaneTheme, THEME_NOTICES);
  return {
    ...themes,
    projects: enabled ? projects.data ?? [] : [],
    renameProject: (slug: string) => {
      const project = enabled && projects.data?.find(p => (p.slug === slug || p.id === slug) && !p.archivedAt);
      if (!project) return;
      return async (name: string) => {
        await renameStudioProject(project, name, binding);
        const result = await projects.refetch();
        if (result.isError) throw new Error("Project list unavailable");
      };
    },
    failed: enabled && sessions.isError,
    /** The first list answer (or failure) has arrived: until then a missing terminal or scope is "not loaded yet". */
    loaded: enabled && sessions.isFetched,
    refresh,
  };
}

/** Herdr F2: renames a terminal tab (`workspaceId:tabId`) at the revision the sidebar last read. */
export async function renameWebTerminal(terminalRef: string, name: string, baseRevision: number): Promise<void> {
  const [workspaceId, tabId] = terminalRef.split(":");
  if (!workspaceId || !tabId) throw new Error("Not a terminal reference");
  await renameStudioTerminalTab(workspaceId, tabId, name, baseRevision);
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
 * Slice 1d inline create › Terminal: starts a terminal in `folder` (home-relative) and shows it in the Studio Terminal
 * tab. False when it could not start (the row shows the error).
 */
export async function openWebTerminalInFolder(folder: string, name: string, onCreated?: (address: string) => void): Promise<boolean> {
  const ref = await createFolderTerminal({ folder, name });
  if (ref) { openWebTerminalRef(ref); onCreated?.(ref); }
  return ref !== null;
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
