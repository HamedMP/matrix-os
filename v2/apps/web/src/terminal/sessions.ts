import type { NewTerminal, TerminalsPort } from "@mos/client";
import type { SessionId } from "@mos/contracts";

import { updatePane, workspaceOf } from "./store";

const starting = new Map<string, Promise<SessionId>>();

export const startSession = (terminals: TerminalsPort, key: string, paneId: string, input: NewTerminal) => {
  const pending = starting.get(paneId);
  if (pending) return pending;
  const started = terminals
    .start(input)
    .then(async (sessionId) => {
      if (!workspaceOf(key).panes[paneId]) {
        await terminals.end(sessionId);
        return sessionId;
      }
      updatePane(key, paneId, { sessionId });
      return sessionId;
    })
    .finally(() => starting.delete(paneId));
  starting.set(paneId, started);
  return started;
};
