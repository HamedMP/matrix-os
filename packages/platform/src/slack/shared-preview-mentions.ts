import type { SlackAppRouteOptions } from "./routes.js";
import type { SlackChannelBinding, SlackReplyDestination } from "./types.js";

export interface SlackMentionTarget {
  channelId: string;
  scopeId: string;
  machineId: string;
  ownerId: string;
}

type Preview = NonNullable<SlackAppRouteOptions["sharedPreview"]>;

function matchesProject(preview: Preview, source: SlackChannelBinding | SlackReplyDestination) {
  const target = preview.mentionTarget;
  return !!target && preview.teamId === source.teamId && preview.organizationId === source.organizationId
    && preview.channelIds.includes(source.channelId) && target.channelId === source.channelId && target.scopeId === source.scopeId;
}

export function matchesMentionBinding(preview: Preview, binding: SlackChannelBinding) {
  return matchesProject(preview, binding) && binding.approvedOutput && binding.configuredBy === preview.ownerId;
}

export function matchesMentionReceipt(preview: Preview, receipt: SlackReplyDestination) {
  return !!preview.mentionTarget && matchesProject(preview, receipt) && preview.mentionTarget.machineId === receipt.runtimeId
    && preview.mentionTarget.ownerId === receipt.ownerId && preview.slackUserIds.includes(receipt.slackUserId)
    && preview.actorIdBySlackUserId[receipt.slackUserId] === receipt.actorId;
}
