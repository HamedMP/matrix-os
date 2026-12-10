"use client";

// Host adapter (spec 2789 §19, ENG-767): Web Studio's shared-item host. A shared tab re-authorizes with the exact
// scope-bound owner read through the shell's direct collaboration client: the platform (same origin) issues a ticket for
// the scope and routes to the scope's registered owner runtime; the read itself goes to that runtime. Kept outside the
// Studio view dirs so the view-import ratchet holds.
import { useMemo, type ReactNode } from "react";
import type { CollaborationDirectApi } from "@matrix-os/ui";
import { renderStudioSharedPlaceholder, StudioSharedContext, useStudioSharedHost, type StudioSharedScopeRead } from "@matrix-os/ui/studio";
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

/** Provides StudioSharedContext around Web Studio's tab panels; the organization is the live verified membership. */
export function WebStudioSharedProvider({ close, children }: { close: (tabId: string) => void; children: ReactNode }) {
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
    renderShared: renderStudioSharedPlaceholder,
  });
  return <StudioSharedContext.Provider value={host}>{children}</StudioSharedContext.Provider>;
}
