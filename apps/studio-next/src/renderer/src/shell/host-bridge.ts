import type { MatrixClient } from "@matrix-os/client";
import { useEffect } from "react";
import { host } from "@/platform/client";
import type { ShellContext } from "@/platform/feature";
import { useSessionRowsStore } from "@/platform/session-rows";
import { shellContext } from "@/platform/shell-context";
import { useWorkspace } from "@/platform/workspace";
import { useProjectsStore } from "@/features/studio/projects";
import { allCommands, runCommand } from "./commands";
import { deepLinkAction, intentAction, popupTab, type HostAction } from "./host-actions";

const rowsOf = (sourceId: string) => useSessionRowsStore.getState().bySource.find((source) => source.sourceId === sourceId)?.rows ?? [];

function perform(ctx: ShellContext, action: HostAction | { kind: "draft"; computer: string; text: string }): void {
  switch (action.kind) {
    case "tab": ctx.openTab(action.tab); return;
    case "row": action.row.open(ctx); return;
    case "draft":
      ctx.openTab({ kind: "chat", title: "New chat", computer: action.computer, params: { draft: action.text.slice(0, 2000) } });
      return;
    case "project": {
      const projects = useProjectsStore.getState().byComputer[action.computer] ?? [];
      const project = projects.find((candidate) => candidate.id === action.id || candidate.slug === action.id);
      if (!project) { ctx.notify({ id: "deep-link", tone: "info", title: "That project isn’t on this computer" }); return; }
      ctx.openTab({ kind: "files", title: project.name, computer: action.computer, params: { location: `folder:${project.cwd}` } });
      return;
    }
    case "none":
      if (action.reason !== "auth") ctx.notify({ id: "deep-link", tone: "info", title: action.reason });
  }
}

/**
 * The desktop app's native events (Electron main via the preload): menu items without a key,
 * `matrixos://open/…` links, intents from gateway apps, and popups from Browser tabs. Mount once.
 */
export function useHostBridge(client: MatrixClient): void {
  useEffect(() => {
    if (!host) return;
    const stops = [
      host.onCommand((id) => {
        const command = allCommands().find((candidate) => candidate.id === id);
        if (command) runCommand(command, shellContext(client));
        else console.warn("[studio] menu command has no handler", id);
      }),
      host.onDeepLink((link) => perform(shellContext(client), deepLinkAction(link, { terminals: rowsOf("terminals"), chats: rowsOf("chat") }))),
      host.apps.onIntent((intent) => perform(shellContext(client), intentAction(intent))),
      host.browser.onOpenTab((url) => {
        const state = useWorkspace.getState();
        const active = state.tabs.find((tab) => tab.id === state.activeTabId);
        const tab = popupTab(url, active?.computer ?? null);
        if (tab) shellContext(client).openTab(tab);
      }),
    ];
    return () => { for (const stop of stops) stop(); };
  }, [client]);
}
