import { z } from "zod/v4";
import { MissionId, MissionTimestamp } from "#agents-orchestration/mission/goals";

/** Standing permission rules (85.8, 85.9). Hard-deny kinds can never become a rule. */

export const COMMAND_KINDS = [
  "run_tests", "build", "lint_format", "install_deps_frozen", "install_deps", "run_script", "git_read", "git_commit_own_branch",
  "git_push_own_branch", "edit_in_worktree", "read_outside_worktree", "network_read", "unknown",
] as const;
export const CommandKindSchema = z.enum(COMMAND_KINDS);
export type CommandKind = z.infer<typeof CommandKindSchema>;

export const HARD_DENY_KINDS = ["git_push_protected", "git_merge_pr", "git_force_push", "deploy_publish", "kill_pattern", "secrets_change", "spend_money"] as const;
export const HardDenyKindSchema = z.enum(HARD_DENY_KINDS);

export const PermissionRuleSchema = z.strictObject({
  id: MissionId,
  scope: z.enum(["agent", "project"]),
  /** The agent label or project root the rule is bound to. */
  scopeLabel: z.string().max(140),
  /** The agent whose prompt the rule was made from. */
  originLabel: z.string().max(80),
  commandKind: CommandKindSchema,
  matchPrefix: z.array(z.string().max(128)).max(16),
  createdVia: z.enum(["studio", "mobile_action"]),
  useCount: z.number().int().nonnegative(),
  lastUsedAt: MissionTimestamp.nullable(),
  createdAt: MissionTimestamp,
  /** 30 days after the last use (MC-5.7). */
  expiresAt: MissionTimestamp,
  revision: z.number().int().nonnegative(),
});
export type PermissionRule = z.infer<typeof PermissionRuleSchema>;

/** Plain names for the server-classified kinds; the UI never shows the enum. */
export const COMMAND_KIND_LABEL: Record<CommandKind, string> = {
  run_tests: "Run tests", build: "Build", lint_format: "Lint and format", install_deps_frozen: "Install dependencies · lockfile unchanged",
  install_deps: "Install dependencies", run_script: "Run a project script", git_read: "Read git state", git_commit_own_branch: "Git commit on its own branch",
  git_push_own_branch: "Git push its own branch", edit_in_worktree: "Edit files in its worktree", read_outside_worktree: "Read project files (outside worktree)",
  network_read: "Read from the network", unknown: "Unclassified command",
};

export const PermissionRuleCreateRequestSchema = z.strictObject({
  approvalId: MissionId,
  scope: z.enum(["agent", "project"]),
  matchPrefix: z.array(z.string().max(128)).max(16).optional(),
});
export type PermissionRuleCreateRequest = z.infer<typeof PermissionRuleCreateRequestSchema>;

/** A pending permission approval as the Activity card shows it (85.8). */
export const PendingPermissionSchema = z.strictObject({
  approvalId: MissionId,
  agentLabel: z.string().max(80),
  harness: z.string().max(32),
  computerName: z.string().max(64),
  projectLabel: z.string().max(80),
  /** The command as the harness gave it, bounded ("pnpm vitest run tests/ui/agents"). */
  command: z.string().max(240),
  /** Null for a hard-deny kind. */
  commandKind: CommandKindSchema.nullable(),
  hardDeny: HardDenyKindSchema.nullable(),
  /** "bound · 1:42 left", "no rule for matrix-os". */
  detail: z.string().max(120),
  suggestedPrefix: z.array(z.string().max(128)).max(16),
  /** Above the rule cap, Always allow is disabled (MC-5.7). */
  ruleCapReached: z.boolean(),
});
export type PendingPermission = z.infer<typeof PendingPermissionSchema>;

/** Counts-only hint after repeated prompts of one kind (MC-5.3); no model call. */
export const RuleSuggestionSchema = z.strictObject({
  approvalId: MissionId,
  agentLabel: z.string().max(80),
  commandKind: CommandKindSchema,
  count: z.number().int().positive(),
});

export const ApprovalsTodayRowSchema = z.strictObject({
  agentLabel: z.string().max(80),
  harness: z.string().max(32),
  /** "9 asked · 7 Run tests", "1 Push to main · denied". */
  summary: z.string().max(120),
});

export const NEEDS_YOU_KINDS = ["question", "permission", "auth", "out_of_usage", "stalled", "deadlock", "maybe_input"] as const;

/** One blocked state in Activity › Needs you (85.11, MC-7). `maybe_input` is a guess and never acts. */
export const NeedsYouItemSchema = z.strictObject({
  id: MissionId,
  kind: z.enum(NEEDS_YOU_KINDS),
  nodeId: MissionId,
  agentLabel: z.string().max(80),
  harness: z.string().max(32),
  computerName: z.string().max(64),
  title: z.string().max(160),
  detail: z.string().max(160),
  /** The harness or target named on the action ("Sign in to Codex", "Move to Codex"). */
  actionTarget: z.string().max(40).nullable(),
  at: MissionTimestamp,
});
export type NeedsYouItem = z.infer<typeof NeedsYouItemSchema>;

export const MissionActivitySchema = z.strictObject({
  suggestion: RuleSuggestionSchema.nullable(),
  approvals: z.array(PendingPermissionSchema).max(50),
  today: z.array(ApprovalsTodayRowSchema).max(20),
  ruleCount: z.number().int().nonnegative(),
  ruleUses: z.number().int().nonnegative(),
  needsYou: z.array(NeedsYouItemSchema).max(100),
});
export type MissionActivity = z.infer<typeof MissionActivitySchema>;

export const PermissionRuleRevokeRequestSchema = z.strictObject({ ruleId: MissionId, baseRevision: z.number().int().nonnegative() });

export const PermissionRuleEventSchema = z.strictObject({
  id: MissionId,
  ruleId: MissionId,
  kind: z.enum(["created", "used", "revoked", "expired"]),
  commandKind: CommandKindSchema,
  at: MissionTimestamp,
});
export type PermissionRuleEvent = z.infer<typeof PermissionRuleEventSchema>;

export const PermissionRulesResponseSchema = z.strictObject({
  rules: z.array(PermissionRuleSchema).max(200),
  hardDeny: z.array(HardDenyKindSchema).max(HARD_DENY_KINDS.length),
  audit: z.array(PermissionRuleEventSchema).max(100),
});
export type PermissionRulesResponse = z.infer<typeof PermissionRulesResponseSchema>;
