import { z } from "zod/v4";

/**
 * M17.3 Move to another harness (`3327:219780`) and M17.4 Always allow
 * (`3327:219876`) on phones, shared by Native and Web Mobile.
 *
 * swarm-stub: mirrors WS-4's `MoveOptionsResponseSchema`, `MoveRequestSchema`,
 * `PendingPermissionSchema` and `COMMAND_KIND_LABEL` (`@matrix-os/contracts/agents-mission`,
 * draft #4264), read leniently. Replace with the producer's when it lands (D23).
 */
const Id = z.string().min(1).max(128);
const MoveTarget = z.object({ harness: z.string().max(32), accountId: Id });

export const MobileMoveOptionSchema = z.object({
  target: MoveTarget,
  label: z.string().max(64),
  computerName: z.string().max(64),
  usageLeftPct: z.number().min(0).max(100).nullable(),
  recommended: z.boolean(),
  detail: z.string().max(120),
  disabledReason: z.string().max(120).nullable(),
});
export type MobileMoveOption = z.infer<typeof MobileMoveOptionSchema>;

const CARRY_WORD = { worktree: "worktree", brief: "brief", handoff: "handoff", children: "children", rules: "rules" } as const;

export const MobileMoveOptionsSchema = z.object({
  agentLabel: z.string().max(80),
  current: z.object({ harness: z.string().max(32), label: z.string().max(64), level: z.enum(["ok", "warn", "critical", "out"]), detail: z.string().max(120) }),
  options: z.array(MobileMoveOptionSchema).max(16),
  carries: z.array(z.object({ kind: z.enum(["worktree", "brief", "handoff", "children", "rules"]), text: z.string().max(120) })).max(5),
});
export type MobileMoveOptions = z.infer<typeof MobileMoveOptionsSchema>;

/** The Move sheet: title, what moves along, the targets and which one starts selected. */
export function moveSheetView(options: MobileMoveOptions) {
  const keeps = options.carries.map((carry) => CARRY_WORD[carry.kind]);
  const subtitle = [options.current.detail, keeps.length > 0 ? `keeps ${keeps.join(" & ")}` : null].filter(Boolean).join(" · ");
  const recommended = options.options.findIndex((option) => option.recommended && !option.disabledReason);
  const firstEnabled = options.options.findIndex((option) => !option.disabledReason);
  return {
    title: `Move ${options.agentLabel}`,
    subtitle: subtitle ? `${subtitle}.` : "",
    footer: "Old session stops last · resumable 7d.",
    defaultIndex: recommended >= 0 ? recommended : firstEnabled,
    options: options.options.map((option) => ({ title: option.label, detail: option.disabledReason ? option.detail || option.disabledReason : option.detail, disabled: option.disabledReason !== null, harness: option.target.harness })),
    /** "Move to Codex" for "Codex · Pro". */
    buttonLabel: (index: number) => {
      const option = options.options[index];
      return option ? `Move to ${option.label.split(" · ")[0]}` : "Move";
    },
  };
}

/** `agents.moves.start` input for one agent. */
export function moveRequestFor(nodeId: string, option: MobileMoveOption, clientRequestId: string) {
  return { nodeIds: [nodeId], to: { harness: option.target.harness, accountId: option.target.accountId }, setPoolPolicyHandOff: false, clientRequestId };
}

export const MOBILE_COMMAND_KIND_LABEL = {
  run_tests: "Run tests", build: "Build", lint_format: "Lint and format", install_deps_frozen: "Install dependencies · lockfile unchanged",
  install_deps: "Install dependencies", run_script: "Run a project script", git_read: "Read git state", git_commit_own_branch: "Git commit on its own branch",
  git_push_own_branch: "Git push its own branch", edit_in_worktree: "Edit files in its worktree", read_outside_worktree: "Read project files (outside worktree)",
  network_read: "Read from the network", unknown: "Unclassified command",
} as const;
type CommandKind = keyof typeof MOBILE_COMMAND_KIND_LABEL;

export const MobilePendingPermissionSchema = z.object({
  approvalId: Id,
  agentLabel: z.string().max(80),
  harness: z.string().max(32),
  computerName: z.string().max(64),
  projectLabel: z.string().max(80),
  command: z.string().max(240),
  commandKind: z.enum(Object.keys(MOBILE_COMMAND_KIND_LABEL) as [CommandKind, ...CommandKind[]]).nullable(),
  hardDeny: z.string().max(40).nullable(),
  detail: z.string().max(120),
  suggestedPrefix: z.array(z.string().max(128)).max(16),
  ruleCapReached: z.boolean(),
});
export type MobilePendingPermission = z.infer<typeof MobilePendingPermissionSchema>;

/** The Always allow sheet. `blocked` explains why no rule can be made; hard-deny kinds never become rules. */
export function alwaysAllowView(pending: MobilePendingPermission) {
  const kind = pending.commandKind ? MOBILE_COMMAND_KIND_LABEL[pending.commandKind] : "This command";
  return {
    title: `Always allow "${kind}"`,
    summary: `${kind} · ${pending.command}`,
    scopes: [
      { scope: "agent" as const, title: `For ${pending.agentLabel} only`, detail: "Follows across moves" },
      { scope: "project" as const, title: `All agents in ${pending.projectLabel}`, detail: "Project rule" },
    ],
    footer: "Approves now · 30d expiry · revocable.",
    blocked: pending.hardDeny || !pending.commandKind
      ? "This can't become a rule. Approve it each time."
      : pending.ruleCapReached ? "You have too many rules. Remove one in Settings first." : null,
  };
}

/** `agents.rules.create` input. */
export function alwaysAllowRequest(pending: MobilePendingPermission, scope: "agent" | "project") {
  return { approvalId: pending.approvalId, scope, ...(pending.suggestedPrefix.length > 0 ? { matchPrefix: pending.suggestedPrefix } : {}) };
}
