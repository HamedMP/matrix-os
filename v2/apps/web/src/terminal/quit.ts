import type { TerminalsPort } from "@mos/client";
import { toast } from "@mos/ui/lib/toast";

import { allSessions, clearAll } from "./store";

const noticeKey = "mos.terminals.quit-notice";
const endTimeoutMs = 5000;

export const noteTerminalsKeepRunning = () => {
  if (allSessions().length === 0 || window.localStorage.getItem(noticeKey) === "seen") return;
  window.localStorage.setItem(noticeKey, "seen");
  toast({
    id: "terminals-keep-running",
    title: "Terminals keep running after you quit",
    body: "Open Matrix again to pick up where you left off. ⌥⌘Q quits and ends them.",
    tone: "info",
    durationMs: 8000,
  });
};

export const quitEndingTerminals = async (terminals: TerminalsPort) => {
  const ending = Promise.allSettled(allSessions().map((sessionId) => terminals.end(sessionId)));
  await Promise.race([ending, new Promise((resolve) => setTimeout(resolve, endTimeoutMs))]);
  clearAll();
  terminals.quit(true);
};
