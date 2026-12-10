import { notify } from "@/platform/notifications";
import { useWorkspace } from "@/platform/workspace";
import type { RunRef } from "./data";
import { approvalElementId, runChatId, type RunAction } from "./model";

/** Where run actions lead: the agent's window as a tab, a normal Browser tab on the result, or the chat. */

export const AGENT_TAB = "agent-browser";
export const RUNS_TAB = "browser-runs";
export const AGENT_PANEL = "browser-use.agent";

export function agentTabId(slot: string, runId: string): string {
  return `agent-browser-${slot}-${runId}`.slice(0, 160);
}

/** The agent's window as a tab (20.3 / 84.4): banner, live view, steps. One tab per run. */
export function openAgentTab(ref: RunRef): string {
  const title = ref.run.title.replace(/^Browsing\s+/i, "") || "Agent browser";
  return useWorkspace.getState().openTab({
    id: agentTabId(ref.slot, ref.run.runId), kind: AGENT_TAB, title, computer: ref.slot, params: { runId: ref.run.runId },
  });
}

export function openRunsTab(computer: string | null = null): string {
  return useWorkspace.getState().openTab({ id: "browser-runs", kind: RUNS_TAB, title: "Agents · Browsers", computer, params: {} });
}

export function navigateRun(action: RunAction, ref: RunRef): void {
  switch (action) {
    case "watch":
    case "steps":
      openAgentTab(ref);
      return;
    case "review": {
      // The agent's window with the approval card focused, so ⌘↵ answers it.
      openAgentTab(ref);
      const id = approvalElementId(ref.run.runId);
      setTimeout(() => {
        const card = document.getElementById(id);
        card?.scrollIntoView({ block: "nearest" });
        card?.focus();
      }, 80);
      return;
    }
    case "open": {
      const url = ref.run.result?.url ?? ref.run.url;
      if (!url) return;
      // A normal Browser tab on the same computer, on the owner's own profile (not the Agents profile).
      useWorkspace.getState().openTab({ kind: "browser", title: ref.run.title, computer: ref.slot, params: { url } });
      return;
    }
    case "retry": {
      const chatId = runChatId(ref.run);
      if (chatId) {
        const workspace = useWorkspace.getState();
        const existing = workspace.tabs.find((tab) => tab.kind === "chat" && tab.params.chatId === chatId);
        workspace.openTab(existing ?? { kind: "chat", title: "Chat", computer: ref.slot, params: { chatId } });
        notify({ tone: "info", title: "Ask the agent to try again", body: "Runs restart from their chat." });
      }
      return;
    }
    default:
  }
}
