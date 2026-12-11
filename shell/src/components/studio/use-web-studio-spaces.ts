import { useState } from "react";
import { createStudioSpacesController, useStudioSpaces } from "@matrix-os/ui/studio";
import { getShellMatrixClient } from "@/lib/matrix-client";

export function useWebStudioSpaces(userId: string | null | undefined, sessionId: string | null | undefined) {
  const [spacesController] = useState(createStudioSpacesController);
  const spaceAuthorityKey = userId && sessionId ? JSON.stringify([userId, sessionId]) : null;
  const client = spaceAuthorityKey ? getShellMatrixClient().studio.spaces : null;
  const spacesSnapshot = useStudioSpaces(spacesController, spaceAuthorityKey, client);
  return { spacesController, spacesSnapshot, spaceAuthorityKey };
}
