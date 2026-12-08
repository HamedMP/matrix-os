import { expect, it } from "vitest";
import { claudeChatPermissionMode } from "../../../packages/gateway/src/chat/claude-chat-launch.js";

// Fault: a Plan mode turn launches Claude with write permissions.
it("launches Claude in its plan permission mode for a review turn, whatever the access setting", () => {
  for (const permission of ["supervised", "auto_accept_edits", "auto", "full_access"]) {
    expect(claudeChatPermissionMode(permission, "review")).toBe("plan");
  }
  expect(claudeChatPermissionMode("supervised", "default")).toBe("default");
  expect(claudeChatPermissionMode("full_access", "default")).toBe("bypassPermissions");
});
