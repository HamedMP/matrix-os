import type { Context } from "hono";
import type { SlackChannelMetadata, SlackWorkspaceChannel } from "@matrix-os/contracts/slack-bridge";
import { z } from "zod/v4";

export const SlackAppIdSchema = z.string().regex(/^A[A-Z0-9]{2,63}$/);
export const SlackTeamIdSchema = z.string().regex(/^T[A-Z0-9]{2,63}$/);
export const SlackUserIdSchema = z.string().regex(/^[UW][A-Z0-9]{2,63}$/);
export const SlackChannelIdSchema = z.string().regex(/^[CDG][A-Z0-9]{2,63}$/);
export const SlackTimestampSchema = z.string().regex(/^\d{1,16}\.\d{1,8}$/);
export const OrganizationIdSchema = z.string().regex(/^org_[A-Za-z0-9_-]{1,124}$/);
export const ActorIdSchema = z.string().regex(/^user_[A-Za-z0-9_-]{1,123}$/);
export const SlackTokenSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/);

export interface SlackInstallation {
  appId: string; teamId: string; organizationId: string; installedBy: string;
  botUserId: string; encryptedBotToken: string; generation: number; state: "active" | "revoked";
}
export interface SlackEmployeeLink { appId: string; teamId: string; slackUserId: string; actorId: string; organizationId: string }
export interface SlackChannelBinding { appId: string; teamId: string; channelId: string; organizationId: string; scopeId: string; approvedOutput: boolean; configuredBy: string }
/** R-X2: `revision` is the channel's revision after the write (null for a write that sent no base revision). */
export type SlackChannelBindingWrite = { status: "ok"; revision: number } | { status: "conflict"; current: { revision: number; binding: SlackChannelBinding | null } };
export interface SlackInboundEvent {
  eventId: string; appId: string; teamId: string; userId: string; channelId: string;
  ts: string; threadTs?: string; text: string; kind: "mention" | "direct_message";
}
export interface SlackAppConfig {
  appId: string; clientId: string; clientSecret: string; signingSecret: string;
  tokenEncryptionKey: string; publicBaseUrl: string;
}
/** The Block Kit subset Matrix sends: plain sections and one row of buttons. */
export type SlackBlock =
  | { type: "section"; text: { type: "plain_text"; text: string } }
  | { type: "context"; elements: Array<{ type: "plain_text"; text: string }> }
  | { type: "actions"; elements: Array<{ type: "button"; action_id: string; text: { type: "plain_text"; text: string }; style?: "primary" | "danger" }> };
export interface SlackApi {
  exchangeCode(input: { code: string; redirectUri: string }): Promise<{ appId: string; teamId: string; botUserId: string; botToken: string; slackUserId?: string }>;
  postMessage(input: { token: string; channelId: string; text: string; threadTs?: string; blocks?: SlackBlock[]; signal?: AbortSignal }): Promise<{ ts: string }>;
  /** Spec 2795 R-S4: edit the progress checklist or an approval prompt in place (`chat.update`). */
  updateMessage?(input: { token: string; channelId: string; ts: string; text: string; blocks?: SlackBlock[]; signal?: AbortSignal }): Promise<void>;
  /** R-S10: channels the bot is a member of (`users.conversations`, one page). */
  listBotChannels?(input: { token: string; cursor?: string; signal?: AbortSignal }): Promise<{ channels: Array<{ id: string; name: string; isPrivate: boolean; isExtShared: boolean }>; nextCursor: string | null }>;
  /** R-S5: "Only <name> can approve this." to the person who clicked. */
  postEphemeral?(input: { token: string; channelId: string; userId: string; text: string; threadTs?: string; signal?: AbortSignal }): Promise<void>;
  replies(input: { token: string; channelId: string; ts: string; cursor?: string; includeActionIds?: boolean; signal?: AbortSignal }): Promise<SlackMessagePage>;
  history(input: { token: string; channelId: string; cursor?: string; signal?: AbortSignal }): Promise<SlackMessagePage>;
  conversationInfo(input: { token: string; channelId: string; signal?: AbortSignal }): Promise<{
    isExternalShared: boolean; canAccess: boolean; channelMetadata?: SlackChannelMetadata; workspaceChannel?: SlackWorkspaceChannel;
  }>;
  listWorkspaceChannels?(input: { token: string; cursor?: string; signal: AbortSignal }): Promise<{
    channels: SlackWorkspaceChannel[]; nextCursor?: string;
  }>;
  hasChannelMember?(input: { token: string; channelId: string; userId: string; signal?: AbortSignal }): Promise<boolean>;
  addReaction(input: { token: string; channelId: string; ts: string; name: string; signal?: AbortSignal }): Promise<void>;
}
export interface SlackMessagePage { messages: Array<{ user?: string; text?: string; ts: string; thread_ts?: string; reply_count?: number; latest_reply?: string; actionIds?: string[] }>; nextCursor?: string; hasMore: boolean }
export interface SlackRuntimeIdentity { ownerId: string; runtimeId: string }
export interface SlackAuthorityDependencies {
  resolveActor(c: Context): Promise<string | null>;
  /** Must independently fetch/validate fresh membership AND administrator authority. */
  requireOrgAdmin(input: { actorId: string; organizationId: string }): Promise<boolean>;
  isCurrentMember(input: { actorId: string; organizationId: string }): Promise<boolean>;
  /** Must resolve existing collaboration scope, owner/runtime, organization and manage authority. */
  authorizeChannelBinding(input: SlackChannelBinding & { actorId: string }): Promise<boolean>;
  /** Resolve without dispatching; the receipt pins this identity before any external call. */
  resolveDestination(input: { installation: SlackInstallation; link: SlackEmployeeLink; binding: SlackChannelBinding | null; event: SlackInboundEvent }): Promise<{ ownerId: string; runtimeId: string }>;
  /** Must durably commit to the selected owner home; dedup by app/team/eventId. A resolved promise acknowledges that commit. */
  dispatch(input: { installation: SlackInstallation; link: SlackEmployeeLink; binding: SlackChannelBinding | null; event: SlackInboundEvent; destination: SlackReplyDestination; signal: AbortSignal }): Promise<{ ownerId: string }>;
  authenticateRuntime?(c: Context): Promise<SlackRuntimeIdentity | null>;
  authorizeReply?(input: { installation: SlackInstallation; destination: SlackReplyDestination; ownerId: string; publication?: { textDigest: string } }): Promise<boolean>;
}

export interface SlackReplyDestination { runtimeId?: string; appId: string; teamId: string; eventId: string; ownerId: string; actorId: string; slackUserId: string; organizationId: string; channelId: string; threadTs: string; eventTs?: string; scopeId: string | null; installationGeneration: number }
