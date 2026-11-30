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
const id = z.string().regex(/^srule_[a-f0-9]{32}$/);
const sourceId = z.string().regex(/^slack_enrolled_[a-f0-9]{32}$/);
export const SlackRuleDraftIdSchema = z.string().regex(/^[a-f0-9]{12}$/);
export const SLACK_RULE_DRAFT_HEADER = "Slack summary rule draft.\n";
export const SLACK_RULE_DRAFT_TTL_MINUTES = 15;
export const SlackRuleDraftPreviewSchema = z.strictObject({
    draftId: SlackRuleDraftIdSchema,
    operation: z.enum(["create", "update"]),
    source: z.string().min(1).max(81),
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
export const SlackRuleOperationSchema = z.discriminatedUnion("operation", [
    z.object({ operation: z.literal("list") }).strict(),
    z.object({ operation: z.literal("get"), ruleId: id }).strict(),
    z.object({ operation: z.literal("create"), sourceId, definition: SlackRuleDefinitionSchema, ownerInstruction: instruction }).strict(),
    z.object({ operation: z.literal("update"), ruleId: id, baseRevision: revision, definition: SlackRuleDefinitionSchema, ownerInstruction: instruction }).strict(),
    z.object({
        operation: z.literal("preview"), sourceId, ruleId: id.optional(), baseRevision: revision.optional(),
        definition: SlackRuleDefinitionSchema, ownerInstruction: instruction,
    }).strict().refine(value => (value.ruleId === undefined) === (value.baseRevision === undefined), "Supply ruleId and baseRevision together"),
    z.strictObject({ operation: z.literal("confirm"), draftId: SlackRuleDraftIdSchema, ownerInstruction: instruction }),
    z.strictObject({ operation: z.literal("cancel_draft"), draftId: SlackRuleDraftIdSchema, ownerInstruction: instruction }),
    ...(["pause", "resume", "delete"] as const).map(operation => z.object({ operation: z.literal(operation), ruleId: id, baseRevision: revision, ownerInstruction: instruction }).strict()),
]);
export type SlackRuleDefinition = z.infer<typeof SlackRuleDefinitionSchema>;
export type SlackRuleOperation = z.infer<typeof SlackRuleOperationSchema>;

export const SLACK_RULE_PILOT_LIMITS={currentRulesPerBotEnrollment:1,retainedEnrollmentsPerBot:16,summariesPerUtcDay:25,pending:100,concurrent:1,batchSources:32,groupingScope:"thread"} as const;
