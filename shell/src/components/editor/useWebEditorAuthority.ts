import { useEffect, useLayoutEffect } from "react";
import { getGatewayUrl } from "@/lib/gateway";
import { organizationDriveNavigationIdentity } from "@/stores/organization-drive-navigation";
import { isDirtyEditorTab, useWebEditor } from "./web-editor-store";

interface WebEditorAuthorityOptions {
  userId: string | null | undefined;
  sessionId: string | null | undefined;
  nativeCollaborationActorId: string | null | undefined;
  localAuthBypass: boolean;
}

export function useWebEditorAuthority({ userId, sessionId, nativeCollaborationActorId, localAuthBypass }: WebEditorAuthorityOptions) {
  const gatewayUrl = getGatewayUrl();
  const identity = !nativeCollaborationActorId && (userId || localAuthBypass)
    ? organizationDriveNavigationIdentity(userId, sessionId, gatewayUrl)
    : null;

  useLayoutEffect(() => {
    useWebEditor.getState().setScope(identity, gatewayUrl);
    return () => useWebEditor.getState().setScope(null, gatewayUrl);
  }, [identity, gatewayUrl]);

  const hasDraft = useWebEditor(state => state.tabs.some(isDirtyEditorTab));
  useEffect(() => {
    if (!hasDraft) return;
    const preventDiscard = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = true;
    };
    window.addEventListener("beforeunload", preventDiscard);
    return () => window.removeEventListener("beforeunload", preventDiscard);
  }, [hasDraft]);
}
