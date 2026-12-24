import {
  SlackWorkspaceChannelAccessRequestSchema,
  SlackWorkspaceEventSchema,
  SlackWorkspaceSourceRequestSchema,
  SlackWorkspaceSubscriptionRequestSchema,
  type SlackWorkspaceChannel,
  type SlackWorkspaceEvent,
  type SlackWorkspaceIdentity,
  type SlackWorkspaceSourceResponse,
  type SlackWorkspaceSubscriptionRequest,
} from "@matrix-os/contracts/slack-bridge";
import { createHash } from "node:crypto";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { z } from "zod/v4";
import { hasActiveSlackUserMention } from "./owner-mention.js";
import { SlackRepositoryError, type SlackRepository } from "./repository.js";
import type { SlackAppRouteOptions } from "./routes.js";
import { decryptSlackToken } from "./security.js";
import type { SlackInstallation, SlackRuntimeIdentity } from "./types.js";

const MAX_CHANNEL_PAGES = 5;
const unavailable = { available: false } as const;
type LinkedWorkspace = NonNullable<Awaited<ReturnType<SlackRepository["getLinkedOwnerWorkspace"]>>>;
type WorkspaceOptions = Pick<SlackAppRouteOptions,
  "api" | "authenticateRuntime" | "config" | "isCurrentMember" | "repository" | "dispatchWorkspace" | "workspaceRuntimeCurrent" | "now" | "sharedPreview">;

function sameWorkspace(before: LinkedWorkspace, after: LinkedWorkspace | null): boolean {
  return after !== null && before.installation.teamId === after.installation.teamId
    && before.installation.organizationId === after.installation.organizationId
    && before.installation.generation === after.installation.generation
    && before.linkCreatedAt === after.linkCreatedAt && before.slackUserId === after.slackUserId;
}

async function resolveChannelNames(options: Pick<SlackAppRouteOptions, "api" | "config">, workspace: LinkedWorkspace,
  names: readonly string[], signal: AbortSignal): Promise<SlackWorkspaceChannel[] | null> {
  const { listWorkspaceChannels, hasChannelMember, conversationInfo } = options.api;
  if (!listWorkspaceChannels || !hasChannelMember) return null;
  const { installation, slackUserId } = workspace;
  const token = decryptSlackToken(installation.encryptedBotToken, options.config.tokenEncryptionKey,
    installation.appId + ":" + installation.teamId);
  const namesByKey = names.map(name => name.toLowerCase());
  const requested = new Set(namesByKey);
  const matches = new Map<string, SlackWorkspaceChannel>();
  const seenCursors = new Set<string>();
  let cursor: string | undefined;
  for (let i = 0; i < MAX_CHANNEL_PAGES; i += 1) {
    signal.throwIfAborted();
    const page = await listWorkspaceChannels({ token, cursor, signal });
    for (const item of page.channels) {
      const key = item.name.toLowerCase();
      if (!requested.has(key)) continue;
      const previous = matches.get(key);
      if (previous && previous.id !== item.id) return null;
      matches.set(key, item);
    }
    cursor = page.nextCursor;
    if (!cursor) break;
    if (seenCursors.has(cursor)) return null;
    seenCursors.add(cursor);
  }
  if (cursor || matches.size !== names.length) return null;
  const selected = namesByKey.map(key => matches.get(key)!);
  if (new Set(selected.map(channel => channel.id)).size !== selected.length) return null;
  for (const channel of selected) {
    signal.throwIfAborted();
    const input = { token, channelId: channel.id, signal };
    const info = await conversationInfo(input);
    if (!info.canAccess || info.isExternalShared || info.workspaceChannel?.id !== channel.id
      || info.workspaceChannel.name !== channel.name || !await hasChannelMember({ ...input, userId: slackUserId })) return null;
  }
  return selected;
}

export function createSlackWorkspaceSource(options: WorkspaceOptions) {
  const routes = new Hono();
  async function currentWorkspace(ownerId: string, teamId?: string) {
    const read = () => options.repository.getLinkedOwnerWorkspace({ appId: options.config.appId, ownerId, teamId });
    const before = await read();
    // A previously linked employee can leave the approved preview roster independently of Matrix membership.
    const preview = options.sharedPreview;
    if (preview && (!before || before.installation.teamId !== preview.teamId
      || before.installation.organizationId !== preview.organizationId || !preview.slackUserIds.includes(before.slackUserId)
      || preview.actorIdBySlackUserId[before.slackUserId] !== ownerId)) return null;
    if (!before || !await options.isCurrentMember({ actorId: ownerId, organizationId: before.installation.organizationId })) {
      return null;
    }
    const after = await read();
    return sameWorkspace(before, after) ? after : null;
  }
  async function currentSource(source: SlackWorkspaceIdentity): Promise<LinkedWorkspace | null> {
    if (source.appId !== options.config.appId
      || (options.workspaceRuntimeCurrent && !await options.workspaceRuntimeCurrent(source))) return null;
    const current = await currentWorkspace(source.ownerId, source.teamId);
    return current && current.installation.organizationId === source.organizationId
      && current.installation.generation === source.installationGeneration
      && current.slackUserId === source.slackUserId && current.linkCreatedAt === source.linkCreatedAt ? current : null;
  }
  const sourceLimit = bodyLimit({
    maxSize: 8 * 1024, onError: c => c.json({ error: "Request too large" }, 413),
  });
  routes.post("/internal/slack/workspace-source", sourceLimit, async c => {
    c.header("Cache-Control", "no-store");
    const runtime = await options.authenticateRuntime?.(c);
    if (!runtime) return c.json({ error: "Unauthorized" }, 401);
    let input: unknown;
    try { input = await c.req.json(); }
    catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      return c.json({ error: "Invalid request" }, 400);
    }
    const request = SlackWorkspaceSourceRequestSchema.safeParse(input);
    if (!request.success) return c.json({ error: "Invalid request" }, 400);
    const { teamId, channelNames } = request.data;
    const workspace = await currentWorkspace(runtime.ownerId, teamId);
    if (!workspace) return c.json(unavailable);
    const signal = AbortSignal.any([c.req.raw.signal, AbortSignal.timeout(6_500)]);
    const channels = channelNames?.length ? await resolveChannelNames(options, workspace, channelNames, signal) : [];
    if (!channels) return c.json(unavailable);
    const currentRuntime = await options.authenticateRuntime?.(c);
    if (currentRuntime?.ownerId !== runtime.ownerId || currentRuntime.runtimeId !== runtime.runtimeId
      || !sameWorkspace(workspace, await currentWorkspace(runtime.ownerId, teamId))) return c.json(unavailable);
    signal.throwIfAborted();
    const { installation } = workspace;
    return c.json({
      available: true, source: {
        ownerId: runtime.ownerId, runtimeId: runtime.runtimeId,
        appId: installation.appId, teamId: installation.teamId, organizationId: installation.organizationId,
        installationGeneration: installation.generation, slackUserId: workspace.slackUserId, linkCreatedAt: workspace.linkCreatedAt,
        channels,
      },
    } satisfies SlackWorkspaceSourceResponse);
  });

  function withCurrentCaller<Request extends SlackWorkspaceSubscriptionRequest>(schema: z.ZodType<Request>,
    execute: (input: Request, workspace: LinkedWorkspace, current: () => Promise<boolean>, signal: AbortSignal) => Promise<Response>) {
    return async (c: Context) => {
      c.header("Cache-Control", "no-store");
      const runtime = await options.authenticateRuntime?.(c);
      if (!runtime) return c.json({ error: "Unauthorized" }, 401);
      if (!options.dispatchWorkspace) return c.json({ error: "Slack unavailable" }, 503);
      let raw: unknown;
      try { raw = await c.req.json(); }
      catch (error) {
        if (!(error instanceof SyntaxError)) throw error;
        return c.json({ error: "Invalid request" }, 400);
      }
      const request = schema.safeParse(raw);
      if (!request.success) return c.json({ error: "Invalid request" }, 400);
      const { source } = request.data;
      if (!matchesRuntime(runtime, source)) return c.json(unavailable);
      const workspace = await currentSource(source);
      if (!workspace) return c.json(unavailable);
      const signal = AbortSignal.any([c.req.raw.signal, AbortSignal.timeout(6_500)]);
      return execute(request.data, workspace, async () => {
        const currentRuntime = await options.authenticateRuntime?.(c);
        return !signal.aborted && matchesRuntime(currentRuntime, source) && Boolean(await currentSource(source)) && !signal.aborted;
      }, signal);
    };
  }
  routes.post("/internal/slack/workspace-subscription", sourceLimit,
    withCurrentCaller(SlackWorkspaceSubscriptionRequestSchema, async (input, _workspace, current, signal) => {
      if (!await current()) return Response.json(unavailable);
      try {
        const runtimeCurrent = options.workspaceRuntimeCurrent;
        const registered = await options.repository.registerWorkspaceSubscription(input, runtimeCurrent
          ? async runtimeId => !await runtimeCurrent({ ...input.source, runtimeId }) && await current() : undefined);
        return Response.json({ available: registered && !signal.aborted && await current() });
      } catch (error) {
        if (error instanceof SlackRepositoryError && error.code === "capacity") return Response.json(unavailable, { status: 429 });
        throw error;
      }
    }));
  routes.post("/internal/slack/workspace-channel-access", sourceLimit,
    withCurrentCaller(SlackWorkspaceChannelAccessRequestSchema, async (input, workspace, current, signal) => {
      if (!await options.repository.hasWorkspaceSubscription(input)) return Response.json(unavailable);
      const channel = await readChannel(workspace.installation, input.channelId, signal);
      if (!channel || !await linkedMember(channel.token, input.channelId, workspace.slackUserId, signal)) return Response.json(unavailable);
      return Response.json({ available: await current() && await options.repository.hasWorkspaceSubscription(input) && !signal.aborted });
    }));

  function matchesRuntime(runtime: SlackRuntimeIdentity | null | undefined, source: SlackWorkspaceIdentity) {
    return runtime?.ownerId === source.ownerId && runtime.runtimeId === source.runtimeId;
  }
  async function readChannel(installation: SlackInstallation, channelId: string, signal: AbortSignal) {
    signal.throwIfAborted();
    const token = decryptSlackToken(installation.encryptedBotToken, options.config.tokenEncryptionKey,
      installation.appId + ":" + installation.teamId);
    const info = await options.api.conversationInfo({ token, channelId, signal });
    return info.canAccess && !info.isExternalShared && info.workspaceChannel?.id === channelId ? { token } : null;
  }
  async function linkedMember(token: string, channelId: string, userId: string, signal: AbortSignal) {
    signal.throwIfAborted();
    return await options.api.hasChannelMember?.({ token, channelId, userId, signal }) === true;
  }

  return { routes, async receive(input: Pick<SlackWorkspaceEvent, "eventId" | "channelId" | "ts" | "threadTs" | "text" | "userId" | "botId"> & {
    blocks?: unknown; userAuthored: boolean;
  },
    installed: SlackInstallation, body: string, signal: AbortSignal): Promise<200 | 409 | 503> {
    const dispatch = options.dispatchWorkspace;
    if (!dispatch) return 200;
    const subscribers = await options.repository.listWorkspaceSubscriptions(installed);
    if (!subscribers.length) return 200;
    const key = { appId: installed.appId, teamId: installed.teamId, eventId: "workspace:" + input.eventId };
    const claim = await options.repository.claimEvent(key, createHash("sha256").update(body).digest("hex"));
    if (claim.outcome === "conflict") return 409;
    if (claim.outcome === "busy") return 503;
    if (claim.outcome === "completed") return 200;
    try {
      const checks = await Promise.allSettled(subscribers.map(async subscription =>
        await currentSource(subscription.source) ? subscription : null));
      const candidates = checks.flatMap(check => check.status === "fulfilled" && check.value ? [check.value] : []);
      const channel = candidates.length ? await readChannel(installed, input.channelId, signal) : null;
      if (channel) {
        const attempts = await Promise.allSettled(candidates.map(async subscription => {
          const { source, sourceId } = subscription;
          if (!await linkedMember(channel.token, input.channelId, source.slackUserId, signal)
            || !await currentSource(source) || !await options.repository.hasWorkspaceSubscription(subscription)) return;
          signal.throwIfAborted();
          const { blocks, userAuthored, ...message } = input;
          const workspaceOwnerMention = Boolean(userAuthored && input.userId !== source.slackUserId
            && hasActiveSlackUserMention({ text: input.text, ...(Object.hasOwn(input, "blocks") ? { blocks } : {}) }, source.slackUserId));
          const event = SlackWorkspaceEventSchema.safeParse({
            ...message, ownerId: source.ownerId, runtimeId: source.runtimeId, appId: source.appId,
            teamId: source.teamId, installationGeneration: source.installationGeneration, sourceId, workspace: source, workspaceOwnerMention,
            workspaceCheckedAt: (options.now?.() ?? new Date()).toISOString(),
          });
          if (event.success) await dispatch(event.data, signal);
        }));
        if (attempts.some(result => result.status === "rejected")) throw new Error("Slack workspace delivery unavailable");
      }
      if (checks.some(check => check.status === "rejected")) throw new Error("Slack workspace authority unavailable");
      signal.throwIfAborted();
      await options.repository.settleEvent(key, claim.leaseToken, true);
      return 200;
    } catch (error) {
      console.warn("[slack] workspace delivery unavailable", error instanceof Error ? error.name : "UnknownError");
      await options.repository.settleEvent(key, claim.leaseToken, false);
      return 503;
    }
  } };
}
