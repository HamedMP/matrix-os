import { z } from "zod/v4";
import { withinIntegrationDeadline } from "../bounded-proxy-transport.js";
import type { GoogleWorkspaceAction } from "../google-workspace/types.js";
import { validateActionParams } from "../parameter-validation.js";
import { getService } from "../registry.js";
import { createDiscordHttp, discordDeadline, DiscordConnectError, discordSnowflake, discordToken, DISCORD_ORIGIN } from "./http.js";
import { DISCORD_CONNECT_SCOPES } from "./oauth.js";
import { discordReply, requireDiscordMessagePermission, visibleDiscordChannels } from "./permissions.js";

const applicationResult = z.object({ id: discordSnowflake });
const guildResult = z.array(z.looseObject({ id: discordSnowflake })).max(200);
const messageResult = z.looseObject({ id: discordSnowflake, channel_id: discordSnowflake });
const historyResult = z.array(messageResult).max(100);
const supported = ["list_servers", "list_channels", "list_messages", "send_message"];

export function createDiscordConnectAction({ clientId, botToken, fetcher = fetch }: {
  clientId: string; botToken: string; fetcher?: typeof fetch;
}): GoogleWorkspaceAction {
  const bot = `Bot ${discordToken.parse(botToken)}`;
  const actions = getService("discord")!.actions;
  return async (credential, { actionId, params = {}, beforeSend, signal: caller }) => {
    const action = actions[actionId];
    if (!supported.includes(actionId) || !action?.directApi || !validateActionParams(action, params).valid) throw new DiscordConnectError(400);
    const subject = discordSnowflake.safeParse(credential.subject);
    if (credential.clientId !== clientId || !subject.success || !discordToken.safeParse(credential.accessToken).success
      || !DISCORD_CONNECT_SCOPES.every(scope => credential.scopes.includes(scope))) throw new DiscordConnectError(403);

    const signal = discordDeadline(caller);
    const http = createDiscordHttp(fetcher, signal);
    const bearer = `Bearer ${credential.accessToken}`;
    const direct = action.directApi;
    const target = new URL(typeof direct.url === "function" ? direct.url(params) : direct.url);
    if (target.origin !== DISCORD_ORIGIN || !target.pathname.startsWith("/api/v10/")) throw new DiscordConnectError();
    target.search = new URLSearchParams(direct.mapParams?.(params)).toString();

    if (actionId === "list_servers") {
      await beforeSend?.();
      return { data: discordReply(guildResult, await http.json(target, bearer)) };
    }
    const app = discordReply(applicationResult, await http.json("/applications/@me", bot));
    if (app.id !== clientId) throw new DiscordConnectError(403);
    if (actionId === "list_channels") {
      const guild = discordSnowflake.safeParse(params.serverId);
      if (!guild.success) throw new DiscordConnectError(400);
      await beforeSend?.();
      return { data: await visibleDiscordChannels(http, bearer, bot, subject.data, guild.data) };
    }
    const channel = discordSnowflake.safeParse(params.channelId);
    if (!channel.success) throw new DiscordConnectError(400);
    const write = actionId === "send_message";
    const content = write ? z.string().min(1).max(2000).safeParse(params.content) : undefined;
    if (content && !content.success) throw new DiscordConnectError(400);
    await requireDiscordMessagePermission(http, bearer, bot, subject.data, channel.data, write);
    await withinIntegrationDeadline(async () => beforeSend?.(), signal);
    signal.throwIfAborted();
    if (content?.success) {
      // Observe a submitted write even if the caller disconnects during delivery.
      const delivery = createDiscordHttp(fetcher, discordDeadline());
      const response = await delivery.post(target, bot, { content: content.data, allowed_mentions: { parse: [] } });
      // Sending already took effect. Preserve a safe receipt if Discord returns no usable result.
      const message = messageResult.safeParse(response);
      return { data: message.success && message.data.channel_id === channel.data ? message.data : { status: "completed", resultWithheld: true } };
    }
    const messages = discordReply(historyResult, await http.json(target, bot));
    if (messages.some(message => message.channel_id !== channel.data)) throw new DiscordConnectError();
    return { data: messages };
  };
}
