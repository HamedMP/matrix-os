import { useCallback } from "react";
import { BRAIN_STUDIO_FLAG } from "@matrix-os/ui/brain-studio";
import { useStudioDesktopDestination } from "@matrix-os/ui/studio";
import { openDesktopBrainAsk } from "../features/brain/open-desktop-brain-ask";
import { desktopRegistryFlagLookup, useDesktopStudioGate } from "../features/studio/use-desktop-studio-flags";
import { useConnection } from "../stores/connection";
import { useDesktopSurfaces } from "../stores/desktop-surfaces";
import { useStudioShell } from "../stores/studio/studio-shell";

function completionOwnerKey(connection: ReturnType<typeof useConnection.getState>): string | null {
  if (connection.status !== "signed-in" || !connection.userId) return null;
  const { userId, authGeneration, platformHost, runtimeSlot } = connection;
  return JSON.stringify([userId, authGeneration, platformHost, runtimeSlot]);
}

export function useDesktopCompletionDestination() {
  const ownerSessionKey = useConnection(completionOwnerKey);
  const isSameSession = useCallback(() => ownerSessionKey !== null
    && completionOwnerKey(useConnection.getState()) === ownerSessionKey, [ownerSessionKey]);
  const enterDesktop = useCallback(() => {
    if (!isSameSession()) return false;
    useDesktopSurfaces.getState().setWorkspaceView("desktop");
    useStudioShell.getState().setView("desktop");
    return true;
  }, [isSameSession]);
  const { showDesktop, isCurrentOwner } = useStudioDesktopDestination(ownerSessionKey, enterDesktop);
  const isOwnerCurrent = useCallback(() => isCurrentOwner() && isSameSession(), [isCurrentOwner, isSameSession]);
  const showBrainAsk = useCallback(() => {
    if (!isOwnerCurrent() || useDesktopStudioGate.getState().shell !== true) return false;
    return desktopRegistryFlagLookup().isFlagOn(BRAIN_STUDIO_FLAG) && openDesktopBrainAsk();
  }, [isOwnerCurrent]);
  return { ownerSessionKey, isOwnerCurrent, showDesktop, showBrainAsk };
}
