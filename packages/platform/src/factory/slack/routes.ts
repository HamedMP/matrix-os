/**
 * Factory Slack routes (spec 2730 "Platform pieces" 5):
 * - `GET|POST /api/organizations/:orgId/slack/factory-channels` (org admin, Clerk session)
 * - `POST /internal/factory/slack/post` and `/react` (the owner's main computer only;
 *   the channel must be one of the owner's enabled factory channels)
 *
 * A post is idempotent on `clientMessageId` for 24 hours. Responses tell the
 * coordinator outbox what to do: 200 delivered, 429 retry after, 503 retry
 * (nothing was published), 409 `delivery: "uncertain"` (never replay).
 */
import { createHash } from "node:crypto";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import type { z } from "zod/v4";
import {
  FactorySlackChannelBindingRequestSchema, FactorySlackPostRequestSchema, FactorySlackReactRequestSchema, PLATFORM_FACTORY_PATHS,
  factoryErrorBody, type FactoryErrorCode,
} from "@matrix-os/contracts/factory";
import { SlackApiRateLimitError } from "../../slack/api.js";
import { isFactoryAvatarUrl } from "../employee-avatars.js";
import { decryptSlackToken } from "../../slack/security.js";
import { ActorIdSchema, OrganizationIdSchema, type SlackInstallation } from "../../slack/types.js";
import { FactorySlackCapacityError, type FactorySlackChannel, type FactorySlackRepository } from "./repository.js";
import type { PlatformFactorySlackDeps } from "./types.js";

const MUTATION_LIMIT = 64 * 1024;

export function createFactorySlackRoutes(deps: PlatformFactorySlackDeps & { repository: FactorySlackRepository }): Hono {
  const app = new Hono();
  const log = deps.log ?? ((message: string) => console.warn(`[factory-slack] ${message}`));
  const publicOrigin = new URL(deps.config.publicBaseUrl).origin;
  const limit = bodyLimit({ maxSize: MUTATION_LIMIT, onError: (c) => fail(c, "payload_too_large", 413) });

  app.onError((error, c) => {
    log(`request failed: ${error.name}`);
    return fail(c, "slack_unavailable", 503);
  });

  const channelsPath = PLATFORM_FACTORY_PATHS.slackFactoryChannels;

  async function admin(c: Context): Promise<{ actorId: string; organizationId: string } | Response> {
    const actorId = ActorIdSchema.safeParse(await deps.resolveActor(c));
    if (!actorId.success) return fail(c, "forbidden", 401);
    const organizationId = OrganizationIdSchema.safeParse(c.req.param("orgId"));
    if (!organizationId.success) return fail(c, "invalid_request", 422);
    if (!await deps.requireOrgAdmin({ actorId: actorId.data, organizationId: organizationId.data })) return fail(c, "forbidden", 403);
    return { actorId: actorId.data, organizationId: organizationId.data };
  }

  app.get(channelsPath, async (c) => {
    const caller = await admin(c); if (caller instanceof Response) return caller;
    const channels = await deps.repository.listOrganizationChannels(deps.config.appId, caller.organizationId);
    c.header("Cache-Control", "no-store");
    return c.json({ channels: channels.map((channel) => ({ channel: channel.channelId, factoryId: channel.factoryId, enabled: channel.enabled })) });
  });

  app.post(channelsPath, limit, async (c) => {
    if (!sameOrigin(c)) return fail(c, "forbidden", 403);
    const caller = await admin(c); if (caller instanceof Response) return caller;
    const request = await parse(c, FactorySlackChannelBindingRequestSchema);
    if (!request) return fail(c, "invalid_request", 422);
    const installation = await deps.repository.findActiveInstallationForOrganization(deps.config.appId, caller.organizationId);
    if (!installation) return fail(c, "slack_unavailable", 409);
    const installed = await deps.slackRepository.getInstallation(deps.config.appId, installation.teamId);
    if (!installed || installed.state !== "active") return fail(c, "slack_unavailable", 409);
    const authority = { actorId: caller.actorId, organizationId: caller.organizationId, channelId: request.channel, factoryId: request.factoryId };
    const owner = await deps.authorizeFactoryChannel(authority);
    if (!owner || !ActorIdSchema.safeParse(owner.ownerId).success) return fail(c, "forbidden", 403);
    const info = request.enabled ? await deps.api.conversationInfo({ token: botToken(installed), channelId: request.channel }) : null;
    if (info && (!info.canAccess || info.isExternalShared)) return fail(c, "forbidden", 403); // Disabling never needs channel access.
    // Channel metadata comes from outside Matrix; revalidate authority after that latency.
    const recheck = await deps.authorizeFactoryChannel(authority);
    if (!recheck || recheck.ownerId !== owner.ownerId || !await deps.requireOrgAdmin({ actorId: caller.actorId, organizationId: caller.organizationId })) {
      return fail(c, "forbidden", 403);
    }
    try {
      const saved = await deps.repository.saveChannel({
        appId: deps.config.appId, teamId: installation.teamId, channelId: request.channel, organizationId: caller.organizationId,
        ownerId: owner.ownerId, factoryId: request.factoryId, enabled: request.enabled, configuredBy: caller.actorId,
      }, { expectedInstallationGeneration: installation.generation });
      if (!saved) return fail(c, "revision_conflict", 409);
    } catch (error: unknown) {
      if (error instanceof FactorySlackCapacityError) return fail(c, "rate_limited", 429);
      throw error;
    }
    c.header("Cache-Control", "no-store");
    return c.json({ channel: request.channel, factoryId: request.factoryId, enabled: request.enabled });
  });

  /** The caller's enabled factory channel and its active installation (the caller still an organization member, the channel still
   *  internal and reachable by the bot), or an error response. Runs before a post is claimed, so a refusal leaves no claim. */
  async function ownerChannel(c: Context, channelId: string, ownerId: string): Promise<{ channel: FactorySlackChannel; installation: SlackInstallation } | Response> {
    const channel = await deps.repository.findOwnerChannel(deps.config.appId, ownerId, channelId);
    if (!channel) return fail(c, "forbidden", 403);
    const installation = await deps.slackRepository.getInstallation(channel.appId, channel.teamId);
    if (!installation || installation.state !== "active" || installation.organizationId !== channel.organizationId) return fail(c, "forbidden", 403);
    // The binding stays in place after the owner leaves the organization; their computer loses the channel then.
    if (!await deps.isCurrentMember({ actorId: ownerId, organizationId: channel.organizationId })) return fail(c, "forbidden", 403);
    // A channel that became Slack Connect shared (or lost the bot) after it was enabled gets no run output.
    let info: { isExternalShared: boolean; canAccess: boolean };
    try {
      info = await deps.api.conversationInfo({ token: botToken(installation), channelId });
    } catch (error: unknown) {
      if (!(error instanceof SlackApiRateLimitError)) throw error;
      c.header("Retry-After", String(error.retryAfterSeconds));
      return fail(c, "rate_limited", 429);
    }
    if (!info.canAccess || info.isExternalShared) return fail(c, "forbidden", 403);
    return { channel, installation };
  }

  app.post(PLATFORM_FACTORY_PATHS.slackPost, limit, async (c) => {
    c.header("Cache-Control", "no-store");
    const runtime = await deps.authenticateMainComputer(c);
    if (!runtime) return fail(c, "forbidden", 401);
    const request = await parse(c, FactorySlackPostRequestSchema);
    if (!request) return fail(c, "invalid_request", 422);
    // Only the platform's own avatar URLs may become the app's icon.
    // Only the platform's own avatar URLs may become the app's icon. Another URL is dropped, not refused, so a
    // changed avatar origin never blocks an employee's replies: the post keeps the app icon.
    const iconUrl = request.iconUrl && deps.avatarOrigin && isFactoryAvatarUrl(request.iconUrl, deps.avatarOrigin) ? request.iconUrl : undefined;
    if (request.iconUrl && !iconUrl) log("dropped an icon URL that is not a platform avatar URL");
    const target = await ownerChannel(c, request.channel, runtime.ownerId);
    if (target instanceof Response) return target;
    const digest = createHash("sha256").update(`${request.channel}\n${request.threadTs ?? ""}\n${request.text}`).digest("hex");
    const claim = await deps.repository.claimPost({ ownerId: runtime.ownerId, clientMessageId: request.clientMessageId, digest, channelId: request.channel });
    if (claim.outcome === "sent") return c.json({ ts: claim.ts, duplicate: true });
    if (claim.outcome === "conflict") return fail(c, "invalid_request", 409);
    if (claim.outcome === "in_flight") { c.header("Retry-After", "5"); return fail(c, "slack_unavailable", 503); }
    if (claim.outcome === "unknown") return uncertain(c);
    let sendStarted = false;
    try {
      const token = botToken(target.installation);
      sendStarted = true;
      // The Slack client escapes markup exactly once; pass the plain text through.
      const posted = await deps.api.postMessage({ token, channelId: request.channel,
        ...(request.threadTs ? { threadTs: request.threadTs } : {}), text: request.text,
        // An AI Employee's post carries its persona; factory messages keep the bot identity.
        ...(request.username ? { username: request.username } : {}), ...(iconUrl ? { iconUrl } : {}) });
      await deps.repository.settlePost(runtime.ownerId, request.clientMessageId, posted.ts);
      return c.json({ ts: posted.ts, duplicate: false });
    } catch (error: unknown) {
      if (error instanceof SlackApiRateLimitError) {
        await deps.repository.releasePost(runtime.ownerId, request.clientMessageId);
        c.header("Retry-After", String(error.retryAfterSeconds));
        return fail(c, "rate_limited", 429);
      }
      if (!sendStarted) {
        await deps.repository.releasePost(runtime.ownerId, request.clientMessageId);
        return fail(c, "slack_unavailable", 503);
      }
      log(`post outcome unknown: ${error instanceof Error ? error.name : "UnknownError"}`);
      // Slack may have committed before the failure. Never replay an uncertain post.
      await deps.repository.settlePost(runtime.ownerId, request.clientMessageId, null);
      return uncertain(c);
    }
  });

  app.post(PLATFORM_FACTORY_PATHS.slackReact, limit, async (c) => {
    c.header("Cache-Control", "no-store");
    const runtime = await deps.authenticateMainComputer(c);
    if (!runtime) return fail(c, "forbidden", 401);
    const request = await parse(c, FactorySlackReactRequestSchema);
    if (!request) return fail(c, "invalid_request", 422);
    const target = await ownerChannel(c, request.channel, runtime.ownerId);
    if (target instanceof Response) return target;
    try {
      await deps.api.addReaction({ token: botToken(target.installation), channelId: request.channel, ts: request.ts, name: request.emoji });
      return c.json({ reacted: true });
    } catch (error: unknown) {
      if (error instanceof SlackApiRateLimitError) {
        c.header("Retry-After", String(error.retryAfterSeconds));
        return fail(c, "rate_limited", 429);
      }
      log(`reaction failed: ${error instanceof Error ? error.name : "UnknownError"}`);
      return fail(c, "slack_unavailable", 503);
    }
  });

  function botToken(installation: SlackInstallation): string {
    return decryptSlackToken(installation.encryptedBotToken, deps.config.tokenEncryptionKey, `${installation.appId}:${installation.teamId}`);
  }

  function sameOrigin(c: Context): boolean {
    const origin = c.req.header("origin");
    const bearer = /^Bearer [A-Za-z0-9._~-]{1,4096}$/i.test(c.req.header("authorization") ?? "");
    // Cookie-bearing requests never inherit the native Bearer bypass.
    return origin === publicOrigin || (origin === undefined && bearer && !c.req.header("cookie"));
  }

  return app;
}

async function parse<T>(c: Context, schema: z.ZodType<T>): Promise<T | null> {
  let body: unknown;
  try { body = await c.req.json(); } catch (error: unknown) {
    if (error instanceof Error && error.name === "BodyLimitError") throw error;
    if (!(error instanceof SyntaxError)) console.warn("[factory-slack] body parse failed", error instanceof Error ? error.name : "UnknownError");
    return null;
  }
  const parsed = schema.safeParse(body);
  return parsed.success ? parsed.data : null;
}

function uncertain(c: Context) {
  return c.json({ ...factoryErrorBody("slack_unavailable"), delivery: "uncertain" }, 409);
}

function fail(c: Context, code: FactoryErrorCode, status: ContentfulStatusCode) {
  c.header("Cache-Control", "no-store");
  return c.json(factoryErrorBody(code), status);
}
