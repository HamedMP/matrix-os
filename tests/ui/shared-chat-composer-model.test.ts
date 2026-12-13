import { describe, expect, it } from "vitest";
import {
  sharedChatAgentReasonCopy,
  sharedChatComposerModel,
  sharedChatScopeForAccessRole,
} from "../../packages/ui/src/collaboration/shared-chat-composer-model";

// Fault detected: a host or role combination that offers a write the server will
// reject, starts an AI run from a human message, or tells a collaborator to fix the
// owner's provider account.
const editorScope = {
  role: "editor" as const,
  lifecycle: "shared" as const,
  membershipMode: "direct" as const,
  capabilities: { read: true, discuss: true, manageMembers: false, requestAi: true },
};
const ownerScope = { ...editorScope, role: "owner" as const,
  capabilities: { ...editorScope.capabilities, manageMembers: true } };
const viewerScope = { ...editorScope, role: "viewer" as const,
  capabilities: { read: true, discuss: false, manageMembers: false, requestAi: false } };

describe("sharedChatComposerModel", () => {
  it("gives a Viewer no composer at all, whatever the agent status", () => {
    for (const aiStatus of ["available", "checking", "unavailable"] as const) {
      expect(sharedChatComposerModel({ scope: viewerScope, aiStatus })).toEqual({
        composer: "none", agent: { visible: false, enabled: false, reason: null },
      });
    }
  });

  it("treats an Editor without the discuss capability, or an ended share, as read only", () => {
    expect(sharedChatComposerModel({ scope: { ...editorScope,
      capabilities: { ...editorScope.capabilities, discuss: false } }, aiStatus: "available" }).composer).toBe("none");
    expect(sharedChatComposerModel({ scope: { ...editorScope, lifecycle: "revoked" }, aiStatus: "available" }).composer).toBe("none");
  });

  it("offers Message team and an enabled Ask the agent to Editors and owners when the agent is available", () => {
    for (const scope of [editorScope, ownerScope]) {
      expect(sharedChatComposerModel({ scope, aiStatus: "available" })).toEqual({
        composer: "team+agent", agent: { visible: true, enabled: true, reason: null },
      });
    }
  });

  it("keeps Message team and disables Ask the agent with the server status reason", () => {
    expect(sharedChatComposerModel({ scope: editorScope, aiStatus: "unavailable" }))
      .toEqual({ composer: "team+agent", agent: { visible: true, enabled: false, reason: "unavailable" } });
    expect(sharedChatComposerModel({ scope: editorScope, aiStatus: "owner_binding_required" }).agent)
      .toEqual({ visible: true, enabled: false, reason: "owner_binding_required" });
    expect(sharedChatComposerModel({ scope: ownerScope, aiStatus: "owner_reconnect_required" }).agent)
      .toEqual({ visible: true, enabled: false, reason: "owner_reconnect_required" });
    expect(sharedChatComposerModel({ scope: editorScope, aiStatus: "checking" }).agent)
      .toEqual({ visible: true, enabled: false, reason: "checking" });
  });

  it("never gives a collaborator the owner reconnect reason", () => {
    expect(sharedChatComposerModel({ scope: editorScope, aiStatus: "owner_reconnect_required" }).agent.reason)
      .toBe("unavailable");
    expect(sharedChatAgentReasonCopy("owner_reconnect_required", "editor")).not.toMatch(/Reconnect|Settings/);
    expect(sharedChatAgentReasonCopy("owner_reconnect_required", "owner")).toMatch(/Agents & providers/);
  });

  it("allows Message team without any agent when the scope does not advertise AI requests", () => {
    expect(sharedChatComposerModel({ scope: { ...editorScope,
      capabilities: { ...editorScope.capabilities, requestAi: false } }, aiStatus: "unavailable" }))
      .toEqual({ composer: "team", agent: { visible: false, enabled: false, reason: null } });
  });

  it("lets project members ask while the first status check is pending", () => {
    expect(sharedChatComposerModel({ scope: { ...editorScope, membershipMode: "inherited" }, aiStatus: "checking" }).agent)
      .toEqual({ visible: true, enabled: true, reason: null });
  });

  // The Studio shared tab's gate role is authoritative for what the composer offers; it can only lower the panel's.
  it("lowers the panel's scope to the gate's role and never raises it", () => {
    const asViewer = sharedChatScopeForAccessRole(editorScope, "viewer");
    expect(asViewer).toMatchObject({ role: "viewer", capabilities: { read: true, discuss: false, requestAi: false, manageMembers: false } });
    expect(sharedChatComposerModel({ scope: asViewer, aiStatus: "available" }).composer).toBe("none");
    expect(sharedChatScopeForAccessRole(viewerScope, "owner")).toBe(viewerScope);
    expect(sharedChatScopeForAccessRole(ownerScope, "editor")).toMatchObject({ role: "editor",
      capabilities: { discuss: true, requestAi: true, manageMembers: false } });
    expect(sharedChatScopeForAccessRole(editorScope, undefined)).toBe(editorScope);
  });

  it("uses fixed copy that keeps Message team usable", () => {
    expect(sharedChatAgentReasonCopy("unavailable", "editor"))
      .toBe("Asking the agent is unavailable right now. Messages to the team still work.");
    expect(sharedChatAgentReasonCopy("owner_binding_required", "editor")).toMatch(/owner’s first turn/);
  });
});
