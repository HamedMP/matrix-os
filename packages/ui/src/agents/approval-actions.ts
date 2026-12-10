import type { ActivityInboxItem, AgentApproval, ApprovalDecision } from "@matrix-os/contracts/agents-orchestration";
import { AgentsClientError, type AgentsClient } from "./agents-client.js";
import { inboxComputerUnavailable, type ComputerInboxState } from "./inbox-model.js";
import { randomRequestId } from "./request-id.js";

type TerminalApprovalItem = ActivityInboxItem & { target: Extract<ActivityInboxItem["target"], { kind: "approval" }> };

/** The single open approval named by this pane on this computer, if the inbox has a current answer. */
export function pendingTerminalApproval(
  computers: readonly ComputerInboxState[],
  target: { runtimeSlot: string; workspaceId: string; tabId: string },
): TerminalApprovalItem | null {
  const computer = computers.find((entry) => entry.computerId === target.runtimeSlot);
  if (!computer || computer.status !== "ready" || inboxComputerUnavailable(computer)) return null;

  const matches = Object.values(computer.items).filter((item): item is TerminalApprovalItem =>
    item.source === "approval" && item.kind === "approval" && item.state === "open" && item.target.kind === "approval"
      && item.target.workspaceId === target.workspaceId && item.target.tabId === target.tabId,
  );
  return matches.length === 1 ? matches[0]! : null;
}

/** Submit the exact approval the person saw. A stale response keeps the winning approval on the client error. */
export function decideDisplayedApproval(client: Pick<AgentsClient, "approvals">, approval: AgentApproval, decision: ApprovalDecision, device: string) {
  if (approval.state !== "pending" || !approval.options.some((option) => option.decision === decision)) {
    return Promise.reject(new AgentsClientError("invalid_request"));
  }
  return client.approvals.decide(approval.id, {
    decision, actionDigest: approval.actionDigest, sessionGeneration: approval.sessionGeneration,
    revision: approval.revision, clientRequestId: randomRequestId(), device,
  });
}

/** Inline Approve uses this after loading and showing the offer from the pane's own computer. */
export function approveOnce(client: Pick<AgentsClient, "approvals">, approval: AgentApproval, device: string) {
  return decideDisplayedApproval(client, approval, "allow_once", device);
}
