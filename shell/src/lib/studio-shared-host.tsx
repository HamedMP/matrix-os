"use client";

// Host adapter (spec 2789 §19, ENG-767): Web Studio's shared-item host. A shared tab re-authorizes with the exact
// scope-bound owner read through the shell's direct collaboration client: the platform (same origin) issues a ticket for
// the scope and routes to the scope's registered owner runtime; the read itself goes to that runtime. Kept outside the
// Studio view dirs so the view-import ratchet holds.
import { useMemo, type ReactNode } from "react";
import type { CollaborationDirectApi } from "@matrix-os/ui";
import { renderStudioSharedPlaceholder, StudioSharedContext, useStudioSharedHost, type StudioSharedHost, type StudioSharedScopeRead } from "@matrix-os/ui/studio";
import { ShellSharedTerminal } from "@/components/terminal/ShellSharedTerminal";
import { SharedChatView } from "@/components/chat/SharedChatView";
import { useBrowserOrigin } from "@/hooks/useBrowserOrigin";
import { useShellCollaborationApi } from "@/lib/collaboration-organization";
import { useCollaborationOrganization } from "@/lib/collaboration-organization-state";
import { bindWebSharedTerminal } from "@/components/studio/web-shared-window";

/** `GET /api/collaboration/scopes/:scopeId` on the scope's owner runtime, abortable by the caller. */
export function readShellSharedScope(api: Pick<CollaborationDirectApi, "direct">) {
  return async (scopeId: string, signal: AbortSignal): Promise<StudioSharedScopeRead> => {
    // The runtime of the signed direct session that answered this read (checked against the platform-signed ticket at
    // exchange), taken from the same request so a reconnect afterwards can't swap it.
    const { body, runtimeId } = await api.direct.requestScope(scopeId, "GET", `/api/collaboration/scopes/${encodeURIComponent(scopeId)}`, undefined, undefined, signal);
    return { scope: body, runtimeId };
  };
}

/**
 * The per-kind shared views (spec 2789 §19). Terminal: WS-1's Team terminal viewer (ENG-570) with the exact target: the
 * tab's locator plus the verified scope's organization, and the incarnation bound on an earlier attach (restore); the
 * incarnation it attaches to is written back into the tab. Chat: WS-5's shared conversation, with the gate's verified role
 * deciding the composer and the view's unavailable report clearing through the gate. Other kinds keep the placeholder
 * until their owners' views land.
 */
export const renderShellShared: NonNullable<StudioSharedHost["renderShared"]> = (access, locator, view) => {
  // The gate only grants "ok" for the selected organization, so a verified scope always names it; refuse defensively.
  const organizationId = access.scope.organizationId;
  if (locator.kind === "chat" && organizationId) {
    return <SharedChatView scopeId={locator.scopeId} role={access.role} {...(view?.onUnavailable ? { onUnavailable: view.onUnavailable } : {})} />;
  }
  if (locator.kind !== "terminal" || !organizationId) return renderStudioSharedPlaceholder(access, locator, view);
  const team = {
    scopeId: locator.scopeId, ownerId: locator.ownerId, runtimeId: locator.runtimeId, organizationId,
    ...(locator.terminalIncarnation ? { incarnation: locator.terminalIncarnation } : {}),
  };
  return <ShellSharedTerminal scopeId={locator.scopeId} team={team} {...(view ? { onIncarnation: view.onTerminalBound } : {})} />;
};

/**
 * Provides StudioSharedContext around Web Studio's tab panels; the organization is the live verified membership.
 * `renderInvitation` / `offlinePresentation`: the Team sharing host's (useWebStudioTeamSharing, 100.7 / 100.6).
 */
export function WebStudioSharedProvider({ close, renderInvitation, offlinePresentation, children }: {
  close: (tabId: string) => void;
  children: ReactNode;
} & Pick<StudioSharedHost, "renderInvitation" | "offlinePresentation">) {
  const platformHost = useBrowserOrigin();
  const { status, organizationId } = useCollaborationOrganization();
  const api = useShellCollaborationApi(platformHost, status !== "none");
  const readScope = useMemo(() => (api ? readShellSharedScope(api) : null), [api]);
  const host = useStudioSharedHost({
    readScope,
    organizationId: status === "member" ? organizationId : null,
    organizationReady: status !== "loading",
    close,
    bindTerminalIncarnation: bindWebSharedTerminal,
    renderShared: renderShellShared,
    ...(renderInvitation ? { renderInvitation } : {}),
    ...(offlinePresentation ? { offlinePresentation } : {}),
  });
  return <StudioSharedContext.Provider value={host}>{children}</StudioSharedContext.Provider>;
}
