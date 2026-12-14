import { TerminalsError, type TerminalsPort } from "@mos/client";
import { toast } from "@mos/ui/lib/toast";

import { updatePane, workspaceOf } from "./store";

export const renamePane = (terminals: TerminalsPort | null, key: string, paneId: string, name: string) => {
  const clean = name
    .replaceAll(/\p{Cc}/gu, "")
    .trim()
    .slice(0, 120);
  const pane = workspaceOf(key).panes[paneId];
  if (!clean || !pane) return;
  if (!terminals) {
    toast({ title: "Reconnect to rename this terminal", tone: "failed" });
    return;
  }
  if (pane.sessionId?.startsWith("ses_live-")) {
    if (clean.length > 80) {
      toast({ title: "Use at most 80 characters for a live tab", tone: "failed" });
      return;
    }
    void terminals.rename(pane.sessionId, clean).catch((error: unknown) => {
      if (!(error instanceof Error)) throw error;
      toast({ title: "Could not rename this live tab", body: "Check the Space and try again.", tone: "failed" });
    });
    return;
  }
  updatePane(key, paneId, { name: clean });
  if (!pane.sessionId) return;
  terminals.rename(pane.sessionId, clean).catch((error: unknown) => {
    if (!(error instanceof TerminalsError)) throw error;
    if (error.reason === "unavailable") return;
    toast({ title: `Could not rename ${clean}`, body: "The name is kept on this computer only.", tone: "failed" });
  });
};
