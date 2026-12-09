import { describe, expect, it } from "vitest";

import {
  alwaysAllowRequest,
  alwaysAllowView,
  MobileMissionActivitySchema,
  pendingPermissionFor,
  MobileMoveOptionsSchema,
  MobilePendingPermissionSchema,
  moveRequestFor,
  moveSheetView,
} from "../../packages/contracts/src/mobile.js";

const OPTIONS = MobileMoveOptionsSchema.parse({
  agentLabel: "ws9-d2-runs",
  current: { harness: "claude", label: "Claude · Max", level: "out", detail: "Out until 14:10" },
  options: [
    { target: { harness: "antigravity", accountId: "acc_ag" }, label: "Antigravity · Gemini", computerName: "Main", usageLeftPct: 4, recommended: false, detail: "96% of today used", disabledReason: "Almost out" },
    { target: { harness: "codex", accountId: "acc_codex" }, label: "Codex · Pro", computerName: "Main", usageLeftPct: 82, recommended: true, detail: "18% used · recommended", disabledReason: null },
    { target: { harness: "opencode", accountId: "acc_matrix" }, label: "OpenCode · Matrix AI credit", computerName: "Main", usageLeftPct: null, recommended: false, detail: "$4.20 left", disabledReason: null },
  ],
  carries: [{ kind: "worktree", text: "Worktree" }, { kind: "brief", text: "Brief" }],
});

describe("M17.3 Move to another harness (Figma 3327:219780)", () => {
  it("titles the sheet, says what moves along, and preselects the recommended target", () => {
    const view = moveSheetView(OPTIONS);
    expect(view.title).toBe("Move ws9-d2-runs");
    expect(view.subtitle).toBe("Out until 14:10 · keeps worktree & brief.");
    expect(view.footer).toBe("Old session stops last · resumable 7d.");
    expect(view.defaultIndex).toBe(1);
    expect(view.options.map((o) => [o.title, o.detail, o.disabled])).toEqual([
      ["Antigravity · Gemini", "96% of today used", true],
      ["Codex · Pro", "18% used · recommended", false],
      ["OpenCode · Matrix AI credit", "$4.20 left", false],
    ]);
    expect(view.buttonLabel(1)).toBe("Move to Codex");
  });

  it("builds the move request for the chosen target", () => {
    const request = moveRequestFor("node_1", OPTIONS.options[1]!, "11111111-1111-4111-8111-111111111111");
    expect(request).toEqual({ nodeIds: ["node_1"], to: { harness: "codex", accountId: "acc_codex" }, setPoolPolicyHandOff: false, clientRequestId: "11111111-1111-4111-8111-111111111111" });
  });
});

describe("M17.4 Always allow (Figma 3327:219876)", () => {
  const pending = MobilePendingPermissionSchema.parse({
    approvalId: "apr_1", agentLabel: "ux-pass", harness: "antigravity", computerName: "Main", projectLabel: "matrix-os",
    command: "pnpm vitest run tests/ui", commandKind: "run_tests", hardDeny: null, detail: "bound · 1:42 left", suggestedPrefix: ["pnpm", "vitest"], ruleCapReached: false,
  });

  it("names the command and offers this agent or the whole project", () => {
    const view = alwaysAllowView(pending);
    expect(view.title).toBe('Always allow "Run tests"');
    expect(view.summary).toBe("Run tests · pnpm vitest run tests/ui");
    expect(view.scopes).toEqual([
      { scope: "agent", title: "For ux-pass only", detail: "Follows across moves" },
      { scope: "project", title: "All agents in matrix-os", detail: "Project rule" },
    ]);
    expect(view.footer).toBe("Approves now · 30d expiry · revocable.");
    expect(view.blocked).toBeNull();
  });

  it("never offers a rule for a hard-deny kind, and says when the rule cap is reached", () => {
    expect(alwaysAllowView({ ...pending, commandKind: null, hardDeny: "git_force_push" }).blocked).toBe("This can't become a rule. Approve it each time.");
    expect(alwaysAllowView({ ...pending, ruleCapReached: true }).blocked).toBe("You have too many rules. Remove one in Settings first.");
  });
});

describe("M17.4 entry from the approval card", () => {
  it("reads pending permissions from agents.activity.get and finds the one behind an approval", () => {
    const activity = MobileMissionActivitySchema.parse({
      needsYou: [],
      approvals: [{ approvalId: "apr_1", agentLabel: "ux-pass", harness: "antigravity", computerName: "Main", projectLabel: "matrix-os", command: "pnpm vitest", commandKind: "run_tests", hardDeny: null, detail: "", suggestedPrefix: [], ruleCapReached: false }],
    });
    expect(pendingPermissionFor(activity.approvals, "apr_1")?.agentLabel).toBe("ux-pass");
    expect(pendingPermissionFor(activity.approvals, "apr_2")).toBeNull();
    expect(MobileMissionActivitySchema.parse({ needsYou: [] }).approvals).toEqual([]);
    expect(alwaysAllowRequest(activity.approvals[0]!, "project")).toEqual({ approvalId: "apr_1", scope: "project" });
  });
});
