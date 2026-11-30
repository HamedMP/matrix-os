import type { BotStateTransactions } from "../bots/events.js";
import type { BotIntegrationClient } from "../bots/integration-client.js";
import { isGithubDeveloperReviewConnection } from "../bots/resource-grant-scope.js";
import type { BotGitHubReviewRepository } from "../bots/resource-grant-candidates.js";
import type { RoutedSlackDependencies } from "../slack/agent-route-jobs.js";
import { attestsSlackAgentRoute, createSlackAgentRouteResolver, type PilotReviewAccess, type SlackAgentRouteSnapshot } from "../slack/agent-routes.js";
import { parsePilotSlackReviewRequest } from "../slack/review-patch.js";
import type { SlackPilotReviewRules } from "../slack/pilot-review-rules.js";
import type { SlackThreadContextAccessResponse } from "@matrix-os/contracts/slack-bridge";
import { createSlackOwnerClient } from "./slack-owner-client.js";
import type { SlackBotPlatform } from "./slack-platform.js";

export function createSlackAgentRouteLane(options: {
  platform?: SlackBotPlatform | null;
  ownerId?: string | null;
  computerId?: string | null;
  github?: Pick<BotIntegrationClient, "call" | "inventory">;
  repository?: BotGitHubReviewRepository;
  transact: BotStateTransactions;
  isActiveManagedAgent(ownerId: string, agentId: string): Promise<boolean>;
  listChannels?: ReturnType<typeof createSlackOwnerClient>["listAgentRouteChannels"];
  pilotReviewRules?: Pick<SlackPilotReviewRules, "resolve" | "current">;
  readPilotReviewAccess?(access: PilotReviewAccess, signal: AbortSignal): Promise<SlackThreadContextAccessResponse>;
}) {
  const { platform, ownerId, transact, isActiveManagedAgent } = options;
  const target = platform?.devTarget;
  if (!platform || !target?.agentRoutes || !ownerId || platform.runtimeSlot !== "dev" || target.ownerId !== ownerId
    || target.machineId !== platform.machineId || target.handle !== platform.handle || options.computerId !== target.handle) return;
  const listChannels = options.listChannels ?? createSlackOwnerClient(platform).listAgentRouteChannels;
  const resolver = createSlackAgentRouteResolver({ ownerId, runtimeId: platform.machineId, transact, isActiveManagedAgent });
  const github = options.repository ? options.github : undefined;
  const readPilotAccess = options.readPilotReviewAccess ?? (options.pilotReviewRules ? createSlackOwnerClient(platform).readThreadContextAccess : undefined);
  function repositoryAllowed(route: SlackAgentRouteSnapshot) {
    return route.kind === "summary" || Boolean(github && route.github && options.repository
      && isGithubDeveloperReviewConnection(route.github.connectionId)
      && route.github.repositoryId === options.repository.repositoryId && route.github.fullName === options.repository.fullName);
  }
  const worker: RoutedSlackDependencies = {
    github,
    async resolve(event, tx) {
      const route = await resolver.resolve(event, tx);
      return route && repositoryAllowed(route) ? route : null;
    },
    async resolvePilotReview(envelope, tx) {
      const { source, event } = envelope;
      if (!options.pilotReviewRules || !github || !source || !options.repository || envelope.ownerId !== ownerId
        || envelope.runtimeId !== target.machineId || envelope.botId !== target.botId || envelope.chatId !== target.chatId
        || event.appId !== target.appId || event.teamId !== target.teamId || event.channelId !== target.channelId
        || !parsePilotSlackReviewRequest(event.text, options.repository.fullName)) return null;
      const rule = await options.pilotReviewRules.resolve(envelope, tx);
      if (!rule) return null;
      const route: SlackAgentRouteSnapshot = {
        ownerId, runtimeId: target.machineId, appId: target.appId, teamId: target.teamId, channelId: target.channelId,
        sourceId: envelope.grantId, senderId: event.userId, agentId: rule.agentId, chatId: rule.chatId,
        routeId: rule.routeId, revision: rule.revision, kind: "review", github: rule.github,
        pilotReview: { rule, access: { ownerId, botId: target.botId, chatId: target.chatId, runtimeId: target.machineId, grantId: envelope.grantId,
          source: { ...source, eventId: event.eventId, threadTs: event.threadTs, ts: event.ts, userId: event.userId } } },
      };
      return repositoryAllowed(route) ? route : null;
    },
    async current(route, tx) {
      if (!repositoryAllowed(route)) return false;
      return route.pilotReview ? Boolean(await options.pilotReviewRules?.current(route.pilotReview.rule, tx)) : resolver.current(route, tx);
    },
    async verifySource(route, signal) {
      if (!repositoryAllowed(route)) return false;
      if (route.pilotReview) {
        const { access } = route.pilotReview;
        if (!readPilotAccess || route.ownerId !== ownerId || route.runtimeId !== target.machineId || route.appId !== target.appId
          || route.teamId !== target.teamId || route.channelId !== target.channelId || access.ownerId !== ownerId
          || access.runtimeId !== target.machineId || access.chatId !== target.chatId || access.botId !== target.botId) return false;
        const result = await readPilotAccess(access, signal);
        return result.allowed && result.channel?.id === target.channelId && result.channel.name === "tech";
      }
      return attestsSlackAgentRoute(route, await listChannels(signal, route.channelId));
    },
  };
  return { listChannels, worker };
}
