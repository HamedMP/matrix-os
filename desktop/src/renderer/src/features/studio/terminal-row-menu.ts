import { toast } from "sonner";
import { Columns2, Copy, Pencil, PanelTopOpen, Square, Trash2 } from "lucide-react";
import { registerTerminalPinMenu, registerSidebarRowMenu, sidebarRowMenus, type RowMenuContext, type SidebarRow } from "@matrix-os/ui/studio";
import { useTabs } from "../../stores/tabs";
import { useConnection } from "../../stores/connection";
import { useShellSessions, type ShellSessionSummary } from "../../stores/shell-sessions";
import { closeStudioTab, openStudioRow } from "./studio-actions";
import { endTerminal, runningProgram, useEndTerminalRequest } from "./EndTerminalDialog";
import { useStudioTerminalRequests } from "./use-studio-terminal-keys";
import { useStudioPaneTrees } from "../../stores/studio/studio-pane-trees";

/** The computer whose sessions the menu can rename, stop and end (set by the Studio root). */
let currentComputerId = "computer:primary";
export function setTerminalRowMenuComputer(id: string): void { currentComputerId = id; }

const sessionOf = (ctx: RowMenuContext): ShellSessionSummary | undefined =>
  ctx.computerId === currentComputerId ? useShellSessions.getState().sessions.find((session) => session.name === ctx.id) : undefined;

/** Opens the row's terminal as the active Studio tab and returns that tab's id. */
function openRow(ctx: RowMenuContext): string | null {
  const session = sessionOf(ctx);
  const row = { type: "session", key: `s:${ctx.computerId}:${ctx.id}`, depth: 2, computerId: ctx.computerId ?? currentComputerId, projectId: ctx.projectId ?? "",
    session: { id: ctx.id, title: session?.subtitle || session?.name || "Terminal", kind: "terminal", status: "idle" } } as SidebarRow;
  openStudioRow(row, currentComputerId);
  return useTabs.getState().activeTabId;
}

/** L10.2 "Open to the side": beside the focused pane of the active Studio terminal tab, else in a tab of its own. */
function openBeside(ctx: RowMenuContext): void {
  const { tabs, activeTabId } = useTabs.getState();
  const active = tabs.find((tab) => tab.id === activeTabId);
  if (active?.kind === "terminal" && active.sessionName) useStudioPaneTrees.getState().requestBeside(active.id, ctx.id);
  else openRow(ctx);
}

/** POST …/tabs/:tab/interrupt: Esc for an agent, else Ctrl+C (herdr parity `interrupt`). */
async function stopAgent(sessionName: string): Promise<void> {
  const api = useConnection.getState().api;
  const [workspaceId, tabId] = sessionName.split(":");
  if (!api || !workspaceId || !tabId) return;
  await api.post(`/api/terminal/workspaces/${encodeURIComponent(workspaceId)}/tabs/${encodeURIComponent(tabId)}/interrupt`, {})
    .catch((error: unknown) => console.warn("[studio] stop agent failed:", error instanceof Error ? error.name : "UnknownError"));
}

/**
 * Figma L10.2 actions for a terminal session on the active computer.
 */
export function registerTerminalRowMenu(): void {
  if (sidebarRowMenus.get("session.open")) return;
  registerSidebarRowMenu({ id: "session.open", rowKinds: ["session"], group: "open", order: 10, label: "Open in new tab", icon: PanelTopOpen, run: (ctx) => { openRow(ctx); } });
  registerSidebarRowMenu({ id: "session.open-side", rowKinds: ["session"], group: "open", order: 20, label: "Open to the side", icon: Columns2, when: (ctx) => Boolean(sessionOf(ctx)), run: (ctx) => { openBeside(ctx); } });
  registerSidebarRowMenu({ id: "session.rename", rowKinds: ["session"], group: "open", order: 30, label: "Rename", icon: Pencil, when: (ctx) => Boolean(sessionOf(ctx)),
    run: (ctx) => { const tabId = openRow(ctx); if (tabId) requestAnimationFrame(() => useStudioTerminalRequests.getState().request(tabId, "rename")); } });
  registerTerminalPinMenu("session", ctx => useConnection.getState().api ? sessionOf(ctx) : undefined, (ctx, pinned) => {
    const api = useConnection.getState().api;
    if (api) void useShellSessions.getState().patchUiState(api, ctx.id, { pinned }).then(ok => {
      if (!ok) toast.error("Couldn't update the pin. Refresh the session and try again.");
    });
  });
  registerSidebarRowMenu({ id: "session.resume", rowKinds: ["session"], group: "open", order: 60, label: "Copy resume command", icon: Copy, when: (ctx) => Boolean(sessionOf(ctx)?.attachCommand),
    run: (ctx) => { const command = sessionOf(ctx)?.attachCommand; if (command) void navigator.clipboard?.writeText(command).catch((error: unknown) => console.warn("[studio] copy failed:", error instanceof Error ? error.name : "UnknownError")); } });
  registerSidebarRowMenu({ id: "session.stop", rowKinds: ["session"], group: "destructive", order: 10, destructive: false, label: "Stop agent", icon: Square,
    when: (ctx) => { const session = sessionOf(ctx); return Boolean(session?.agent && runningProgram(session)); },
    run: (ctx) => { void stopAgent(ctx.id); } });
  registerSidebarRowMenu({ id: "session.delete", rowKinds: ["session"], group: "destructive", label: "Delete", icon: Trash2, when: (ctx) => Boolean(sessionOf(ctx)),
    run: (ctx) => {
      const session = sessionOf(ctx);
      if (!session) return;
      const tabId = openRow(ctx);
      const program = runningProgram(session);
      // Same rule as Cmd+W: ask in the pane only while a program runs; an idle shell ends at once.
      if (program && tabId) useEndTerminalRequest.getState().request({ tabId, sessionName: session.name, title: session.subtitle || session.name, program });
      else void endTerminal(session.name).then((ok) => { if (ok && tabId) closeStudioTab(tabId); });
    } });
}
