// Who may use the spawn primitives where (spec 2772: "owner; delegated agent
// principals only for their own space"). A space is one terminal workspace.
import type { Context } from "hono";
import type { TerminalRef, TerminalWorkspace } from "@matrix-os/contracts";
import { isInteractiveOwnerPrincipal, type RequestPrincipal } from "../request-principal.js";

/**
 * Whether the caller is the owner in person: a platform session (JWT or verified
 * browser proxy), or the only caller there is in local development without auth.
 * Every other credential that resolves to the owner is an agent's: the local
 * terminal-agent token, a run bearer (Matrix MCP, Hermes), the runtime bearer.
 * An unknown kind of credential is an agent's too, so it starts confined.
 */
export function isOwnerSession(c: Context, principal: RequestPrincipal): boolean {
  return isInteractiveOwnerPrincipal(c, principal) || principal.source === "dev-default";
}

/** The space an agent caller works in: the workspace of the terminal it runs in. */
export interface AgentSpace {
  workspaceId: string;
  incarnation?: string;
  /** The project new terminals in this space belong to; none for the main workspace. */
  projectId?: string;
}

/** The space of `self`, or null when `self` is not a running owner terminal. */
export function agentSpace(workspaces: readonly TerminalWorkspace[], self: TerminalRef | undefined): AgentSpace | null {
  if (!self) return null;
  const workspace = workspaces.find((candidate) => candidate.id === self.workspaceId);
  const tab = workspace?.tabs.find((candidate) => candidate.id === self.tabId);
  if (!workspace || !tab || tab.accessScope !== "owner" || tab.status === "exited" || tab.status === "failed") return null;
  return {
    workspaceId: workspace.id,
    ...(tab.incarnation ? { incarnation: tab.incarnation } : {}),
    ...(workspace.scope === "project" ? { projectId: workspace.projectId } : {}),
  };
}
