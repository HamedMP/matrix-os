import { isPrivatePreviewHandle } from "@matrix-os/contracts";
import type { SlackAgentChannel } from "@matrix-os/contracts/slack-bridge";
import { z } from "zod/v4";
import { BotIntegrationError, type BotIntegrationClient, type BotIntegrationConnection } from "./integration-client.js";
import { GithubReviewRepositorySchema, type BotResourceGrantCandidate, type BotResourceGrantProviders } from "./resource-grant-scope.js";

const REPOSITORY_PAGE_SIZE = 30;
// Leave time for the binding and grant reads inside the shell's 10-second request budget.
const DISCOVERY_TIMEOUT_MS = 7_500;
const ReadableRepositorySchema = z.object({
  id: z.number().int().positive(),
  full_name: GithubReviewRepositorySchema.shape.fullName,
  permissions: z.object({ pull: z.literal(true) }),
  private: z.unknown().optional(),
});
const RepositoryPageSchema = z.array(z.unknown()).max(REPOSITORY_PAGE_SIZE);
const PrivatePreviewReviewProfile = z.strictObject({
  ownerId: z.string().regex(/^user_[A-Za-z0-9_-]{1,123}$/),
  machineId: z.uuid(),
  handle: z.string().refine(isPrivatePreviewHandle),
  repository: GithubReviewRepositorySchema,
});

export type BotGitHubReviewRepository = z.infer<typeof GithubReviewRepositorySchema>;
type GitHubReviewClient = Pick<BotIntegrationClient, "inventory" | "call">;
type GitHubReviewAccess = { client?: GitHubReviewClient; githubReview?: BotGitHubReviewRepository; privateGitHubReview?: boolean };

export function readBotResourceGitHubReviewConfig(env: NodeJS.ProcessEnv): BotGitHubReviewRepository | undefined {
  if (env.MATRIX_RUNTIME_SLOT !== "dev") return undefined;
  const parsed = GithubReviewRepositorySchema.safeParse({
    repositoryId: env.MATRIX_AGENT_GITHUB_REVIEW_REPOSITORY_ID,
    fullName: env.MATRIX_AGENT_GITHUB_REVIEW_REPOSITORY_FULL_NAME,
  });
  return parsed.success ? parsed.data : undefined;
}

export function resolveBotResourceGitHubReviewAccess(options: {
  env: NodeJS.ProcessEnv;
  identity: {
    ownerId?: string | null;
    computerId?: string | null;
    runtime?: { handle: string; runtimeSlot: string; machineId: string };
  };
  legacyClient?: GitHubReviewClient;
  createPreviewClient(input: { ownerId: string; repository: BotGitHubReviewRepository }): GitHubReviewClient;
}): GitHubReviewAccess {
  const { ownerId, computerId, runtime } = options.identity;
  if (!isPrivatePreviewHandle(computerId ?? "") && !isPrivatePreviewHandle(runtime?.handle ?? "")) {
    return { client: options.legacyClient, githubReview: readBotResourceGitHubReviewConfig(options.env) };
  }
  // A Private Preview can use only its own native connection and pinned repository.
  const raw = options.env.MATRIX_AGENT_GITHUB_REVIEW_PRIVATE_PREVIEW;
  if (!raw || raw.length > 1024 || !runtime || runtime.handle !== computerId
    || runtime.runtimeSlot !== runtime.handle || runtime.runtimeSlot !== options.env.MATRIX_RUNTIME_SLOT) return {};
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch (error: unknown) {
    if (error instanceof SyntaxError) return {};
    throw error;
  }
  const parsed = PrivatePreviewReviewProfile.safeParse(value);
  if (!parsed.success || parsed.data.ownerId !== ownerId || parsed.data.handle !== runtime.handle
    || parsed.data.machineId !== runtime.machineId) return {};
  const repository = parsed.data.repository;
  return { client: options.createPreviewClient({ ownerId, repository }), githubReview: repository, privateGitHubReview: true };
}

async function verifyGitHubReviewRepository(
  client: Pick<BotIntegrationClient, "call">,
  ownerId: string,
  connection: Pick<BotIntegrationConnection, "connectionId" | "label">,
  repository: BotGitHubReviewRepository,
  privateOnly: boolean,
  signal?: AbortSignal,
): Promise<boolean> {
  const result = await client.call(ownerId, {
    service: "github", action: "list_repos", read: true,
    connectionId: connection.connectionId, label: connection.label,
    params: { page: 1, per_page: REPOSITORY_PAGE_SIZE },
  }, signal);
  const page = RepositoryPageSchema.safeParse(result.data);
  return page.success && page.data.some((row) => {
    const parsed = ReadableRepositorySchema.safeParse(row);
    return parsed.success && (!privateOnly || parsed.data.private === true) && String(parsed.data.id) === repository.repositoryId
      && parsed.data.full_name === repository.fullName;
  });
}

export function routeCandidates(channels: readonly SlackAgentChannel[]): BotResourceGrantCandidate[] {
  return channels.flatMap(({ name, teamId, channelId, ...source }) =>
    (source.channelSummary ? ["summary"] as const : ["summary", "review"] as const).map(kind => ({
      connectionId: source.appId + "." + teamId,
      label: "#" + name + (kind === "summary" ? " · Summarize new messages" : " · Review pull requests"),
      scope: { kind: "slack_channel", teamId, channelId, route: { ...source, kind } },
    })));
}

/** The old Slack callback is independently bound to its original Bot and Chat. */
export function createBotResourceCandidates(options: {
  readPilotChannel?: BotResourceGrantProviders["readPilotChannel"];
  slackRouteChannels?: (signal: AbortSignal) => Promise<readonly SlackAgentChannel[]>;
  runtimeOwnerId?: string | null;
} & GitHubReviewAccess): BotResourceGrantProviders {
  return {
    readPilotChannel: options.readPilotChannel,
    async list({ ownerId }, signal) {
      const { client, githubReview, runtimeOwnerId, privateGitHubReview = false } = options;
      if (ownerId !== runtimeOwnerId) return [];
      const boundedSignal = AbortSignal.any([AbortSignal.timeout(DISCOVERY_TIMEOUT_MS), ...(signal ? [signal] : [])]);
      const slack = routeCandidates(await options.slackRouteChannels?.(boundedSignal) ?? []);
      if (!client || !githubReview) return slack;
      try {
        const connections = (await client.inventory(ownerId, boundedSignal)).filter(({ service }) => service === "github");
        if (connections.length !== 1) return slack;
        const [connection] = connections;
        if (!connection || !await verifyGitHubReviewRepository(client, ownerId, connection, githubReview, privateGitHubReview, boundedSignal)) return slack;
        return [...slack, {
          connectionId: connection.connectionId,
          label: githubReview.fullName,
          scope: { kind: "github_repository" as const, ...githubReview },
        }];
      } catch (error: unknown) {
        if (!(error instanceof BotIntegrationError)) throw error;
        console.warn("[bots] Resource candidate verification unavailable:", error.code);
        return slack;
      }
    },
  };
}
