import { z } from "zod/v4";
import { DiscordConnectError, discordSnowflake, type DiscordHttp } from "./http.js";

const bitfield = z.string().regex(/^\d{1,32}$/).transform(value => BigInt(value));
const permissionReply = z.object({ permissions: bitfield });
const ownerMember = z.object({ user: z.object({ id: discordSnowflake }), roles: z.array(discordSnowflake).max(250),
  pending: z.boolean().optional(), communication_disabled_until: z.iso.datetime({ offset: true }).nullable().optional() });
const overwrite = z.object({ id: discordSnowflake, type: z.union([z.literal(0), z.literal(1)]), allow: bitfield, deny: bitfield });
const channelReply = z.object({ id: discordSnowflake, guild_id: discordSnowflake.optional(), type: z.number().int(),
  flags: z.number().int().optional(), nsfw: z.boolean().optional(), parent_id: discordSnowflake.nullable().optional(),
  permission_overwrites: z.array(overwrite).max(1000).optional(),
  thread_metadata: z.object({ archived: z.boolean(), locked: z.boolean() }).optional() });
const threadMember = z.object({ id: discordSnowflake, user_id: discordSnowflake });
const visible = 1n << 10n;
const sendMessages = 1n << 11n;
const history = 1n << 16n;
const connect = 1n << 20n;
const administrator = 1n << 3n;
const manageThreads = 1n << 34n;
const sendInThreads = 1n << 38n;
const obfuscated = 1 << 17;

type Member = z.infer<typeof ownerMember>;
type Channel = z.infer<typeof channelReply>;

export function discordReply<S extends z.ZodType>(schema: S, body: unknown): z.infer<S> {
  const parsed = schema.safeParse(body);
  if (!parsed.success) throw new DiscordConnectError();
  return parsed.data;
}

async function requireGuildMember(http: DiscordHttp, bearer: string, subject: string, guild: string) {
  try {
    const member = discordReply(ownerMember, await http.json(`/users/@me/guilds/${guild}/member`, bearer));
    if (member.user.id !== subject || member.pending) throw new DiscordConnectError(403);
    return member;
  } catch (error: unknown) {
    if (error instanceof DiscordConnectError && error.status === 404) throw new DiscordConnectError(403);
    throw error;
  }
}

function canSeeChannel(channel: Channel, base: bigint, member: Member, guild: string) {
  if ((channel.guild_id !== undefined && channel.guild_id !== guild) || channel.nsfw || ((channel.flags ?? 0) & obfuscated)) return false;
  const required = visible | ([2, 13].includes(channel.type) ? connect : 0n);
  if (base & administrator) return true;
  if (!channel.permission_overwrites) return false;

  let permissions = base;
  let allowRoles = 0n;
  let denyRoles = 0n;
  let accountOverwrite: z.infer<typeof overwrite> | undefined;
  for (const rule of channel.permission_overwrites) {
    if (rule.type === 0 && rule.id === guild) permissions = (permissions & ~rule.deny) | rule.allow;
    else if (rule.type === 0 && member.roles.includes(rule.id)) {
      allowRoles |= rule.allow;
      denyRoles |= rule.deny;
    } else if (rule.type === 1 && rule.id === member.user.id) accountOverwrite = rule;
  }
  permissions = (permissions & ~denyRoles) | allowRoles;
  if (accountOverwrite) permissions = (permissions & ~accountOverwrite.deny) | accountOverwrite.allow;
  return (permissions & required) === required;
}

export async function visibleDiscordChannels(http: DiscordHttp, bearer: string, bot: string, subject: string, guild: string) {
  const member = await requireGuildMember(http, bearer, subject, guild);
  const permissions = discordReply(permissionReply, await http.json(`/guilds/${guild}/permissions/member/${subject}`, bot));
  const channels = discordReply(z.array(z.looseObject(channelReply.shape)).max(500), await http.json(`/guilds/${guild}/channels`, bot));
  return channels.filter(channel => canSeeChannel(channel, permissions.permissions, member, guild))
    .map(channel => {
      const { permission_overwrites: rules, ...data } = channel;
      return { ...data, ...(rules ? { permission_overwrites: rules.map(rule => ({ ...rule, allow: String(rule.allow), deny: String(rule.deny) })) } : {}) };
    });
}

async function getVisibleBotChannel(http: DiscordHttp, bot: string, channelId: string) {
  try {
    const channel = discordReply(channelReply, await http.json(`/channels/${channelId}`, bot));
    if (channel.id !== channelId || !channel.guild_id || channel.nsfw || ((channel.flags ?? 0) & obfuscated)) throw new DiscordConnectError(403);
    return { ...channel, guild_id: channel.guild_id };
  } catch (error: unknown) {
    if (error instanceof DiscordConnectError && error.status === 404) throw new DiscordConnectError(403);
    throw error;
  }
}

export async function requireDiscordMessagePermission(http: DiscordHttp, bearer: string, bot: string,
  subject: string, channelId: string, write: boolean) {
  const channel = await getVisibleBotChannel(http, bot, channelId);
  const thread = [10, 11, 12].includes(channel.type);
  if (![0, 2, 5, 10, 11, 12, 13].includes(channel.type)) throw new DiscordConnectError(403);
  const member = await requireGuildMember(http, bearer, subject, channel.guild_id);
  if (thread) {
    if (!channel.parent_id) throw new DiscordConnectError(403);
    const parent = await getVisibleBotChannel(http, bot, channel.parent_id);
    if (parent.guild_id !== channel.guild_id) throw new DiscordConnectError(403);
  }
  const permission = discordReply(permissionReply, await http.json(`/channels/${channelId}/permissions/member/${subject}`, bot)).permissions;
  const required = visible | (write ? thread ? sendInThreads : sendMessages : history) | ([2, 13].includes(channel.type) ? connect : 0n);
  if ((permission & required) !== required) throw new DiscordConnectError(403);
  if (write && ((member.communication_disabled_until && Date.parse(member.communication_disabled_until) > Date.now())
    || (thread && (!channel.thread_metadata || (channel.thread_metadata.locked && !(permission & manageThreads)))))) {
    throw new DiscordConnectError(403);
  }
  if (channel.type !== 12 || (permission & manageThreads)) return;
  try {
    const membership = discordReply(threadMember, await http.json(`/channels/${channelId}/thread-members/${subject}`, bot));
    if (membership.id !== channelId || membership.user_id !== subject) throw new DiscordConnectError(403);
  } catch (error: unknown) {
    if (error instanceof DiscordConnectError && error.status === 404) throw new DiscordConnectError(403);
    throw error;
  }
}
