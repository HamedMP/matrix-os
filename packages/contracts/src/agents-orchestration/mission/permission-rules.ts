import { z } from "zod/v4";
import { MissionId, MissionTimestamp } from "./goals.js";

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
  commandKind: CommandKindSchema,
  matchPrefix: z.array(z.string().max(128)).max(16),
  createdVia: z.enum(["studio", "mobile_action"]),
  useCount: z.number().int().nonnegative(),
  lastUsedAt: MissionTimestamp.nullable(),
  createdAt: MissionTimestamp,
  revision: z.number().int().nonnegative(),
});
export type PermissionRule = z.infer<typeof PermissionRuleSchema>;

export const PermissionRuleCreateRequestSchema = z.strictObject({
  approvalId: MissionId,
  scope: z.enum(["agent", "project"]),
  matchPrefix: z.array(z.string().max(128)).max(16).optional(),
});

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
