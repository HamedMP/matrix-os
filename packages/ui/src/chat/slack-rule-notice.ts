import {
  SLACK_RULE_DRAFT_HEADER, SLACK_RULE_DRAFT_TTL_MINUTES, SlackRuleDefinitionSchema, SlackRuleDraftPreviewSchema,
  SlackWorkspaceRuleSelectionSchema, slackRuleDraftReply, type CanonicalChatMessage,
} from "@matrix-os/contracts";
import { SLACK_REVIEW_NOTICE_HEADER, SlackChannelMetadataSchema } from "@matrix-os/contracts/slack-bridge";
import { z } from "zod/v4";

const operationLabels = {
  create: "created",
  update: "updated",
  pause: "paused",
  resume: "resumed",
  delete: "deleted",
} as const;

const receiptHeader = /^Slack summary rule (create|update|pause|resume|delete) committed\.(?:\r?\n|$)/;
const receiptSchema = z.object({
  ...SlackRuleDefinitionSchema.shape,
  ruleId: z.string().regex(/^(?:srule|swrule)_[a-f0-9]{32}$/),
  revision: z.number().int().positive(),
  state: z.enum(["active", "paused", "deleted"]),
  source: z.string().max(81),
  channelId: SlackChannelMetadataSchema.shape.id.optional(),
  workspaceScope: SlackWorkspaceRuleSelectionSchema.optional(),
  destination: z.literal("This private Matrix Chat"),
  enabledAfter: z.iso.datetime(),
});
const unavailable = { title: "Slack summary rule details unavailable." };

export interface SlackRuleNotice {
  title: string;
  detail?: string;
  plainText?: true;
  sourceUrl?: string;
}

export const slackReviewFailureNotice = {
  title: "Slack PR review",
  detail: "I couldn't finish this Slack PR review. No verdict was posted.",
} as const;

const legacyReviewFailure = "I couldn't complete this PR review. Check the repository access and whether GitHub can provide the full diff.";

function readableDuration(seconds: number): string {
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  return [minutes ? `${minutes} min` : "", rest ? `${rest} sec` : ""].filter(Boolean).join(" ");
}

function readableWorkspaceScope(scope: z.infer<typeof SlackWorkspaceRuleSelectionSchema>) {
  const channels = (scope.kind === "selected" ? scope.channels : scope.exclude).map(channel => "#" + channel.name).join(", ");
  return scope.kind === "selected" ? channels : "all eligible channels" + (channels ? " except " + channels : "");
}

/** Only the committed system receipt in the same Chat proves a change. */
export function slackRuleReceiptMessage(message: CanonicalChatMessage, chatId: string | undefined): SlackRuleNotice | undefined {
  const [part] = message.parts;
  if (!chatId || message.chatId !== chatId || message.role !== "system" || message.purpose !== "system"
    || message.state !== "committed" || message.actorId !== undefined || message.turnId !== undefined
    || message.runId !== undefined || message.parts.length !== 1 || part?.type !== "text") return undefined;
  return slackRuleNotice(part.text);
}

const reviewSource = /^([^\n]{1,300})\n\n\[View Slack message\]\((https:\/\/app\.slack\.com\/client\/T[A-Z0-9]{2,63}\/([CG][A-Z0-9]{2,63})\/(?:thread\/\3-\d{1,16}\.\d{1,8}\/)?\d{1,16}\.\d{1,8})\)$/;
function slackRuleNotice(content: string): SlackRuleNotice | undefined {
  if (content.startsWith(SLACK_REVIEW_NOTICE_HEADER)) {
    const review = reviewSource.exec(content.slice(SLACK_REVIEW_NOTICE_HEADER.length));
    return review ? { title: slackReviewFailureNotice.title,
      detail: review[1] === legacyReviewFailure ? slackReviewFailureNotice.detail : review[1], sourceUrl: review[2] } : undefined;
  }
  const header = receiptHeader.exec(content);
  const isDraft = content.startsWith(SLACK_RULE_DRAFT_HEADER);
  if (!header && !isDraft) return undefined;
  if (content.length > 16_384) return unavailable;

  let payload: unknown;
  try { payload = JSON.parse(content.slice(isDraft ? SLACK_RULE_DRAFT_HEADER.length : header![0].length)); }
  catch (error) {
    if (error instanceof SyntaxError) return unavailable;
    throw error;
  }
  if (isDraft) return slackRuleDraftNotice(payload);
  const parsed = receiptSchema.safeParse(payload);
  if (!parsed.success) return unavailable;

  const operation = header![1] as keyof typeof operationLabels;
  const { state, source, channelId, language, trigger, cadence, workspaceScope } = parsed.data;
  const expectedState = operation === "pause" ? "paused" : operation === "delete" ? "deleted" : "active";
  if (operation === "update" ? state === "deleted" : state !== expectedState) return unavailable;

  const namedChannel = source.startsWith("#") && SlackChannelMetadataSchema.shape.name.safeParse(source.slice(1)).success;
  if (workspaceScope ? !/^T[A-Z0-9]{2,63}$/.test(source) : !channelId || !namedChannel && source !== channelId) return unavailable;
  const channel = workspaceScope ? "this Slack workspace" : namedChannel ? source : "the enrolled Slack channel";
  const when = trigger === "new_message" ? "Every new message, with or without an @mention." : "Messages that mention you.";
  const timing = cadence.kind === "immediate" ? "right away"
    : `after grouping messages in the same thread for ${readableDuration(cadence.seconds)}`;
  const scope = workspaceScope ? "Channels covered: " + readableWorkspaceScope(workspaceScope) + ". " : "";
  const detail = state === "active" ? `${scope}${when} ${language} summaries go to this private Chat ${timing}.`
    : operation === "update" ? "Rule is paused." : undefined;
  return { title: `Slack summary rule ${operationLabels[operation]} for ${channel}.`, detail, ...(workspaceScope ? { plainText: true as const } : {}) };
}

function slackRuleDraftNotice(payload: unknown): SlackRuleNotice {
  const parsed = SlackRuleDraftPreviewSchema.safeParse(payload);
  if (!parsed.success) return unavailable;
  const { draftId, operation, source, stateAfterSave, definition, workspaceScope } = parsed.data;
  const namedChannel = source.startsWith("#") && SlackChannelMetadataSchema.shape.name.safeParse(source.slice(1)).success;
  if (workspaceScope ? !/^T[A-Z0-9]{2,63}$/.test(source) : !namedChannel && !SlackChannelMetadataSchema.shape.id.safeParse(source).success) return unavailable;
  const channel = workspaceScope ? "this Slack workspace" : namedChannel ? source : "the enrolled Slack channel";
  const { trigger, cadence, language, focus } = definition;
  const when = trigger === "new_message" ? "Every new message, with or without an @mention." : "Messages that mention you.";
  const timing = cadence.kind === "immediate" ? "As messages arrive." : `Group by thread for ${readableDuration(cadence.seconds)}.`;
  return {
    title: `Review Slack summary rule${operation === "update" ? " changes" : ""} for ${channel}`,
    plainText: true,
    detail: [
      ...(workspaceScope ? [`Slack workspace ${source}.`, "Channels covered: " + readableWorkspaceScope(workspaceScope) + "."] : []),
      `${when} ${timing}`,
      `${language} summaries only in this private Chat. Focus: ${JSON.stringify(focus)}.`,
      ...(stateAfterSave === "paused" ? ["This rule will remain paused."] : []),
      `Reply “${slackRuleDraftReply(draftId, "save")}” or “${slackRuleDraftReply(draftId, "cancel")}” within ${SLACK_RULE_DRAFT_TTL_MINUTES} minutes.`,
    ].join("\n"),
  };
}
