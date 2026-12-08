import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import {
  SlackChannelGrantUpdateSchema, SlackChannelIdParamSchema, SlackChannelPageQuerySchema, SlackChannelRouteUpdateSchema, SlackGrantIdSchema, SlackTeamParamSchema,
  type MessagingErrorCode, type SlackChannelRouteRow,
} from "@matrix-os/contracts";
import type { MessagingFeatureGate } from "../messaging-rabbit/feature-gate.js";
import type { SlackRouteSettingsRepository } from "./route-settings.js";
import { SlackChannelNameCache } from "./channel-directory.js";
import { decryptSlackToken } from "./security.js";
import { ActorIdSchema } from "./types.js";
import type { SlackAppRouteOptions } from "./routes.js";

function fail(c: Context, error: MessagingErrorCode, status: 401 | 403 | 409 | 413 | 422 | 429 | 503) {
  c.header("Cache-Control", "no-store");
  return c.json({ error }, status);
}

/**
 * Spec 2795 B3 (R-S10, Figma 42.3): the channel table lists only channels the bot is in, read live from
 * Slack (`users.conversations`, 10 s timeout, cursor pages of 50) and merged with stored routes and
 * grants. Only channel ids are stored. Members read; current org admins change routes and grants.
 */
export function createSlackChannelRoutes(options: SlackAppRouteOptions & { routeSettings: SlackRouteSettingsRepository; gate: MessagingFeatureGate; names?: SlackChannelNameCache }) {
  const app = new Hono();
  const now = options.now ?? (() => new Date());
  const names = options.names ?? new SlackChannelNameCache();
  const limit = bodyLimit({ maxSize: 16 * 1024, onError: (c) => fail(c, "invalid", 413) });
  async function access(c: Context, write: boolean) {
    const actor = ActorIdSchema.safeParse(await options.resolveActor(c));
    if (!actor.success) return { error: fail(c, "forbidden", 401) } as const;
    const team = SlackTeamParamSchema.safeParse({ teamId: c.req.param("teamId") });
    if (!team.success) return { error: fail(c, "invalid", 422) } as const;
    const installed = await options.repository.getInstallation(options.config.appId, team.data.teamId);
    if (!installed || installed.state !== "active" || !await options.isCurrentMember({ actorId: actor.data, organizationId: installed.organizationId })) {
      return { error: fail(c, "forbidden", 403) } as const;
    }
    if (!await options.gate.isEnabled("studio_v2_messaging", installed.organizationId)) return { error: fail(c, "unavailable", 503) } as const;
    const admin = await options.requireOrgAdmin({ actorId: actor.data, organizationId: installed.organizationId });
    if (write && !admin) return { error: fail(c, "forbidden", 403) } as const;
    const token = decryptSlackToken(installed.encryptedBotToken, options.config.tokenEncryptionKey, `${installed.appId}:${installed.teamId}`);
    return { actorId: actor.data, installed, admin, token, teamId: team.data.teamId } as const;
  }
  async function body(c: Context): Promise<unknown> {
    try { return await c.req.json(); } catch (error: unknown) {
      if (error instanceof Error && error.name === "BodyLimitError") throw error;
      return null;
    }
  }

  app.get("/api/slack/workspaces/:teamId/channels", async (c) => {
    const found = await access(c, false);
    if ("error" in found) return found.error;
    const query = SlackChannelPageQuerySchema.safeParse(c.req.query());
    if (!query.success || !options.api.listBotChannels) return fail(c, query.success ? "unavailable" : "invalid", query.success ? 503 : 422);
    let page: Awaited<ReturnType<NonNullable<typeof options.api.listBotChannels>>>;
    try { page = await options.api.listBotChannels({ token: found.token, ...(query.data.cursor ? { cursor: query.data.cursor } : {}) }); }
    catch (error: unknown) {
      console.warn("[slack] channel directory unavailable", error instanceof Error ? error.name : "UnknownError");
      return fail(c, "unavailable", 503);
    }
    // Slack Connect channels are denied (R-S3), so they never appear as bindable.
    const channels = page.channels.filter((channel) => !channel.isExtShared).slice(0, 50);
    const stored = await options.routeSettings.channelRoutes(options.config.appId, found.teamId, channels.map((channel) => channel.id));
    const rows: SlackChannelRouteRow[] = channels.map((channel) => {
      names.remember(found.teamId, channel.id, channel.name);
      const route = stored.routes.get(channel.id);
      return { channelId: channel.id, name: channel.name, isPrivate: channel.isPrivate,
        route: route?.route === "disabled" ? "disabled" : stored.bound.has(channel.id) ? "project" : route?.route === "org_agent" ? "org_agent" : "unbound",
        whoCanAsk: route?.who_can_ask ?? "members", grants: stored.grants.get(channel.id) ?? [], revision: route?.revision ?? 0 };
    });
    c.header("Cache-Control", "no-store");
    return c.json({ channels: rows, nextCursor: page.nextCursor, canEdit: found.admin, checkedAt: now().toISOString() });
  });

  app.put("/api/slack/workspaces/:teamId/channels/:channelId/route", limit, async (c) => {
    const params = SlackChannelIdParamSchema.safeParse(c.req.param());
    if (!params.success) return fail(c, "invalid", 422);
    const input = SlackChannelRouteUpdateSchema.safeParse(await body(c));
    if (!input.success) return fail(c, "invalid", 422);
    const found = await access(c, true);
    if ("error" in found) return found.error;
    const result = await options.routeSettings.setChannelRoute(options.config.appId, found.teamId, params.data.channelId, input.data, found.actorId);
    if (result === "conflict") return fail(c, "conflict", 409);
    c.header("Cache-Control", "no-store");
    return c.json({ saved: true });
  });

  app.put("/api/slack/workspaces/:teamId/channels/:channelId/grants/:grantId", limit, async (c) => {
    const params = SlackChannelIdParamSchema.safeParse({ teamId: c.req.param("teamId"), channelId: c.req.param("channelId") });
    const grantId = SlackGrantIdSchema.safeParse(c.req.param("grantId"));
    const input = SlackChannelGrantUpdateSchema.safeParse(await body(c));
    if (!params.success || !grantId.success || !input.success) return fail(c, "invalid", 422);
    const found = await access(c, true);
    if ("error" in found) return found.error;
    const result = await options.routeSettings.setGrant(options.config.appId, found.teamId, params.data.channelId, grantId.data, input.data.access, found.actorId);
    if (result === "capacity") return fail(c, "rate_limited", 429);
    return c.json({ saved: true });
  });

  app.delete("/api/slack/workspaces/:teamId/channels/:channelId/grants/:grantId", limit, async (c) => {
    const params = SlackChannelIdParamSchema.safeParse({ teamId: c.req.param("teamId"), channelId: c.req.param("channelId") });
    const grantId = SlackGrantIdSchema.safeParse(c.req.param("grantId"));
    if (!params.success || !grantId.success) return fail(c, "invalid", 422);
    const found = await access(c, true);
    if ("error" in found) return found.error;
    await options.routeSettings.removeGrant(options.config.appId, found.teamId, params.data.channelId, grantId.data);
    return c.body(null, 204);
  });
  return app;
}
