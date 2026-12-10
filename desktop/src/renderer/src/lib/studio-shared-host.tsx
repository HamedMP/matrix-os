// Host adapter (spec 2789 §19, ENG-767): Electron Studio's shared-item host. A shared tab re-authorizes with the
// exact scope-bound owner read through the renderer's direct collaboration client: the platform issues a ticket for the
// scope and routes to the scope's registered owner runtime; the read itself goes to that runtime. Kept outside
// features/studio so the view-import ratchet holds.
import { useMemo, type ReactNode } from "react";
import type { CollaborationDirectApi } from "@matrix-os/ui";
import { renderStudioSharedPlaceholder, StudioSharedContext, useStudioSharedHost, type StudioSharedScopeRead } from "@matrix-os/ui/studio";
import { useDesktopCollaborationApi } from "../features/collaboration/DesktopCollaborationOrganization";
import { useConnection } from "../stores/connection";
import { bindDesktopSharedTerminal } from "../features/studio/desktop-studio-host";

/** `GET /api/collaboration/scopes/:scopeId` on the scope's owner runtime, abortable by the caller. */
export function readDesktopSharedScope(api: Pick<CollaborationDirectApi, "direct">) {
  return async (scopeId: string, signal: AbortSignal): Promise<StudioSharedScopeRead> => {
    // The runtime of the signed direct session that answered this read (checked against the platform-signed ticket at
    // exchange), taken from the same request so a reconnect afterwards can't swap it.
    const { body, runtimeId } = await api.direct.requestScope(scopeId, "GET", `/api/collaboration/scopes/${encodeURIComponent(scopeId)}`, undefined, undefined, signal);
    return { scope: body, runtimeId };
  };
}

/** Provides StudioSharedContext around Electron Studio's tab panels; the organization is the trusted core's verified one. */
export function DesktopStudioSharedProvider({ close, children }: { close: (tabId: string) => void; children: ReactNode }) {
  const platformHost = useConnection((state) => state.platformHost);
  const status = useConnection((state) => state.organizationStatus);
  const organizationId = useConnection((state) => (state.organizationStatus === "member" ? state.organizationId : null));
  const api = useDesktopCollaborationApi(platformHost, status !== "none");
  const readScope = useMemo(() => (api ? readDesktopSharedScope(api) : null), [api]);
  const host = useStudioSharedHost({
    readScope,
    organizationId,
    organizationReady: status !== "loading",
    close,
    bindTerminalIncarnation: bindDesktopSharedTerminal,
    renderShared: renderStudioSharedPlaceholder,
  });
  return <StudioSharedContext.Provider value={host}>{children}</StudioSharedContext.Provider>;
}
