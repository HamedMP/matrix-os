import { TerminalWorkspaceIdSchema } from "@matrix-os/contracts";
import { useCallback, useState } from "react";

import { useMobileClient } from "@/lib/client";
import { twoWordShellSessionName } from "@/lib/shell-session-names";

/** The workspace of a terminal session ref (`workspaceId:tabId`), or null for anything else. */
export function terminalWorkspaceOf(sessionId: string): string | null {
  const [workspaceId, tabId, extra] = sessionId.split(":");
  if (!workspaceId || !tabId || extra !== undefined) return null;
  return TerminalWorkspaceIdSchema.safeParse(workspaceId).success ? workspaceId : null;
}

/** M3.5 New tab: a terminal tab beside the open session, in the same workspace, then opened. */
export function useNewTabBeside(computerId: string, workspaceId: string | null, onOpened: (sessionRef: string) => void) {
  const client = useMobileClient();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const open = useCallback(async () => {
    if (!workspaceId) return;
    setBusy(true);
    setFailed(false);
    let ref: string | null = null;
    try {
      ref = await client.computer(computerId).terminals.create(twoWordShellSessionName(), workspaceId);
    } catch (error: unknown) {
      console.warn("[session] new tab failed", error instanceof Error ? error.name : typeof error);
      setFailed(true);
    }
    setBusy(false);
    if (ref) onOpened(ref);
  }, [client, computerId, workspaceId, onOpened]);
  return { open, busy, failed };
}
