import type { ChatNavigationRecord } from "../chat-navigation/projection.js";

export type ChatRowCurrentAction = { text: string; state: "working" | "blocked" };

/** The sidebar uses fixed labels for wire categories and never reuses a previous run's topic. */
export function chatRowCurrentAction({ chat, activeRun, currentAction }: ChatNavigationRecord): ChatRowCurrentAction | undefined {
  if (chat.lifecycle !== "active" || !activeRun || !currentAction || currentAction.runId !== activeRun.runId) return undefined;
  const { kind, fileCount } = currentAction;
  if (activeRun.status === "accepted" && kind === "starting") return { text: "Starting", state: "working" };
  if (activeRun.status === "waiting_for_input" && kind === "input") return { text: "Waiting for your reply", state: "blocked" };
  if (activeRun.status === "waiting_for_approval" && kind === "approval") {
    const text = fileCount === undefined ? "Waiting for approval" : `Wants to edit ${fileCount} ${fileCount === 1 ? "file" : "files"}`;
    return { text, state: "blocked" };
  }
  if (activeRun.status !== "running") return undefined;
  switch (kind) {
    case "running": return { text: "Running", state: "working" };
    case "command": return { text: "Running a command", state: "working" };
    case "file_change": return { text: "Updating files", state: "working" };
    case "web_search": return { text: "Searching the web", state: "working" };
    default: return undefined;
  }
}
