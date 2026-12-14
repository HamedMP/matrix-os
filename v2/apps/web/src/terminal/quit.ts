import type { TerminalsPort } from "@mos/client";
import { toast } from "@mos/ui/lib/toast";

import { confirmQuit } from "./end-terminal";
import { allSessions, closePane, forgetBackground, workspaceOf } from "./store";

const noticeKey = "mos.terminals.quit-notice";

export const noteTerminalsKeepRunning = () => {
  if (allSessions().length === 0 || window.localStorage.getItem(noticeKey) === "seen") return;
  window.localStorage.setItem(noticeKey, "seen");
  toast({
    id: "terminals-keep-running",
    title: "Terminals keep running after you quit",
    body: "Open Matrix again to pick up where you left off. ⌥⌘Q quits and ends local terminals.",
    tone: "info",
    durationMs: 8000,
  });
};

export const quitEndingTerminals = (terminals: TerminalsPort, key: string) => {
  confirmQuit(async () => {
    const local = workspaceOf(key);
    const tracked = new Set([...Object.values(local.panes), ...local.background].map((pane) => pane.sessionId));
    const sessions = terminals
      .facts()
      .map((fact) => fact.sessionId)
      .filter((id) => tracked.has(id) && !id.startsWith("ses_live-"));
    const results = await Promise.allSettled(
      sessions.map(async (sessionId) => {
        await terminals.end(sessionId);
        for (const pane of Object.values(local.panes)) {
          if (pane.sessionId === sessionId && workspaceOf(key).panes[pane.id]?.sessionId === sessionId)
            closePane(key, pane.id, false);
        }
        forgetBackground(key, sessionId);
      }),
    );
    if (results.some((result) => result.status === "rejected")) {
      toast({
        title: "Couldn’t end all local terminals",
        body: "Check the computer connection and try again.",
        tone: "failed",
      });
      return;
    }
    terminals.quit(true);
  });
};
