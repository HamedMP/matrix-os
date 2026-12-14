import { TerminalsError, type TerminalsPort } from "@mos/client";
import { toast } from "@mos/ui/lib/toast";

import { updatePane, workspaceOf } from "./store";

export const renamePane = (terminals: TerminalsPort, key: string, paneId: string, name: string) => {
  const clean = name
    .replaceAll(/\p{Cc}/gu, "")
    .trim()
    .slice(0, 120);
  const pane = workspaceOf(key).panes[paneId];
  if (!clean || !pane) return;
  updatePane(key, paneId, { name: clean });
  if (!pane.sessionId) return;
  terminals.rename(pane.sessionId, clean).catch((error: unknown) => {
    if (!(error instanceof TerminalsError)) throw error;
    if (error.reason === "unavailable") return;
    toast({ title: `Could not rename ${clean}`, body: "The name is kept on this computer only.", tone: "failed" });
  });
};
