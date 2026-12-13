import type { CollaborationScope } from "@matrix-os/contracts";

/** The shared-execution status from `GET …/chat/requests`, plus the client's pre-response state. */
export type SharedChatAiStatus =
  | "checking"
  | "available"
  | "unavailable"
  | "owner_binding_required"
  | "owner_reconnect_required";

export type SharedChatAgentReason = Exclude<SharedChatAiStatus, "available">;

export interface SharedChatComposerModel {
  /** `none`: read-only conversation without any composer (Phase 1 Viewer, spec 2789 100.9 C). */
  composer: "none" | "team" | "team+agent";
  agent: { visible: boolean; enabled: boolean; reason: SharedChatAgentReason | null };
}

/**
 * One role and capability derivation for every host that renders a shared Chat.
 * Message team is a human discussion write and never depends on the agent; Ask the
 * agent is offered only while the scope advertises it and the canonical shared
 * execution capability says it is available.
 */
export function sharedChatComposerModel({ scope, aiStatus }: {
  scope: Pick<CollaborationScope, "role" | "lifecycle" | "membershipMode" | "capabilities">;
  aiStatus: SharedChatAiStatus;
}): SharedChatComposerModel {
  const writableRole = scope.role === "owner" || scope.role === "editor";
  const shared = scope.lifecycle === "shared";
  if (!shared || !writableRole || !scope.capabilities.discuss) {
    return { composer: "none", agent: { visible: false, enabled: false, reason: null } };
  }
  if (!scope.capabilities.requestAi) {
    return { composer: "team", agent: { visible: false, enabled: false, reason: null } };
  }
  // Project members can ask as soon as the panel opens; the owner re-checks on submit.
  const enabled = aiStatus === "available" || (scope.membershipMode === "inherited" && aiStatus === "checking");
  const ownerOnlyStatus = aiStatus === "owner_reconnect_required" && scope.role !== "owner";
  const reason: SharedChatAgentReason | null = enabled ? null
    : ownerOnlyStatus ? "unavailable" : aiStatus as SharedChatAgentReason;
  return { composer: "team+agent", agent: { visible: true, enabled, reason } };
}

const ROLE_RANK: Record<CollaborationScope["role"], number> = { viewer: 0, editor: 1, owner: 2 };

/**
 * The Studio shared tab's gate verified `accessRole` against the owner before mounting the view; it is authoritative
 * for what the composer offers. It can only lower the panel's own scope: a Viewer loses every write capability, an
 * Editor loses owner management. The server still enforces each write.
 */
export function sharedChatScopeForAccessRole<Scope extends Pick<CollaborationScope, "role" | "capabilities">>(
  scope: Scope,
  accessRole: CollaborationScope["role"] | undefined,
): Scope {
  if (!accessRole || ROLE_RANK[accessRole] >= ROLE_RANK[scope.role]) return scope;
  const capabilities = accessRole === "viewer"
    ? { ...scope.capabilities, discuss: false, requestAi: false, manageMembers: false }
    : { ...scope.capabilities, manageMembers: false };
  return { ...scope, role: accessRole, capabilities };
}

/** Fixed client copy for each status. No server text reaches the user. */
export function sharedChatAgentReasonCopy(reason: SharedChatAgentReason, role: CollaborationScope["role"]): string {
  switch (reason) {
    case "checking": return "Checking the agent…";
    case "owner_reconnect_required":
      return role === "owner"
        ? "Reconnect your Claude account or API key in Settings → Agents & providers to resume AI requests."
        : UNAVAILABLE_COPY;
    case "owner_binding_required":
      return role === "owner"
        ? "Choose a supported agent for this Chat to use Ask the agent. Messages to the team still work."
        : "Waiting for the owner’s first turn. Messages to the team still work.";
    case "unavailable": return UNAVAILABLE_COPY;
  }
}

const UNAVAILABLE_COPY = "Asking the agent is unavailable right now. Messages to the team still work.";
