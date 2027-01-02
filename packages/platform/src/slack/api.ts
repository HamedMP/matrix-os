import { z } from "zod/v4";
import { SlackChannelMetadataSchema, SlackWorkspaceChannelSchema } from "@matrix-os/contracts/slack-bridge";
import { escapeSlackText } from "./security.js";
import { SlackAppIdSchema, SlackTeamIdSchema, SlackTokenSchema, SlackUserIdSchema, SlackTimestampSchema, SlackChannelIdSchema, type SlackApi, type SlackMessagePage } from "./types.js";

export const SLACK_BOT_SCOPES = ["app_mentions:read", "channels:history", "groups:history", "im:history", "im:read", "channels:read", "groups:read", "chat:write", "reactions:write"] as const;
export const SLACK_DEV_BOT_SCOPES = ["channels:history", "channels:read"] as const;
export const SLACK_PRIVATE_PREVIEW_BOT_SCOPES = ["groups:history", "groups:read"] as const;
export const SLACK_SHARED_PREVIEW_BOT_SCOPES = ["groups:history", "groups:read", "im:history", "chat:write"] as const;
const PrivatePreviewChannelIdSchema = SlackChannelIdSchema.refine(channelId => !channelId.startsWith("D"));
const SharedPreviewSchema = z.object({
  origin: z.url({ protocol: /^https$/ }).refine(value => new URL(value).origin === value),
  channelIds: z.array(PrivatePreviewChannelIdSchema).min(1).max(2),
  replyChannelId: PrivatePreviewChannelIdSchema.optional(),
}).refine(value => !value.replyChannelId || value.channelIds.includes(value.replyChannelId));
const SharedPreviewChannelSchema = SlackWorkspaceChannelSchema.strip().extend({
  is_member: z.literal(true), is_private: z.literal(true), is_archived: z.literal(false),
  is_channel: z.boolean().optional(), is_group: z.boolean().optional(),
  is_im: z.literal(false).optional(), is_mpim: z.literal(false).optional(),
  is_ext_shared: z.literal(false), is_shared: z.literal(false).optional(), is_org_shared: z.literal(false).optional(),
  is_pending_ext_shared: z.literal(false).optional(), pending_connected_team_ids: z.tuple([]).optional(),
}).refine(channel => channel.is_channel || channel.is_group).transform(({ id, name }) => ({ id, name }));
const MessagePageSchema = z.object({ messages: z.array(z.object({ user: SlackUserIdSchema.optional(), text: z.string().max(65_536).optional(), ts: SlackTimestampSchema, thread_ts: SlackTimestampSchema.optional(), reply_count:z.number().int().nonnegative().max(1_000_000).optional(), latest_reply:SlackTimestampSchema.optional() }).passthrough()).max(100),
  has_more: z.boolean().optional(), response_metadata: z.object({ next_cursor: z.string().max(1_024).optional() }).optional() }).passthrough();
const MAX_RESPONSE_BYTES = 256 * 1024;
const WORKSPACE_CHANNEL_PAGE_SIZE = 100;
const WorkspaceChannelPageSchema = z.object({
  channels: z.array(SlackWorkspaceChannelSchema.strip()).max(WORKSPACE_CHANNEL_PAGE_SIZE),
  has_more: z.boolean().optional(),
  response_metadata: z.object({ next_cursor: z.string().max(1024).nullish() }).nullish(),
});

const SharedPreviewPageSchema = WorkspaceChannelPageSchema.extend({
  channels: z.array(z.unknown()).max(WORKSPACE_CHANNEL_PAGE_SIZE).transform(channels => channels.flatMap(channel => {
    const parsed = SharedPreviewChannelSchema.safeParse(channel);
    return parsed.success ? [parsed.data] : [];
  })),
});

export class SlackApiError extends Error { constructor() { super("Slack unavailable"); this.name = "SlackApiError"; } }

/** A received HTTP 429 confirms Slack rejected the write before publication. */
export class SlackApiRateLimitError extends SlackApiError {
  readonly retryAfterSeconds: number;
  constructor(retryAfter: string | null) {
    super(); this.name = "SlackApiRateLimitError";
    const seconds = retryAfter !== null && /^\d{1,6}$/.test(retryAfter) ? Number(retryAfter) : 60;
    this.retryAfterSeconds = Math.min(3600, Math.max(1, seconds));
  }
}

export function createSlackApi(options: {
  clientId: string; clientSecret: string; fetchImpl?: typeof fetch; readOnlyPrivateChannel?: string;
  sharedPreview?: { origin: string; channelIds: readonly string[]; replyChannelId?: string };
  readOnlyDev?: { channelId: string }; metadataChannels?: readonly string[];
}): SlackApi {
  const fetchImpl = options.fetchImpl ?? fetch;
  const privateChannel = PrivatePreviewChannelIdSchema.optional().parse(options.readOnlyPrivateChannel);
  if (privateChannel !== undefined && options.readOnlyDev) throw new SlackApiError();
  const sharedPreview = SharedPreviewSchema.optional().parse(options.sharedPreview);
  const readOnly = privateChannel !== undefined || options.readOnlyDev !== undefined;
  if (sharedPreview && (readOnly || options.metadataChannels !== undefined)) throw new SlackApiError();
  const requiredScopes = sharedPreview ? SLACK_SHARED_PREVIEW_BOT_SCOPES : options.readOnlyDev ? SLACK_DEV_BOT_SCOPES
    : privateChannel === undefined ? SLACK_BOT_SCOPES : SLACK_PRIVATE_PREVIEW_BOT_SCOPES;
  function readableChannel(value: string, metadata = false): string {
    const channelId = SlackChannelIdSchema.parse(value);
    if (sharedPreview && (!metadata || !sharedPreview.channelIds.includes(channelId))) throw new SlackApiError();
    if (privateChannel !== undefined && channelId !== privateChannel) throw new SlackApiError();
    if (options.readOnlyDev && channelId !== options.readOnlyDev.channelId && !(metadata && options.metadataChannels?.includes(channelId))) throw new SlackApiError();
    return channelId;
  }
  async function call(method: string, params: Record<string, string | number | boolean>, token?: string,
    signal?: AbortSignal, requestMethod: "POST" | "GET" = "POST"): Promise<unknown> {
    try {
      const query = new URLSearchParams(Object.entries(params).map(([key, value]) => [key, String(value)]));
      const url = `https://slack.com/api/${method}`;
      const response = await fetchImpl(requestMethod === "GET" ? `${url}?${query}` : url, {
        method: requestMethod, redirect: "error", signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(10_000)]) : AbortSignal.timeout(10_000),
        headers: { "content-type": "application/x-www-form-urlencoded", ...(token ? { authorization: `Bearer ${token}` } : {}) },
        ...(requestMethod === "POST" ? { body: query } : {}),
      });
      if (!response.ok) {
        const rateLimit = response.status === 429 ? new SlackApiRateLimitError(response.headers.get("retry-after")) : null;
        try { await response.body?.cancel(); }
        catch (error: unknown) { console.warn("[slack] rejected response cleanup failed", error instanceof Error ? error.name : "UnknownError"); }
        throw rateLimit ?? new SlackApiError();
      }
      const reader = response.body?.getReader();
      if (!reader) throw new SlackApiError();
      const chunks: Uint8Array[] = []; let size = 0;
      try {
        for (;;) {
          const item = await reader.read(); if (item.done) break;
          size += item.value.byteLength; if (size > MAX_RESPONSE_BYTES) throw new SlackApiError(); chunks.push(item.value);
        }
      } finally { await reader.cancel(); reader.releaseLock(); }
      const data = JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
      // Slack defines this as the same item/user/reaction combination already existing, so this effect is complete.
      if (method === "reactions.add" && z.object({ ok: z.literal(false), error: z.literal("already_reacted") }).passthrough().safeParse(data).success) return data;
      if (!z.object({ ok: z.literal(true) }).passthrough().safeParse(data).success) throw new SlackApiError();
      return data;
    } catch (error: unknown) {
      console.warn("[slack] API request failed", error instanceof Error ? error.name : "UnknownError");
      if (error instanceof SlackApiRateLimitError) throw error;
      throw new SlackApiError();
    }
  }
  async function messagePage(method: "conversations.replies" | "conversations.history", input: { token: string; channelId: string; cursor?: string; ts?: string; signal?: AbortSignal }): Promise<SlackMessagePage> {
    const parsed = MessagePageSchema.parse(await call(method, { channel: readableChannel(input.channelId), limit: 15,
      ...(input.ts ? { ts: SlackTimestampSchema.parse(input.ts) } : {}), ...(input.cursor ? { cursor: z.string().max(1_024).parse(input.cursor) } : {}) }, input.token, input.signal));
    return { messages: parsed.messages.map(({ user, text, ts, thread_ts, reply_count, latest_reply }) => ({ ...(user ? { user } : {}), ...(text !== undefined ? { text } : {}), ts, ...(thread_ts ? { thread_ts } : {}), ...(reply_count !== undefined ? {reply_count} : {}), ...(latest_reply ? {latest_reply} : {}) })),
      hasMore: parsed.has_more ?? false, ...(parsed.response_metadata?.next_cursor ? { nextCursor: parsed.response_metadata.next_cursor } : {}) };
  }
  const listWorkspaceChannels: NonNullable<SlackApi["listWorkspaceChannels"]> = async input => {
    if (options.readOnlyDev) throw new SlackApiError();
    const schema = sharedPreview ? SharedPreviewPageSchema : WorkspaceChannelPageSchema;
    const page = schema.parse(await call("conversations.list", {
      limit: WORKSPACE_CHANNEL_PAGE_SIZE, types: sharedPreview ? "private_channel" : "public_channel,private_channel", exclude_archived: true,
      ...(input.cursor ? { cursor: input.cursor } : {}),
    }, input.token, input.signal, "GET"));
    const nextCursor = page.response_metadata?.next_cursor;
    if (page.has_more && !nextCursor) throw new SlackApiError();
    const channels = sharedPreview ? page.channels.filter(channel => sharedPreview.channelIds.includes(channel.id)) : page.channels;
    return { channels, ...(nextCursor ? { nextCursor } : {}) };
  };
  const api: SlackApi = {
    async exchangeCode(input) {
      const result = z.object({ app_id: SlackAppIdSchema, team: z.object({ id: SlackTeamIdSchema }), bot_user_id: SlackUserIdSchema,
        access_token: z.string().min(10).max(4_096), token_type: z.literal("bot"), scope: z.string().max(4_096),
        is_enterprise_install: z.literal(false).optional(), expires_in: z.number().optional(), refresh_token: z.unknown().optional() }).passthrough().parse(await call("oauth.v2.access", {
          client_id: options.clientId, client_secret: options.clientSecret, code: input.code, redirect_uri: input.redirectUri,
        }));
      // Rotation requires a durable refresh flow. Never store a short-lived token as if it were permanent.
      const scopes = result.scope.split(",");
      if (result.expires_in !== undefined || requiredScopes.some(scope => !scopes.includes(scope))) throw new SlackApiError();
      const credentials = { appId: result.app_id, teamId: result.team.id, botUserId: result.bot_user_id, botToken: result.access_token };
      if (!readOnly && !sharedPreview) return credentials;
      const installer = z.object({
        id: SlackUserIdSchema, access_token: z.never().optional(), refresh_token: z.never().optional(), expires_in: z.unknown().optional(),
        token_type: z.unknown().optional(), scope: z.literal("").optional(),
      }).safeParse(result.authed_user);
      if (!installer.success || scopes.length !== requiredScopes.length || result.refresh_token !== undefined
        || ((privateChannel !== undefined || sharedPreview) && (installer.data.expires_in !== undefined
          || installer.data.token_type !== undefined || !credentials.botToken.startsWith("xoxb-")))) throw new SlackApiError();
      return { ...credentials, slackUserId: installer.data.id };
    },
    async postMessage(input) {
      if (readOnly) throw new SlackApiError();
      const text = z.string().min(1).max(35_000).parse(input.text);
      const channel = SlackChannelIdSchema.parse(input.channelId);
      if (sharedPreview) {
        const prefix = `Connect your Matrix account privately: ${sharedPreview.origin}/slack/link?token=`;
        const challenge = channel.startsWith("D") && input.threadTs === undefined && text.startsWith(prefix)
          && SlackTokenSchema.safeParse(text.slice(prefix.length)).success;
        const reply = channel === sharedPreview.replyChannelId && SlackTimestampSchema.safeParse(input.threadTs).success;
        if (!challenge && !reply) throw new SlackApiError();
      }
      const result = z.object({ ts: SlackTimestampSchema }).passthrough().parse(await call("chat.postMessage", {
        channel, text: escapeSlackText(text), mrkdwn: false, parse: "none", link_names: false,
        unfurl_links: false, unfurl_media: false, ...(input.threadTs ? { thread_ts: SlackTimestampSchema.parse(input.threadTs) } : {}),
      }, input.token, input.signal));
      return { ts: result.ts };
    },
    replies: (input) => messagePage("conversations.replies", input),
    history: (input) => messagePage("conversations.history", input),
    ...(privateChannel === undefined ? { listWorkspaceChannels } : {}),
    async conversationInfo(input) {
      const channelId = readableChannel(input.channelId, true);
      const result = z.object({ channel: z.object({ is_ext_shared: z.boolean().optional(), is_pending_ext_shared: z.boolean().optional(),
        is_shared: z.boolean().optional(), is_org_shared: z.boolean().optional(),
        is_channel: z.boolean().optional(), is_group: z.boolean().optional(), is_im: z.boolean().optional(), is_mpim: z.boolean().optional(),
        is_archived: z.boolean().optional(), is_private: z.boolean().optional(),
        is_member: z.boolean().optional(), pending_connected_team_ids: z.array(z.string().max(64)).max(100).optional() }).passthrough() }).passthrough()
        .parse(await call("conversations.info", { channel: channelId }, input.token, input.signal));
      const sameChannel = result.channel.id === undefined || result.channel.id === channelId;
      const identity = { id: result.channel.id, name: result.channel.name };
      const metadata = SlackChannelMetadataSchema.safeParse(identity);
      const isExternalShared = result.channel.is_ext_shared === true || result.channel.is_pending_ext_shared === true
        || (result.channel.pending_connected_team_ids?.length ?? 0) > 0;
      const canAccess = sameChannel && (channelId.startsWith("D") || (result.channel.is_member === true && result.channel.is_ext_shared === false));
      const isInternalChannel = canAccess && !isExternalShared && result.channel.is_archived === false
        && (result.channel.is_channel === true || result.channel.is_group === true)
        && result.channel.is_shared !== true && result.channel.is_org_shared !== true
        && result.channel.is_im !== true && result.channel.is_mpim !== true;
      if (sharedPreview) {
        const channel = SharedPreviewChannelSchema.safeParse(result.channel);
        if (!channel.success || channel.data.id !== channelId) return { isExternalShared, canAccess: false };
        return { isExternalShared, canAccess: true, channelMetadata: channel.data, workspaceChannel: channel.data };
      }
      if (privateChannel !== undefined) {
        const channelMetadata = result.channel.id === privateChannel && result.channel.is_private === true
          && isInternalChannel && metadata.success ? metadata.data : undefined;
        return { isExternalShared, canAccess: channelMetadata !== undefined, ...(channelMetadata ? { channelMetadata } : {}) };
      }
      const workspaceChannel = !options.readOnlyDev && isInternalChannel ? SlackWorkspaceChannelSchema.safeParse(identity).data : undefined;
      return { isExternalShared, canAccess, ...(sameChannel && metadata.success ? { channelMetadata: metadata.data } : {}),
        ...(workspaceChannel ? { workspaceChannel } : {}) };
    },

    async hasChannelMember(input) {
      const channel = readableChannel(input.channelId, true);
      const member = SlackUserIdSchema.parse(input.userId);
      if (sharedPreview && !(await api.conversationInfo(input)).canAccess) return false;
      const pageSchema = z.object({
        members: z.array(SlackUserIdSchema).max(200),
        response_metadata: z.object({ next_cursor: z.string().max(1024).optional() }).optional(),
      });
      let cursor: string | undefined;
      for (let page = 0; page < 3; page += 1) {
        const result = pageSchema.parse(await call("conversations.members", { channel, limit: 200, ...(cursor ? { cursor } : {}) }, input.token, input.signal));
        if (result.members.includes(member)) return true;
        const next = result.response_metadata?.next_cursor;
        if (!next || next === cursor) return false;
        cursor = next;
      }
      return false;
    },
    async addReaction(input) {
      if (readOnly || sharedPreview) throw new SlackApiError();
      await call("reactions.add", { channel: SlackChannelIdSchema.parse(input.channelId), timestamp: SlackTimestampSchema.parse(input.ts),
        name: z.string().regex(/^[a-z0-9_+-]{1,64}$/).parse(input.name) }, input.token, input.signal);
    },
  };
  return api;
}
