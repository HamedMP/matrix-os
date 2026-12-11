"use client";

import { Columns2, Pencil, PanelTopOpen, X, Hash, UserRoundCog } from "lucide-react";
import { toast } from "sonner";
import { StudioComputerIdSchema } from "@matrix-os/contracts/studio";
import { registerSidebarResumeMenu } from "@matrix-os/ui/agents";
import { getShellMatrixClient, SHELL_DOCUMENT_SLOT } from "@/lib/matrix-client";
import {
  registerTerminalPinMenu, registerSidebarRowMenu, sidebarRowMenus, type RowMenuContext, type SessionSummaryLike, copyTerminalId, requestSidebarRename,
  openAccountPool, presenceLimitAction, type StudioTerminalPresence,
} from "@matrix-os/ui/studio";
import { studioTerminalTabRequest as tabRequest } from "@/lib/studio-terminal-host";
import { openWebTerminalBeside, openWebTerminalRef } from "./use-web-studio-terminals";

/** Raised by the row menu's Rename; Web Studio opens the terminal's header field (same path as F2). */
export const WEB_TERMINAL_RENAME_EVENT = "matrix:studio-terminal-rename";

let sessions: readonly SessionSummaryLike[] = [];
let currentComputerId = "computer:primary";
let onChanged: () => void = () => undefined;
let closeTerminal: ((context: RowMenuContext) => void) | undefined;

/** Web Studio hands the menu its live terminals (with event status), computer and refresh, before it renders. */
export function setWebTerminalRowMenuState(computerId: string, live: readonly SessionSummaryLike[], refresh?: () => void, agentOf?: (name: string) => string | null, presenceOf?: (name: string) => StudioTerminalPresence | null, onClose?: (context: RowMenuContext) => void): void {
  currentComputerId = computerId;
  closeTerminal = onClose;
  sessions = live;
  if (refresh) onChanged = refresh;
  if (agentOf) liveAgentOf = agentOf;
  if (presenceOf) livePresenceOf = presenceOf;
}

/** The running agent by terminal (herdr facts); Web sessions carry no agent name for the End card. */
let liveAgentOf: (name: string) => string | null = () => null;
/** The terminal's live presence (herdr facts), for "Choose another account" at a usage limit. */
let livePresenceOf: (name: string) => StudioTerminalPresence | null = () => null;
const limitOf = (ctx: RowMenuContext) => (sessionOf(ctx) ? presenceLimitAction(livePresenceOf(ctx.id)) : null);

const sessionOf = (ctx: RowMenuContext) => (ctx.computerId === currentComputerId ? sessions.find((session) => session.name === ctx.id) : undefined);
export function readWebReportedAgentTitle(context: RowMenuContext): string | undefined {
  const session = sessionOf(context);
  if (!session || session.status !== "active" || session.incarnation !== context.incarnation || !liveAgentOf(context.id)) return;
  return session.title || "Agent session";
}
export function registerWebTerminalRowMenu(): void {
  if (sidebarRowMenus.get("web.session.open")) return;
  registerSidebarRowMenu({ id: "web.session.open", rowKinds: ["session"], group: "open", order: 10, label: "Open in new tab", icon: PanelTopOpen, when: (ctx) => Boolean(sessionOf(ctx)), run: (ctx) => openWebTerminalRef(ctx.id) });
  registerSidebarRowMenu({ id: "web.session.open-side", rowKinds: ["session"], group: "open", order: 20, label: "Open to the side", icon: Columns2, when: (ctx) => Boolean(sessionOf(ctx)), run: (ctx) => openWebTerminalBeside(ctx.id) });
  registerSidebarRowMenu({ id: "web.session.rename", rowKinds: ["session"], group: "open", order: 30, label: "Rename", icon: Pencil, when: (ctx) => Boolean(sessionOf(ctx)),
    // Hamed 2026-12-10: the sidebar row itself becomes the name field (Enter saves, Escape cancels).
    run: (ctx) => { requestSidebarRename(ctx.id); } });
  // Launch item: an agent at a usage limit offers its harness's Account pool (Settings › Agents & providers).
  registerSidebarRowMenu({ id: "web.session.account-pool", rowKinds: ["session"], group: "open", order: 40, label: "Choose another account", icon: UserRoundCog, when: (ctx) => Boolean(limitOf(ctx)),
    run: (ctx) => { const limit = limitOf(ctx); if (limit) openAccountPool(limit.harness); } });
  registerSidebarResumeMenu("web.session.resume", async (computerId, request, signal) => {
    if (!computerId.startsWith("computer:") || !StudioComputerIdSchema.safeParse(computerId).success) return null;
    const source = window.location.href;
    // The Studio display id for this document can differ from its served runtime slot.
    const slot = computerId === currentComputerId ? SHELL_DOCUMENT_SLOT : computerId.slice("computer:".length);
    const result = await getShellMatrixClient().computer(slot).agents.sessions.resumeCommand(request, { signal });
    return window.location.href === source ? result : null;
  });
  registerSidebarRowMenu({ id: "web.session.copy-id", rowKinds: ["session"], group: "open", order: 80, label: "Copy ID", icon: Hash, when: (ctx) => Boolean(sessionOf(ctx)),
    run: (ctx) => { void copyTerminalId(ctx.id).then((ok) => { if (ok) toast.success("ID copied"); else toast.error("Couldn't copy the ID."); }); } });
  registerTerminalPinMenu("web.session", sessionOf, (ctx, pinned, baseRevision) => {
    void tabRequest(ctx.id, "/ui-state", "PATCH", { pinned, baseRevision }).then(ok => {
      if (!ok) toast.error("Couldn't update the pin. Refresh the session and try again.");
      onChanged();
    });
  });
  registerSidebarRowMenu({ id: "web.session.close", rowKinds: ["session"], group: "destructive", label: "Close terminal", icon: X,
    when: (ctx) => !!closeTerminal && ctx.computerId === currentComputerId && !!ctx.incarnation,
    run: (ctx) => closeTerminal?.(ctx) });
}

// Registered when Web Studio loads this module, so the first right-click already has its items.
registerWebTerminalRowMenu();
