import { z } from "zod/v4";
import { canonicalBoundedText } from "#canonical-chat-primitives";

export const SLACK_RULE_ACTIVITY_LABEL = "Managing Slack summary rules";

/** Rule changes are presented by their committed receipt. Tool activity is progress only. */
export function isSlackRuleActivity(driverKind: string, label: string): boolean {
    return driverKind === "matrix_bot" && label === SLACK_RULE_ACTIVITY_LABEL;
}

export const SlackRuleDefinitionSchema = z.object({
    trigger: z.enum(["new_message", "owner_mention"]),
    cadence: z.discriminatedUnion("kind", [
        z.object({ kind: z.literal("immediate") }).strict(),
        z.object({ kind: z.literal("coalesce"), seconds: z.number().int().min(10).max(3600) }).strict(),
    ]),
    focus: canonicalBoundedText(1000, 4000),
    language: z.string().min(2).max(64).regex(/^[\p{L}][\p{L} -]*$/u),
}).strict();
export const SlackWorkspaceRuleDefinitionSchema = SlackRuleDefinitionSchema.extend({
    cadence: z.strictObject({ kind: z.literal("immediate") }),
});
const id = z.string().regex(/^srule_[a-f0-9]{32}$/);
export const SlackWorkspaceRuleIdSchema = z.string().regex(/^swrule_[a-f0-9]{32}$/);
const anyRuleId = z.union([id, SlackWorkspaceRuleIdSchema]);
const sourceId = z.string().regex(/^slack_enrolled_[a-f0-9]{32}$/);
export const SlackRuleDraftIdSchema = z.string().regex(/^[a-f0-9]{12}$/);
export const SLACK_RULE_DRAFT_HEADER = "Slack summary rule draft.\n";
export const SLACK_RULE_DRAFT_TTL_MINUTES = 15;
const verifiedChannels = z.array(z.strictObject({
    id: z.string().regex(/^[CG][A-Z0-9]{2,63}$/),
    name: z.string().min(1).max(80).regex(/^[^\s\p{C}#<>&]+$/u),
})).max(12);
export const SlackWorkspaceRuleSelectionSchema = z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("all_eligible"), exclude: verifiedChannels }),
    z.strictObject({ kind: z.literal("selected"), channels: verifiedChannels.min(1) }),
]);
export const SlackRuleDraftPreviewSchema = z.strictObject({
    draftId: SlackRuleDraftIdSchema,
    operation: z.enum(["create", "update"]),
    source: z.string().min(1).max(81),
    workspaceScope: SlackWorkspaceRuleSelectionSchema.optional(),
    stateAfterSave: z.enum(["active", "paused"]),
    definition: SlackRuleDefinitionSchema,
    destination: z.literal("This private Matrix Chat"),
    expiresAt: z.iso.datetime(),
});
export function slackRuleDraftReply(draftId: string, decision: "save" | "cancel") {
    return `${decision === "save" ? "Save" : "Cancel"} Slack rule ${draftId}`;
}
const instruction = canonicalBoundedText(8000, 16000);
const revision = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const channelNames = z.array(z.string().regex(/^[\p{L}\p{N}_-]{1,80}$/u)).max(12)
    .refine(names => new Set(names.map(name => name.toLowerCase())).size === names.length, "Use distinct channel names");
const workspaceSelection = z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("all_eligible"), exclude: channelNames }),
    z.strictObject({ kind: z.literal("selected"), channels: channelNames.refine(names => names.length > 0, "Select at least one channel") }),
]);
export const SlackRuleOperationSchema = z.discriminatedUnion("operation", [
    z.object({ operation: z.literal("list") }).strict(),
    z.object({ operation: z.literal("get"), ruleId: anyRuleId }).strict(),
    z.object({ operation: z.literal("create"), sourceId, definition: SlackRuleDefinitionSchema, ownerInstruction: instruction }).strict(),
    z.object({ operation: z.literal("update"), ruleId: id, baseRevision: revision, definition: SlackRuleDefinitionSchema, ownerInstruction: instruction }).strict(),
    z.object({
        operation: z.literal("preview"), sourceId, ruleId: id.optional(), baseRevision: revision.optional(),
        definition: SlackRuleDefinitionSchema, ownerInstruction: instruction,
    }).strict().refine(value => (value.ruleId === undefined) === (value.baseRevision === undefined), "Supply ruleId and baseRevision together"),
    z.strictObject({
        operation: z.literal("preview_workspace_scope"),
        teamId: z.string().regex(/^T[A-Z0-9]{2,63}$/).optional(),
        selection: workspaceSelection,
        definition: SlackWorkspaceRuleDefinitionSchema.optional(),
        ruleId: SlackWorkspaceRuleIdSchema.optional(),
        baseRevision: revision.optional(),
        ownerInstruction: instruction,
    }).refine(value => (value.ruleId === undefined) === (value.baseRevision === undefined) && (!value.ruleId || !!value.definition),
        "Supply both edit fields with a complete workspace definition"),
    z.strictObject({ operation: z.literal("confirm"), draftId: SlackRuleDraftIdSchema, ownerInstruction: instruction }),
    z.strictObject({ operation: z.literal("cancel_draft"), draftId: SlackRuleDraftIdSchema, ownerInstruction: instruction }),
    ...(["pause", "resume", "delete"] as const).map(operation => z.object({ operation: z.literal(operation), ruleId: anyRuleId, baseRevision: revision, ownerInstruction: instruction }).strict()),
]);
export type SlackRuleDefinition = z.infer<typeof SlackRuleDefinitionSchema>;
export type SlackWorkspaceRuleSelection = z.infer<typeof SlackWorkspaceRuleSelectionSchema>;
export type SlackRuleOperation = z.infer<typeof SlackRuleOperationSchema>;

export const SLACK_RULE_PILOT_LIMITS={currentRulesPerBotEnrollment:1,retainedEnrollmentsPerBot:16,summariesPerUtcDay:25,pending:100,concurrent:1,batchSources:32,groupingScope:"thread"} as const;
