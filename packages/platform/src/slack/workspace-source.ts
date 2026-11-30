import {
  SlackWorkspaceSourceRequestSchema,
  type SlackWorkspaceChannel,
  type SlackWorkspaceSourceResponse,
} from "@matrix-os/contracts/slack-bridge";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { SlackRepository } from "./repository.js";
import type { SlackAppRouteOptions } from "./routes.js";
import { decryptSlackToken } from "./security.js";

const MAX_CHANNEL_PAGES = 5;
const unavailable = { available: false } as const;
type LinkedWorkspace = NonNullable<Awaited<ReturnType<SlackRepository["getLinkedOwnerWorkspace"]>>>;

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

export function createSlackWorkspaceSourceRoutes(options: Pick<SlackAppRouteOptions,
  "api" | "authenticateRuntime" | "config" | "isCurrentMember" | "repository">) {
  const routes = new Hono();
  async function currentWorkspace(ownerId: string, teamId?: string) {
    const read = () => options.repository.getLinkedOwnerWorkspace({ appId: options.config.appId, ownerId, teamId });
    const before = await read();
    if (!before || !await options.isCurrentMember({ actorId: ownerId, organizationId: before.installation.organizationId })) {
      return null;
    }
    const after = await read();
    return sameWorkspace(before, after) ? after : null;
  }
  routes.post("/internal/slack/workspace-source", bodyLimit({
    maxSize: 8 * 1024, onError: c => c.json({ error: "Request too large" }, 413),
  }), async c => {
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
  return routes;
}
