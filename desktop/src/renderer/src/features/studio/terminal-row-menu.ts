import { toast } from "sonner";
import { registerSidebarResumeMenu } from "@matrix-os/ui/agents";
import { Columns2, Pencil, PanelTopOpen, Square, Trash2, Hash, UserRoundCog } from "lucide-react";
import {
  registerTerminalPinMenu, registerSidebarRowMenu, sidebarRowMenus, type RowMenuContext, type SidebarRow, copyTerminalId, requestSidebarRename,
  gatewayTerminalPresence, openAccountPool, presenceLimitAction, type StudioTerminalPresence,
} from "@matrix-os/ui/studio";
import { LOCAL_TERMINAL_SESSION_PREFIX } from "../../../../shared/local-terminals";
import {
  activeStudioTab, activeStudioTabId, findStudioSession, readStudioResumeCommand, interruptStudioTerminal, patchStudioSessionUiState, studioApi, useStudioPaneTrees, type ShellSessionSummary,
} from "../../lib/studio-terminal-host";
import { useTerminalAgentEvents } from "../../stores/terminal-agent-events";
import { closeStudioTab, openStudioRow } from "./studio-actions";
import { activeStudioMainTerminal, useStudioMainTerminal } from "./studio-main-terminal";
import { endTerminal, runningProgram, useEndTerminalRequest } from "./EndTerminalDialog";

/** The computer whose sessions the menu can rename, stop and end (set by the Studio root). */
let currentComputerId = "computer:primary";
export function setTerminalRowMenuComputer(id: string): void { currentComputerId = id; }

/** The Studio root's live presence lookup (sessions, herdr-core facts, terminal events), by session name. */
let livePresenceOf: (sessionName: string) => StudioTerminalPresence | null = () => null;
export function setTerminalRowMenuPresence(presenceOf: (sessionName: string) => StudioTerminalPresence | null): void { livePresenceOf = presenceOf; }

const sessionOf = (ctx: RowMenuContext): ShellSessionSummary | undefined =>
  ctx.computerId === currentComputerId ? findStudioSession(ctx.id) : undefined;
/** This computer's terminals and This computer / SSH ones (session names are unique there) at a usage limit. */
const limitOf = (ctx: RowMenuContext) =>
  (ctx.computerId === currentComputerId || ctx.id.startsWith(LOCAL_TERMINAL_SESSION_PREFIX) ? presenceLimitAction(livePresenceOf(ctx.id)) : null);

export function readDesktopReportedAgentTitle(context: RowMenuContext): string | undefined {
  const session = sessionOf(context);
  if (!session || session.status !== "active" || session.incarnation !== context.incarnation) return;
  const presence = gatewayTerminalPresence(context.id, useTerminalAgentEvents.getState().tabs, Date.now());
  if (presence?.agent) return session.subtitle || "Agent session";
}

/** Opens the row's terminal as the active Studio tab and returns that tab's id. */
function openRow(ctx: RowMenuContext): string | null {
  const session = sessionOf(ctx);
  const row = { type: "session", key: `s:${ctx.computerId}:${ctx.id}`, depth: 2, computerId: ctx.computerId ?? currentComputerId, projectId: ctx.projectId ?? "",
    session: { id: ctx.id, title: session?.subtitle || session?.name || "Terminal", kind: "terminal", status: "idle" } } as SidebarRow;
  openStudioRow(row, currentComputerId);
  return activeStudioTabId();
}

/** L10.2 "Open to the side": beside the focused pane of the active Studio terminal tab, else in a tab of its own. */
export function openStudioTerminalBeside(sessionName: string): boolean {
  const primary = activeStudioMainTerminal(useStudioMainTerminal.getState().selection, activeStudioTabId());
  const active = primary?.tab ?? activeStudioTab();
  if (active?.kind !== "terminal" || !active.sessionName) return false;
  useStudioPaneTrees.getState().requestBeside(active.id, sessionName);
  return true;
}

/**
 * Figma L10.2 actions for a terminal session on the active computer.
 */
export function registerTerminalRowMenu(): void {
  if (sidebarRowMenus.get("session.open")) return;
  registerSidebarRowMenu({ id: "session.open", rowKinds: ["session"], group: "open", order: 10, label: "Open in new tab", icon: PanelTopOpen, run: (ctx) => { openRow(ctx); } });
  registerSidebarRowMenu({ id: "session.open-side", rowKinds: ["session"], group: "open", order: 20, label: "Open to the side", icon: Columns2, when: (ctx) => Boolean(sessionOf(ctx)), run: (ctx) => { if (!openStudioTerminalBeside(ctx.id)) openRow(ctx); } });
  registerSidebarRowMenu({ id: "session.rename", rowKinds: ["session"], group: "open", order: 30, label: "Rename", icon: Pencil, when: (ctx) => Boolean(sessionOf(ctx)),
    // Hamed 2026-12-10: the sidebar row itself becomes the name field (Enter saves, Escape cancels).
    run: (ctx) => { requestSidebarRename(ctx.id); } });
  // Launch item: an agent at a usage limit offers its harness's Account pool (Settings › Agents & providers).
  registerSidebarRowMenu({ id: "session.account-pool", rowKinds: ["session"], group: "open", order: 40, label: "Choose another account", icon: UserRoundCog, when: (ctx) => Boolean(limitOf(ctx)),
    run: (ctx) => { const limit = limitOf(ctx); if (limit) openAccountPool(limit.harness); } });
  registerTerminalPinMenu("session", ctx => studioApi() ? sessionOf(ctx) : undefined, (ctx, pinned) => {
    if (studioApi()) void patchStudioSessionUiState(ctx.id, { pinned }).then(ok => {
      if (!ok) toast.error("Couldn't update the pin. Refresh the session and try again.");
    });
  });
  registerSidebarResumeMenu("session.resume", readStudioResumeCommand);
  registerSidebarRowMenu({ id: "session.copy-id", rowKinds: ["session"], group: "open", order: 80, label: "Copy ID", icon: Hash, when: (ctx) => Boolean(sessionOf(ctx)),
    run: (ctx) => { void copyTerminalId(ctx.id).then((ok) => { if (ok) toast.success("ID copied"); else toast.error("Couldn't copy the ID."); }); } });
  registerSidebarRowMenu({ id: "session.stop", rowKinds: ["session"], group: "destructive", order: 10, destructive: false, label: "Stop agent", icon: Square,
    when: (ctx) => { const session = sessionOf(ctx); return Boolean(session?.agent && runningProgram(session)); },
    run: (ctx) => { void interruptStudioTerminal(ctx.id); } });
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
