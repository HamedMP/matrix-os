import { createHash, createHmac, randomBytes } from "node:crypto";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod/v4";
import { SLACK_OAUTH_COMPLETION_PATH, SlackOAuthCallbackQuerySchema } from '@matrix-os/contracts/slack-bridge';
import { createSlackContextRoutes } from "./context-routes.js";
import { createSlackLinkPage } from "./link-page.js";
import { createSlackReplyRoutes } from "./reply-routes.js";
import { createSlackReactionRoutes } from "./reaction-routes.js";
import { SLACK_BOT_SCOPES } from "./api.js";
import { SlackRepositoryError, type SlackReceiptClaim, type SlackReceiptKey, type SlackRepository } from "./repository.js";
import type { SlackDatabase } from "./database.js";
import { decryptSlackToken, encryptSlackToken, verifySlackSignature } from "./security.js";
import { SLACK_AT_CAP_NOTICE, SLACK_CONNECT_DM_TEXT, SLACK_ROUTE_DISABLED_NOTICE, type SlackRoute } from "@matrix-os/contracts";
import { SLACK_ROUTES_FLAG, type MessagingFeatureGate } from "../messaging-rabbit/feature-gate.js";
import type { SlackRouteSettingsRepository, SlackMessagingV2Database } from "./route-settings.js";
import { slackReplayEventId, type SlackReplayStore } from "./replay.js";
import { createSlackSettingsRoutes } from "./settings-routes.js";
import { createSlackChannelRoutes } from "./channel-routes.js";
import { createSlackSpendRoutes } from "./spend-routes.js";
import type { SlackSpendRepository } from "./spend.js";
import type { MessagingAnalytics, MessagingEvent } from "../messaging-rabbit/analytics.js";
import type { Kysely, Transaction } from "kysely";
import { createSlackProgressRoutes, type SlackProgressDatabase } from "./progress-routes.js";
import { createSlackInteractionRoutes, type SlackDecisionRelay } from "./interaction-routes.js";
import { ActorIdSchema, OrganizationIdSchema, SlackAppIdSchema, SlackChannelIdSchema, SlackHomeAuthorityRevoked, SlackHomeRequestUnsent, SlackTeamIdSchema, SlackTokenSchema,
  SlackTimestampSchema, SlackUserIdSchema, type SlackApi, type SlackAppConfig, type SlackAuthorityDependencies, type SlackChannelBindingWrite, type SlackInboundEvent } from "./types.js";

const EventSchema = z.object({ type: z.string().max(80), user: SlackUserIdSchema.optional(), channel: SlackChannelIdSchema.optional(),
  channel_type: z.string().max(32).optional(), text: z.string().max(40_000).optional(), ts: SlackTimestampSchema.optional(),
  thread_ts: SlackTimestampSchema.optional(), is_ext_shared: z.boolean().optional(), user_team: SlackTeamIdSchema.optional(), bot_id: z.string().max(128).optional(), subtype: z.string().max(80).optional() }).passthrough();
const EnvelopeSchema = z.object({ type: z.literal("event_callback"), api_app_id: SlackAppIdSchema, team_id: SlackTeamIdSchema,
  event_id: z.string().regex(/^Ev[A-Za-z0-9]{1,126}$/), is_ext_shared_channel: z.boolean().optional(), event: EventSchema }).passthrough();
const CallbackQuerySchema = SlackOAuthCallbackQuerySchema;
const ChallengeSchema = z.object({ type: z.literal("url_verification"), challenge: z.string().min(1).max(1_024), api_app_id: SlackAppIdSchema.optional() }).passthrough();
const digest = (text: string) => createHash("sha256").update(text).digest("hex");

/** Require a provider send time beyond the link's ambiguous confirmation millisecond. */
function sentAfterLink(timestamp: string, createdAt: Date): boolean {
  const [seconds, fraction] = timestamp.split(".");
  const confirmedAt = createdAt.getTime();
  if (!seconds || !fraction || !Number.isFinite(confirmedAt)) return false;
  const milliseconds = BigInt(seconds) * 1_000n + BigInt(fraction.padEnd(3, "0").slice(0, 3));
  return milliseconds > BigInt(confirmedAt);
}

export type SlackAppRouteOptions = SlackAuthorityDependencies & {
  config: SlackAppConfig; repository: SlackRepository; api: SlackApi; now?: () => Date;
  /** Spec 2795 messaging v2: route switches, connect DM and replay. Applies only while `messaging_slack_routes` (and its parents) is on for the org. */
  messaging?: { gate: MessagingFeatureGate; routeSettings: SlackRouteSettingsRepository; replay: SlackReplayStore;
    /** B2: progress checklist and requester-only prompts. */
    db?: Kysely<SlackProgressDatabase>; relayDecision?: SlackDecisionRelay;
    /** B6: spend per requester with monthly caps. */
    spend?: SlackSpendRepository;
    analytics?: MessagingAnalytics };
};

export function createSlackAppRoutes(options: SlackAppRouteOptions): Hono & { shutdownSlack(): Promise<void>; replayPending(): Promise<void>; recoverInteractions(): Promise<unknown> } {
  const app = new Hono();
  const now = options.now ?? (() => new Date());
  const publicUrl = new URL(options.config.publicBaseUrl);
  if (publicUrl.protocol !== "https:" || publicUrl.username || publicUrl.password || publicUrl.search || publicUrl.hash || publicUrl.pathname !== "/") throw new Error("Slack public origin unavailable");
  const callbackUrl = `${publicUrl.origin}/api/slack/oauth/callback`;
  const activeEvents = new Set<Promise<Response>>();
  let closed = false;
  const limit = bodyLimit({ maxSize: 256 * 1024, onError: (c) => fail(c, "Request too large", 413) });
  app.onError((error, c) => {
    console.warn("[slack] request failed", error.name);
    return fail(c, "Slack unavailable", 503);
  });
  app.use("/api/slack/*", async (c, next) => {
    if (["POST", "PUT", "PATCH", "DELETE"].includes(c.req.method)) {
      const origin = c.req.header("origin");
      const bearer = /^Bearer [A-Za-z0-9._~-]{1,4096}$/i.test(c.req.header("authorization") ?? "");
      // Cookie-bearing requests never inherit a Bearer bypass; the auth resolver must authenticate the Bearer for native callers.
      if (origin !== publicUrl.origin && !(origin === undefined && bearer && !c.req.header("cookie"))) return fail(c, "Forbidden", 403);
    }
    await next();
  });
  async function actor(c: Context) {
    const parsed = ActorIdSchema.safeParse(await options.resolveActor(c));
    return parsed.success ? parsed.data : null;
  }

  app.post("/api/slack/install", limit, async (c) => {
    const actorId = await actor(c); if (!actorId) return fail(c, "Unauthorized", 401);
    const request = await parse(c, z.object({ organizationId: OrganizationIdSchema }).strict());
    if (!request) return fail(c, "Invalid request", 422);
    if (!await options.requireOrgAdmin({ actorId, organizationId: request.organizationId })) return fail(c, "Forbidden", 403);
    const token = randomBytes(32).toString("base64url");
    await options.repository.createOAuthState({ hash: digest(token), appId: options.config.appId, actorId, organizationId: request.organizationId });
    const url = new URL("https://slack.com/oauth/v2/authorize");
    url.search = new URLSearchParams({ client_id: options.config.clientId, scope: SLACK_BOT_SCOPES.join(","), redirect_uri: callbackUrl, state: token }).toString();
    c.header("Cache-Control", "no-store"); return c.json({ url: url.toString() });
  });

  app.get("/api/slack/oauth/callback", limit, async (c) => {
    c.header('Cache-Control', 'no-store'); c.header('Referrer-Policy', 'no-referrer');
    const actorId = await actor(c);
    if (!actorId) {
      const query = CallbackQuerySchema.safeParse(c.req.query());
      if (query.success && c.req.header('accept')?.includes('text/html') && !c.req.header('authorization')) {
        // The browser refreshes its own Clerk session. State never supplies identity.
        return c.redirect(SLACK_OAUTH_COMPLETION_PATH + '?' + new URLSearchParams(query.data).toString(), 303);
      }
      return fail(c, "Unauthorized", 401);
    }
    const parsed = CallbackQuerySchema.safeParse(c.req.query()); if (!parsed.success) return fail(c, "Invalid request", 422);
    const hash = digest(parsed.data.state);
    const state = await options.repository.getOAuthState(hash);
    if (!state) return fail(c, "Request expired", 409);
    if (state.appId !== options.config.appId || state.actorId !== actorId || !await options.requireOrgAdmin({ actorId, organizationId: state.organizationId })) return fail(c, "Forbidden", 403);
    try { await options.repository.consumeOAuthState(hash, actorId); } catch (error: unknown) { return repositoryFailure(c, error); }
    const installed = await options.api.exchangeCode({ code: parsed.data.code, redirectUri: callbackUrl });
    if (installed.appId !== options.config.appId) return fail(c, "Forbidden", 403);
    // Provider latency must not let an expired administrator privilege commit installation.
    if (!await options.requireOrgAdmin({ actorId, organizationId: state.organizationId })) return fail(c, "Forbidden", 403);
    try {
      await options.repository.saveInstallation({ ...installed, organizationId: state.organizationId, installedBy: actorId,
        encryptedBotToken: encryptSlackToken(installed.botToken, options.config.tokenEncryptionKey, `${installed.appId}:${installed.teamId}`) }, { oauthStateHash: hash });
    } catch (error: unknown) { return repositoryFailure(c, error); }
    c.header("Cache-Control", "no-store"); return c.json({ connected: true, teamId: installed.teamId });
  });

  app.post("/api/slack/link/complete", limit, async (c) => {
    const actorId = await actor(c); if (!actorId) return fail(c, "Unauthorized", 401);
    const request = await parse(c, z.object({ token: SlackTokenSchema }).strict()); if (!request) return fail(c, "Invalid request", 422);
    const hash = digest(request.token);
    const challenge = await options.repository.getChallenge(hash); if (!challenge) return fail(c, "Request expired", 409);
    const installed = await options.repository.getInstallation(challenge.appId, challenge.teamId);
    if (!installed || installed.appId !== options.config.appId || installed.state !== "active") return fail(c, "Forbidden", 403);
    if (!await options.isCurrentMember({ actorId, organizationId: installed.organizationId })) return fail(c, "Forbidden", 403);
    try { await options.repository.completeLink({ hash, actorId, organizationId: installed.organizationId }); } catch (error: unknown) { return repositoryFailure(c, error); }
    if (options.messaging && await options.messaging.gate.isEnabled(SLACK_ROUTES_FLAG, installed.organizationId)) scheduleReplay(installed, challenge.slackUserId);
    return c.json({ connected: true });
  });

  app.delete("/api/slack/workspaces/:teamId/link", limit, async (c) => {
    const actorId = await actor(c); if (!actorId) return fail(c, "Unauthorized", 401);
    const teamId = SlackTeamIdSchema.safeParse(c.req.param("teamId")); if (!teamId.success) return fail(c, "Invalid request", 422);
    await options.repository.removeLink(options.config.appId, teamId.data, actorId); return c.body(null, 204);
  });
  async function adminInstallation(c: Context) {
    const actorId = await actor(c); if (!actorId) return fail(c, "Unauthorized", 401);
    const teamId = SlackTeamIdSchema.safeParse(c.req.param("teamId")); if (!teamId.success) return fail(c, "Invalid request", 422);
    const installed = await options.repository.getInstallation(options.config.appId, teamId.data);
    if (!installed || !await options.requireOrgAdmin({ actorId, organizationId: installed.organizationId })) return fail(c, "Forbidden", 403);
    return installed;
  }
  // Admins may also cancel a pending reinstall after the Slack webhook revoked the workspace.
  app.get("/api/slack/workspaces/:teamId", async (c) => {
    c.header("Cache-Control", "no-store");
    const installed = await adminInstallation(c);
    if (installed instanceof Response) return installed;
    return c.json({ state: installed.state, generation: installed.generation });
  });
  app.delete("/api/slack/workspaces/:teamId", limit, async (c) => {
    const installed = await adminInstallation(c);
    if (installed instanceof Response) return installed;
    return fail(c, "Use the current workspace installation", 422);
  });
  // Older servers have no handler for this operation. They cannot interpret a guarded request as an unconditional removal.
  app.delete("/api/slack/workspaces/:teamId/disconnect", limit, async (c) => {
    const installed = await adminInstallation(c);
    if (installed instanceof Response) return installed;
    const snapshot = await parse(c, z.object({ generation: z.number().int().positive() }).strict());
    if (!snapshot) return fail(c, "Invalid request", 422);
    try {
      await options.repository.revokeInstallation(options.config.appId, installed.teamId, {
        source: "administrator", expectedGeneration: snapshot.generation, inTransaction: purgeIn(options.config.appId, installed.teamId),
      });
    } catch (error: unknown) { return repositoryFailure(c, error); }
    return c.body(null, 204);
  });
  app.put("/api/slack/workspaces/:teamId/channels/:channelId", limit, async (c) => {
    const actorId = await actor(c); if (!actorId) return fail(c, "Unauthorized", 401);
    const params = z.object({ teamId: SlackTeamIdSchema, channelId: SlackChannelIdSchema }).safeParse(c.req.param());
    const request = await parse(c, z.object({ scopeId: z.uuid(), approvedOutput: z.literal(true), baseRevision: z.number().int().min(0),
      generation: z.number().int().positive().optional() }).strict()); if (!params.success || !request || params.data.channelId.startsWith("D")) return fail(c, "Invalid request", 422);
    const installed = await options.repository.getInstallation(options.config.appId, params.data.teamId);
    if (!installed || installed.state !== "active" || !await options.requireOrgAdmin({ actorId, organizationId: installed.organizationId })) return fail(c, "Forbidden", 403);
    const generation = request.generation ?? 1;
    if (generation !== installed.generation) return fail(c, "Workspace changed", 409);
    const binding = { appId: installed.appId, teamId: installed.teamId, channelId: params.data.channelId, organizationId: installed.organizationId, scopeId: request.scopeId, approvedOutput: request.approvedOutput, configuredBy: actorId };
    if (!await options.authorizeChannelBinding({ ...binding, actorId })) return fail(c, "Forbidden", 403);
    const channel = await options.api.conversationInfo({ token: decryptSlackToken(installed.encryptedBotToken, options.config.tokenEncryptionKey, `${installed.appId}:${installed.teamId}`), channelId: binding.channelId });
    if (!channel.canAccess || channel.isExternalShared) return fail(c, "Forbidden", 403);
    // Metadata is fetched outside Matrix authority. Revalidate after that latency.
    if (!await options.authorizeChannelBinding({ ...binding, actorId })
      || !await options.requireOrgAdmin({ actorId, organizationId: installed.organizationId })) return fail(c, "Forbidden", 403);
    let saved: SlackChannelBindingWrite;
    try {
      saved = await options.repository.saveChannelBinding(binding, { expectedInstallationGeneration: generation, baseRevision: request.baseRevision });
    } catch (error: unknown) { return repositoryFailure(c, error); }
    if (saved.status === "conflict") return c.json({ error: "conflict", current: saved.current }, 409);
    return c.json({ connected: true, revision: saved.revision });
  });

  type ActiveInstallation = NonNullable<Awaited<ReturnType<SlackRepository["getInstallation"]>>>;
  type RouteAuthorization = { linkGeneration: string; scopeId: string | null; replayed: boolean; workspaceDefaultEnabled: boolean };
  type RouteDisposition = "held" | "disabled_route" | "at_cap" | "connect_off" | "unavailable";
  type RouteOutcome = { status: "route"; authority: RouteAuthorization } | { status: RouteDisposition };

  /** Linked-sender admission: membership, binding, destination pinning, then the home RPC. */
  async function admit(activeInstallation: ActiveInstallation, inbound: SlackInboundEvent, key: SlackReceiptKey,
    leaseToken: string, signal: AbortSignal, authority?: RouteAuthorization): Promise<"admitted" | "unavailable"> {
    const { appId, teamId } = key;
    const link = await options.repository.getLink(appId, teamId, inbound.userId);
    if (!link || link.organizationId !== activeInstallation.organizationId || (!authority?.replayed && !sentAfterLink(inbound.ts, link.createdAt))
      || !await options.isCurrentMember({ actorId: link.actorId, organizationId: activeInstallation.organizationId })) return "unavailable";
    const binding = inbound.kind === "mention" ? await options.repository.getChannelBinding(appId, teamId, inbound.channelId) : null;
    if (inbound.kind === "mention" && (!binding || !binding.approvedOutput || binding.organizationId !== activeInstallation.organizationId)) return "unavailable";
    if (authority && (authority.linkGeneration !== link.generation || authority.scopeId !== (binding?.scopeId ?? null))) return "unavailable";
    signal.throwIfAborted();
    const pinned = await options.repository.getEventDestination(key);
    if (pinned && (!pinned.runtimeId || pinned.actorId !== link.actorId || pinned.organizationId !== activeInstallation.organizationId
      || pinned.scopeId !== (binding?.scopeId ?? null) || pinned.installationGeneration !== activeInstallation.generation
      || pinned.linkGeneration !== link.generation)) return "unavailable";
    let destination = pinned;
    if (!destination) {
      const resolved = await options.resolveDestination({ installation: activeInstallation, link, binding, event: inbound });
      const ownerId = ActorIdSchema.parse(resolved.ownerId);
      if (inbound.kind === "direct_message" && ownerId !== link.actorId) throw new Error("Slack personal destination mismatch");
      if (!/^[A-Za-z0-9:_-]{1,160}$/.test(resolved.runtimeId)) throw new Error("Slack destination unavailable");
      destination = { ...key, ownerId, runtimeId: resolved.runtimeId, actorId: link.actorId, slackUserId: inbound.userId,
        organizationId: activeInstallation.organizationId, channelId: inbound.channelId, threadTs: inbound.threadTs ?? inbound.ts, eventTs: inbound.ts,
        scopeId: binding?.scopeId ?? null, installationGeneration: activeInstallation.generation, linkGeneration: link.generation };
      await options.repository.recordDestination(key, leaseToken, destination);
    }
    if ((await options.repository.getLink(appId, teamId, inbound.userId))?.generation !== link.generation) return "unavailable";
    const pinnedDestination = destination;
    // Transport resolves and signs the home request before this live check.
    const verifyAuthority = async () => {
      if (!await options.isCurrentMember({ actorId: link.actorId, organizationId: activeInstallation.organizationId })) return false;
      signal.throwIfAborted();
      return options.repository.beginDispatch({ destination: pinnedDestination, leaseToken, linkGeneration: link.generation,
        checkChannelRoute: options.messaging !== undefined && inbound.kind === "mention", workspaceDefaultEnabled: authority?.workspaceDefaultEnabled });
    };
    try {
      const dispatched = await options.dispatch({ installation: activeInstallation, link, binding, event: inbound, destination: pinnedDestination, signal, verifyAuthority });
      if (dispatched.ownerId !== pinnedDestination.ownerId) throw new Error("Slack destination changed");
      return "admitted";
    } catch (error: unknown) {
      if (error instanceof SlackHomeAuthorityRevoked) return "unavailable";
      throw error;
    }
  }

  async function admitV2(installation: ActiveInstallation, inbound: SlackInboundEvent, key: SlackReceiptKey, claim: Extract<SlackReceiptClaim, { outcome: "claimed" }>,
    signal: AbortSignal, enabled: boolean, replayed = false) {
    const { leaseToken } = claim;
    let confirmedUnsent = false;
    let outcome: "admitted" | RouteDisposition | undefined;
    try {
      const route = await routeV2(installation, inbound, signal, enabled, leaseToken, replayed);
      outcome = route.status === "route" ? await admit(installation, inbound, key, leaseToken, signal, route.authority) : route.status;
      return outcome;
    } catch (error) {
      confirmedUnsent = error instanceof SlackHomeRequestUnsent && !claim.dispatchPreviouslyStarted;
      throw error;
    } finally {
      if (outcome !== "admitted" && inbound.kind === "mention") await options.messaging?.spend?.releaseUnadmitted(key, leaseToken, confirmedUnsent);
    }
  }

  /** Spec 2795 R-S1/R-S2. Report whether policy permits admission or disposed of the event. */
  async function routeV2(activeInstallation: ActiveInstallation, inbound: SlackInboundEvent, signal: AbortSignal, enabled: boolean, leaseToken: string, replayed = false): Promise<RouteOutcome> {
    const messaging = options.messaging!;
    // Ids and states only (spec 2795): the subject is the organization, never a Slack id.
    const track = (event: MessagingEvent) => messaging.analytics?.capture(activeInstallation.organizationId, event);
    const { appId, teamId } = inbound;
    const token = () => decryptSlackToken(activeInstallation.encryptedBotToken, options.config.tokenEncryptionKey, `${appId}:${teamId}`);
    const settings = await messaging.routeSettings.get(appId, teamId);
    const link = await options.repository.getLink(appId, teamId, inbound.userId);
    const useSavedSwitches = enabled || settings.revision > 0;
    if (!replayed && link?.organizationId === activeInstallation.organizationId && !sentAfterLink(inbound.ts, link.createdAt)) {
      return { status: "unavailable" };
    }
    if (!link || link.organizationId !== activeInstallation.organizationId
      || !await options.isCurrentMember({ actorId: link.actorId, organizationId: activeInstallation.organizationId })) {
      // A replay is already held under its original id and expiry: fail it so that row stays, never hold a second copy.
      if (replayed) throw new Error("Slack replay requester unlinked");
      if (!enabled) return { status: "unavailable" };
      track({ event: "messaging_slack_route_refused", reason: settings.connectDm ? "unlinked" : "connect_off" });
      if (!settings.connectDm) return { status: "connect_off" };
      if (await messaging.replay.hold(inbound, activeInstallation.generation) === "forbidden") return { status: "unavailable" };
      // A link may have completed while this message was being held; the periodic replay pass picks it up.
      const sent = await sendNotice(appId, teamId, `connect:${inbound.userId}`, async () => {
        const linkToken = createHmac("sha256", options.config.signingSecret).update(`matrix-slack-link-v1:${appId}:${teamId}:${inbound.eventId}:${inbound.userId}`).digest("base64url");
        await options.repository.createChallenge({ hash: digest(linkToken), appId, teamId, slackUserId: inbound.userId, expectedGeneration: activeInstallation.generation });
        const url = new URL("/slack/link", publicUrl.origin); url.searchParams.set("token", linkToken);
        // Posting to a user id opens the app's private DM with that person.
        await options.api.postMessage({ token: token(), channelId: inbound.kind === "direct_message" ? inbound.channelId : inbound.userId,
          text: `${SLACK_CONNECT_DM_TEXT} ${url.toString()}`, signal });
      });
      if (sent) track({ event: "messaging_slack_connect_sent" });
      return { status: "held" };
    }
    const binding = inbound.kind === "mention" ? await options.repository.getChannelBinding(appId, teamId, inbound.channelId) : null;
    // R-S10: an admin-disabled channel never runs, even with a project binding.
    const channelRoute = inbound.kind === "mention" ? await messaging.routeSettings.channelRoute(appId, teamId, inbound.channelId) : null;
    const blockedChannel = channelRoute?.route === "disabled" || channelRoute?.route === "org_agent";
    const route: SlackRoute = inbound.kind === "direct_message" ? "dm"
      : !blockedChannel && binding?.approvedOutput && binding.organizationId === activeInstallation.organizationId ? "bound" : "unbound";
    const authority = { linkGeneration: link.generation, scopeId: binding?.scopeId ?? null, replayed, workspaceDefaultEnabled: !enabled };
    // Without saved workspace switches, retain the two legacy routes. Channel denials and
    // spend settings are independently configurable and still apply with the child flag off.
    if (route === "dm" && (!useSavedSwitches || settings.routes.dm)) {
      track({ event: "messaging_slack_route_admitted", route: "dm" });
      return { status: "route", authority };
    }
    if (route === "bound" && (!useSavedSwitches || settings.routes.bound)) {
      const orgId = activeInstallation.organizationId;
      const reserved = messaging.spend
        ? await messaging.spend.reserve({ appId, teamId, eventId: inbound.eventId, orgId, actorId: link.actorId }, { onlyWithSavedControls: !useSavedSwitches, leaseToken })
        : { status: "reserved" as const };
      if (reserved.status !== "at_cap") {
        track({ event: "messaging_slack_route_admitted", route: "bound" });
        return { status: "route", authority };
      }
      track({ event: "messaging_slack_at_cap" });
      await sendNotice(appId, teamId, `cap:${inbound.userId}`, () => options.api.postMessage({ token: token(), channelId: inbound.userId, text: SLACK_AT_CAP_NOTICE, signal }));
      return { status: "at_cap" };
    }
    if (!useSavedSwitches && !blockedChannel) return { status: "unavailable" };
    // Only a request that is actually refused counts as a disabled-route refusal.
    track({ event: "messaging_slack_route_refused", reason: "disabled_route" });
    await sendNotice(appId, teamId, `route:${route}:${inbound.channelId}`, () => options.api.postMessage({ token: token(), channelId: inbound.channelId,
      text: SLACK_ROUTE_DISABLED_NOTICE[route], ...(inbound.kind === "mention" ? { threadTs: inbound.threadTs ?? inbound.ts } : {}), signal }));
    return { status: "disabled_route" };
  }

  /** R-S2: replay a newly linked person's held messages once, each under its own receipt. */
  async function replayHeld(installation: ActiveInstallation, slackUserId: string): Promise<void> {
    const messaging = options.messaging!;
    // Held rows are leased in place, never removed up front: a crash anywhere below leaves them for the next pass.
    for (const leased of await messaging.replay.claim(installation.appId, installation.teamId, slackUserId, installation.generation)) {
      const held = leased.event;
      let completed = false;
      try {
        if (closed) continue;
        const key = { appId: held.appId, teamId: held.teamId, eventId: slackReplayEventId(held.eventId) };
        // The replay runs under its own receipt, so the owner computer must see the same event id for replies and context.
        const replayed: SlackInboundEvent = { ...held, eventId: key.eventId };
        // A pre-upgrade completed receipt may have skipped the home entirely. Recheck
        // using the same idempotency key whenever the original held row still exists.
        const claim = await options.repository.claimEvent(key, digest(JSON.stringify(held)), { replayGeneration: leased.generation });
        if (claim.outcome !== "claimed") continue;
        try {
          const outcome = await deadline(async (signal) => {
            if (!await messaging.gate.isEnabled(SLACK_ROUTES_FLAG, installation.organizationId)) return "unavailable";
            return admitV2(installation, replayed, key, claim, signal, true, true);
          });
          // Terminal refusals already recorded their denial notice or spend decision.
          const terminal = outcome === "disabled_route" || outcome === "at_cap";
          const settled = await options.repository.settleEvent(key, claim.leaseToken, outcome === "admitted" || terminal, leased.generation);
          completed = settled && (outcome === "admitted" || terminal);
          if (completed && outcome === "admitted") options.messaging?.analytics?.capture(installation.organizationId, { event: "messaging_slack_replayed" });
        } catch (error: unknown) {
          console.warn("[slack] held message replay failed", error instanceof Error ? error.name : "UnknownError");
          await options.repository.settleEvent(key, claim.leaseToken, false, leased.generation);
        }
      } finally {
        // The row is deleted only once its receipt is complete; anything else goes back with its original 24 h expiry.
        await (completed ? messaging.replay.complete(leased) : messaging.replay.release(leased));
      }
    }
  }

  /** Messaging v2 workspace state is removed in the same transaction that revokes the installation. */
  const purgeIn = (appId: string, teamId: string) => options.messaging
    ? (trx: Transaction<SlackDatabase>) => options.messaging!.routeSettings.purgeWorkspace(appId, teamId, trx as unknown as Transaction<SlackMessagingV2Database>)
    : undefined;

  /** A daily notice: claim it, send it, and release the claim if the send fails so a retry can still send it. */
  async function sendNotice(appId: string, teamId: string, key: string, send: () => Promise<unknown>): Promise<boolean> {
    if (!await options.messaging!.routeSettings.claimNotice(appId, teamId, key)) return false;
    try { await send(); return true; }
    catch (error: unknown) {
      await options.messaging!.routeSettings.releaseNotice(appId, teamId, key);
      throw error;
    }
  }

  /** Replays share the webhook work cap; over the cap they wait for the periodic pass. */
  function scheduleReplay(installation: ActiveInstallation, slackUserId: string): boolean {
    if (closed || activeEvents.size >= 256) return false;
    const replay = replayHeld(installation, slackUserId).then(() => new Response(null), (error: unknown) => {
      console.warn("[slack] held message replay unavailable", error instanceof Error ? error.name : "UnknownError");
      return new Response(null);
    });
    activeEvents.add(replay);
    void replay.finally(() => { activeEvents.delete(replay); });
    return true;
  }

  /** Periodic pass: replay held messages of people who are linked now (retries, and links that raced a hold). */
  async function replayPending(): Promise<void> {
    const messaging = options.messaging;
    if (!messaging || closed) return;
    for (const pending of await messaging.replay.pendingUsers(20)) {
      if (pending.appId !== options.config.appId) continue;
      const installation = await options.repository.getInstallation(pending.appId, pending.teamId);
      if (!installation || installation.state !== "active") continue;
      if (!await messaging.gate.isEnabled(SLACK_ROUTES_FLAG, installation.organizationId)) continue;
      const link = await options.repository.getLink(pending.appId, pending.teamId, pending.slackUserId);
      if (!link || link.organizationId !== installation.organizationId) continue;
      if (!scheduleReplay(installation, pending.slackUserId)) break;
    }
  }

  async function receiveEvent(c: Context, signal: AbortSignal): Promise<Response> {
    const body = await c.req.text();
    if (!verifySlackSignature({ secret: options.config.signingSecret, body, timestamp: c.req.header("x-slack-request-timestamp"), signature: c.req.header("x-slack-signature"), now: now() })) return fail(c, "Unauthorized", 401);
    let payload: unknown;
    try { payload = JSON.parse(body); } catch (error: unknown) { if (!(error instanceof SyntaxError)) console.warn("[slack] event parse failed"); return fail(c, "Invalid request", 422); }
    const challenge = ChallengeSchema.safeParse(payload);
    if (challenge.success) {
      if (challenge.data.api_app_id && challenge.data.api_app_id !== options.config.appId) return fail(c, "Forbidden", 403);
      return c.json({ challenge: challenge.data.challenge });
    }
    const envelope = EnvelopeSchema.safeParse(payload); if (!envelope.success) return fail(c, "Invalid request", 422);
    const { api_app_id: appId, team_id: teamId, event_id: eventId, event } = envelope.data;
    if (appId !== options.config.appId) return fail(c, "Forbidden", 403);
    const revocation = event.type === "app_uninstalled" || event.type === "tokens_revoked";
    const installed = await options.repository.getInstallation(appId, teamId);
    if ((!installed || installed.state !== "active") && !revocation) return fail(c, "Forbidden", 403);
    if (envelope.data.is_ext_shared_channel || event.is_ext_shared || (event.user_team && event.user_team !== teamId)) return c.json({ received: true });
    const relevant = event.type === "app_mention" || (event.type === "message" && event.channel_type === "im");
    if (event.bot_id || event.subtype || (event.user && event.user === installed?.botUserId) || (!relevant && !revocation)) return c.json({ received: true });
    if (relevant && !event.text?.trim()) return c.json({ received: true });
    if (relevant && (!event.user || !event.channel || !event.ts
      || (event.type === "message" && !event.channel.startsWith("D")) || (event.type === "app_mention" && event.channel.startsWith("D")))) return fail(c, "Invalid request", 422);
    const key = { appId, teamId, eventId };
    const claim = await options.repository.claimEvent(key, digest(body));
    if (claim.outcome === "conflict") return fail(c, "Conflicting delivery", 409);
    if (claim.outcome === "busy") return fail(c, "Slack unavailable", 503);
    if (claim.outcome === "completed") return c.json({ received: true });
    try {
      await (async () => {
        if (revocation) {
          if (installed?.state === "active") {
            if (!options.api.isTokenRevoked) throw new Error("Slack credential verification unavailable");
            const token = decryptSlackToken(installed.encryptedBotToken, options.config.tokenEncryptionKey, `${appId}:${teamId}`);
            // The webhook identifies the workspace. A credential check identifies the installation that can be removed.
            if (!await options.api.isTokenRevoked({ token, signal })) return;
          }
          await options.repository.revokeInstallation(appId, teamId, {
            expectedGeneration: installed?.generation ?? null, inTransaction: purgeIn(appId, teamId),
          });
          return;
        }
        const activeInstallation = installed!; // Non-revocation events passed the active-installation guard above.
        const inbound: SlackInboundEvent = { eventId, appId, teamId, userId: event.user!, channelId: event.channel!, ts: event.ts!,
          ...(event.thread_ts ? { threadTs: event.thread_ts } : {}), text: event.text!, kind: event.type === "app_mention" ? "mention" : "direct_message" };
        if (inbound.kind === "direct_message" && /^connect$/i.test(inbound.text.trim())) {
          // Stable per delivery so a lost Slack response can retry the same private challenge. Only its hash persists.
          const token = createHmac("sha256", options.config.signingSecret).update(`matrix-slack-link-v1:${appId}:${teamId}:${eventId}:${inbound.userId}`).digest("base64url");
          await options.repository.createChallenge({ hash: digest(token), appId, teamId, slackUserId: inbound.userId, expectedGeneration: activeInstallation.generation });
          const url = new URL("/slack/link", publicUrl.origin); url.searchParams.set("token", token);
          await options.api.postMessage({ token: decryptSlackToken(activeInstallation.encryptedBotToken, options.config.tokenEncryptionKey, `${appId}:${teamId}`),
            channelId: inbound.channelId, text: `Connect your Matrix account privately: ${url.toString()}`, signal });
          return;
        }
        if (options.messaging) {
          const enabled = await options.messaging.gate.isEnabled(SLACK_ROUTES_FLAG, activeInstallation.organizationId);
          await admitV2(activeInstallation, inbound, key, claim, signal, enabled);
          return;
        }
        await admit(activeInstallation, inbound, key, claim.leaseToken, signal);
      })();
      if (!await options.repository.settleEvent(key, claim.leaseToken, true)) return fail(c, "Slack unavailable", 503);
      return c.json({ received: true });
    } catch (error: unknown) {
      console.warn("[slack] event enqueue failed", error instanceof Error ? error.name : "UnknownError");
      await options.repository.settleEvent(key, claim.leaseToken, false); return fail(c, "Slack unavailable", 503);
    }
  }
  app.post("/webhooks/slack/events", limit, async (c) => {
    if (closed || activeEvents.size >= 256) return fail(c, "Slack unavailable", 503);
    try { return await deadline((signal) => {
      const operation = receiveEvent(c, signal);
      activeEvents.add(operation);
      void operation.then(() => { activeEvents.delete(operation); }, () => { activeEvents.delete(operation); });
      return operation;
    }); }
    catch (error: unknown) {
      if (error instanceof Error && error.name === "BodyLimitError") throw error;
      console.warn("[slack] ingress deadline failed", error instanceof Error ? error.name : "UnknownError");
      return fail(c, "Slack unavailable", 503);
    }
  });
  app.route("/", createSlackReplyRoutes(options));
  app.route("/", createSlackReactionRoutes(options));
  app.route("/", createSlackContextRoutes(options));
  app.route("/", createSlackLinkPage(options));
  if (options.messaging?.spend) app.route("/", createSlackSpendRoutes({ ...options, spend: options.messaging.spend, gate: options.messaging.gate }));
  if (options.messaging) app.route("/", createSlackChannelRoutes({ ...options, routeSettings: options.messaging.routeSettings, gate: options.messaging.gate }));
  if (options.messaging) app.route("/", createSlackSettingsRoutes({ appId: options.config.appId, routeSettings: options.messaging.routeSettings,
    gate: options.messaging.gate, resolveActor: options.resolveActor, requireOrgAdmin: options.requireOrgAdmin, isCurrentMember: options.isCurrentMember, now }));
  const progressDb = options.messaging?.db;
  if (progressDb) app.route("/", createSlackProgressRoutes({ ...options, db: progressDb, gate: options.messaging!.gate }));
  const interactions = progressDb && options.messaging?.relayDecision
    ? createSlackInteractionRoutes({ ...options, db: progressDb, relayDecision: options.messaging.relayDecision, gate: options.messaging.gate }) : null;
  if (interactions) app.route("/", interactions);
  /** Relays approval decisions whose lease expired (restart or a full relay set); called by the periodic Slack sweep. */
  const recoverInteractions = () => interactions?.recoverInteractions() ?? Promise.resolve();
  return Object.assign(app, { replayPending, recoverInteractions, async shutdownSlack() { closed = true; await Promise.allSettled([...activeEvents, interactions?.shutdown()]); } });
}

async function deadline<T>(operation: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => { timer = setTimeout(() => { controller.abort(); reject(new Error("Slack enqueue timeout")); }, 1_800); });
  try { return await Promise.race([operation(controller.signal), timeout]); } finally { if (timer) clearTimeout(timer); }
}
async function parse<T>(c: Context, schema: z.ZodType<T>): Promise<T | null> {
  try { const parsed = schema.safeParse(await c.req.json()); return parsed.success ? parsed.data : null; }
  catch (error: unknown) { if (error instanceof Error && error.name === "BodyLimitError") throw error; if (!(error instanceof SyntaxError)) console.warn("[slack] body parse failed", error instanceof Error ? error.name : "UnknownError"); return null; }
}
function repositoryFailure(c: Context, error: unknown) {
  if (error instanceof SlackRepositoryError) return fail(c, "Request unavailable", error.code === "forbidden" ? 403 : error.code === "capacity" ? 429 : 409);
  console.warn("[slack] database request failed", error instanceof Error ? error.name : "UnknownError"); return fail(c, "Slack unavailable", 503);
}
function fail(c: Context, error: string, status: 401 | 403 | 409 | 413 | 422 | 429 | 503) { c.header("Cache-Control", "no-store"); return c.json({ error }, status); }
