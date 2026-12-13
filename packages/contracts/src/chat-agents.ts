import { z } from "zod/v4";
import { CanonicalChatModelSelectionSchema, CanonicalChatRequestIdSchema, CanonicalChatResourceReferenceSchema } from "#canonical-chat";
import { IsoTimestampSchema } from "#contract-primitives";
import { canonicalBoundedText, canonicalSafeLabel } from "#canonical-chat-primitives";
import { ChatAgentIdSchema } from "#chat-agent-context";
import { ChatAgentRecipeSchema, StoredChatAgentRecipeSchema } from "#chat-agent-recipe";
import { BotRecipeRefSchema } from "#bots/bot";
import { BotSlackReviewPolicySchema } from "#bot-creation-draft";

export const ChatAgentInputFieldsSchema = z.object({
  name: canonicalSafeLabel(80, 320),
  description: z.string().trim().max(400).default(""),
  instructions: canonicalBoundedText(8_000, 24 * 1024),
  selection: CanonicalChatModelSelectionSchema,
  recipe: ChatAgentRecipeSchema.optional(),
}).strict();
export const CreateChatAgentRequestSchema = ChatAgentInputFieldsSchema.extend({
  clientRequestId: CanonicalChatRequestIdSchema,
}).strict();
export const UpdateChatAgentRequestSchema = ChatAgentInputFieldsSchema.partial().extend({
  // Patch omission must preserve the saved value; create defaults are not updates.
  description: ChatAgentInputFieldsSchema.shape.description.removeDefault().optional(),
  baseRevision: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
  archived: z.boolean().optional(),
  recipe: ChatAgentRecipeSchema.nullable().optional(),
  slackReviewPolicy: BotSlackReviewPolicySchema.optional(),
}).strict().refine((value) => Object.keys(value).length > 1, { message: "An update is required" });
export const ChatAgentFieldsSchema = ChatAgentInputFieldsSchema.safeExtend({
  recipe: StoredChatAgentRecipeSchema.optional(),
  /** Set by the server when a recipe bot is instantiated; clients never write it. */
  recipeRef: BotRecipeRefSchema.optional(),
  slackReviewPolicy: BotSlackReviewPolicySchema.optional(),
});
export const ChatAgentSchema = ChatAgentFieldsSchema.extend({
  id: ChatAgentIdSchema,
  revision: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
  archived: z.boolean(),
  createdAt: IsoTimestampSchema,
  updatedAt: IsoTimestampSchema,
}).strict();
export const ChatAgentListResponseSchema = z.object({
  enabled: z.boolean(),
  agents: z.array(ChatAgentSchema).max(100),
  /** Read-only server projection of an unfinished owned recovery; never editable Bot provenance. */
  managedCustomRecoveries: z.array(z.object({
    agentId: ChatAgentIdSchema,
    baseRevision: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
  }).strict()).max(100).optional(),
}).strict();
export type ChatAgent = z.infer<typeof ChatAgentSchema>;
export type CreateChatAgentRequest = z.infer<typeof CreateChatAgentRequestSchema>;
export type UpdateChatAgentRequest = z.infer<typeof UpdateChatAgentRequestSchema>;
export type ChatAgentListResponse = z.infer<typeof ChatAgentListResponseSchema>;

export const ChatMentionSearchResponseSchema = z.object({
  enabled: z.boolean(),
  resources: z.array(CanonicalChatResourceReferenceSchema).max(40),
}).strict();
export type ChatMentionSearchResponse = z.infer<typeof ChatMentionSearchResponseSchema>;
