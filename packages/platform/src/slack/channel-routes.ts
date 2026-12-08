import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import {
  SlackChannelGrantRemoveQuerySchema, SlackChannelGrantUpdateSchema, SlackChannelIdParamSchema, SlackChannelPageQuerySchema, SlackChannelRouteUpdateSchema, SlackGrantIdSchema, SlackTeamParamSchema,
  type MessagingErrorCode, type SlackChannelRouteRow,
} from "@matrix-os/contracts";
import { SLACK_ROUTES_FLAG, type MessagingFeatureGate } from "../messaging-rabbit/feature-gate.js";
import type { SlackGrantWrite, SlackRouteSettingsRepository } from "./route-settings.js";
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
    if (!await options.gate.isEnabled(SLACK_ROUTES_FLAG, installed.organizationId)) return { error: fail(c, "unavailable", 503) } as const;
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
      const projectBound = stored.bound.has(channel.id);
      return { channelId: channel.id, name: channel.name, isPrivate: channel.isPrivate,
        route: route?.route === "disabled" ? "disabled" : projectBound ? "project" : route?.route === "org_agent" ? "org_agent" : "unbound", projectBound,
        whoCanAsk: route?.who_can_ask ?? "members", grants: stored.grants.get(channel.id) ?? [], revision: route?.revision ?? 0 };
    });
    c.header("Cache-Control", "no-store");
    const current = await options.repository.getInstallation(options.config.appId, found.teamId);
    if (current?.state !== "active" || current.generation !== found.installed.generation) return fail(c, "conflict", 409);
    return c.json({ channels: rows, nextCursor: page.nextCursor, canEdit: found.admin, generation: current.generation, checkedAt: now().toISOString() });
  });

  app.put("/api/slack/workspaces/:teamId/channels/:channelId/route", limit, async (c) => {
    const params = SlackChannelIdParamSchema.safeParse(c.req.param());
    if (!params.success) return fail(c, "invalid", 422);
    const input = SlackChannelRouteUpdateSchema.safeParse(await body(c));
    if (!input.success) return fail(c, "invalid", 422);
    const found = await access(c, true);
    if ("error" in found) return found.error;
    if (input.data.route === "org_agent") return fail(c, "invalid", 422);
    // Older clients can address the first installation. Reinstalled workspaces require an explicit snapshot.
    const generation = input.data.generation ?? 1;
    if (generation !== found.installed.generation) return fail(c, "conflict", 409);
    const result = await options.routeSettings.setChannelRoute(options.config.appId, found.teamId, params.data.channelId, input.data, found.actorId, generation);
    if (result === "forbidden") return fail(c, "forbidden", 403);
    if (result === "conflict") return fail(c, "conflict", 409);
    c.header("Cache-Control", "no-store");
    return c.json({ saved: true });
  });
  /** R-X2: a stale grant write changes nothing and is handed the channel's current route, revision and grants. */
  function grantWritten(c: Context, result: SlackGrantWrite, removed: boolean) {
    c.header("Cache-Control", "no-store");
    if (result.status === "forbidden") return fail(c, "forbidden", 403);
    if (result.status === "capacity") return fail(c, "rate_limited", 429);
    if (result.status === "conflict") return c.json({ error: "conflict" satisfies MessagingErrorCode, current: result.current }, 409);
    return removed ? c.body(null, 204) : c.json({ saved: true, revision: result.revision });
  }

  app.put("/api/slack/workspaces/:teamId/channels/:channelId/grants/:grantId", limit, async (c) => {
    const params = SlackChannelIdParamSchema.safeParse({ teamId: c.req.param("teamId"), channelId: c.req.param("channelId") });
    const grantId = SlackGrantIdSchema.safeParse(c.req.param("grantId"));
    const input = SlackChannelGrantUpdateSchema.safeParse(await body(c));
    if (!params.success || !grantId.success || !input.success) return fail(c, "invalid", 422);
    const found = await access(c, true);
    if ("error" in found) return found.error;
    const generation = input.data.generation ?? 1;
    if (generation !== found.installed.generation) return fail(c, "conflict", 409);
    return grantWritten(c, await options.routeSettings.setGrant(options.config.appId, found.teamId, params.data.channelId, grantId.data, input.data.access, found.actorId,
      { baseRevision: input.data.baseRevision, generation }), false);
  });

  app.delete("/api/slack/workspaces/:teamId/channels/:channelId/grants/:grantId", limit, async (c) => {
    const params = SlackChannelIdParamSchema.safeParse({ teamId: c.req.param("teamId"), channelId: c.req.param("channelId") });
    const grantId = SlackGrantIdSchema.safeParse(c.req.param("grantId"));
    const query = SlackChannelGrantRemoveQuerySchema.safeParse(c.req.query());
    if (!params.success || !grantId.success || !query.success) return fail(c, "invalid", 422);
    const found = await access(c, true);
    if ("error" in found) return found.error;
    const generation = query.data.generation ?? 1;
    if (generation !== found.installed.generation) return fail(c, "conflict", 409);
    return grantWritten(c, await options.routeSettings.removeGrant(options.config.appId, found.teamId, params.data.channelId, grantId.data, found.actorId,
      { baseRevision: query.data.baseRevision, generation }), true);
  });
  return app;
}
