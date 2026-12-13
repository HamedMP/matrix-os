import type { Kysely } from "kysely";
import { z } from "zod/v4";
import { createSlackApi } from "./api.js";
import { bootstrapSlackDatabase, type SlackDatabase } from "./database.js";
import { SlackRepository, type SlackLinkTransaction } from "./repository.js";
import { createSlackAppRoutes, type SlackAppRouteOptions } from "./routes.js";
import type { SlackThreadContextOptions } from "./thread-context.js";
import { encryptSlackToken } from "./security.js";
import { SlackRouteSettingsRepository, type SlackMessagingV2Database } from "./route-settings.js";
import { loadMessagingPayloadKeys, SlackReplayStore } from "./replay.js";
import { createMessagingFeatureGate } from "../messaging-rabbit/feature-gate.js";
import type { ServerFeatureFlags } from "../feature-flags/server-flags.js";
import type { SlackProgressDatabase } from "./progress-routes.js";
import { createMessagingAnalytics } from "../messaging-rabbit/analytics.js";
import { SlackSpendRepository, type SlackSpendDatabase } from "./spend.js";
import type { SlackDecisionRelay } from "./interaction-routes.js";
import { SlackAppIdSchema, type SlackApi, type SlackAppConfig, type SlackAuthorityDependencies } from "./types.js";

const CLEANUP_INTERVAL_MS = 60_000;

export function loadSlackAppConfig(env: Record<string, string | undefined>): SlackAppConfig | null {
  const names = ["SLACK_APP_ID", "SLACK_CLIENT_ID", "SLACK_CLIENT_SECRET", "SLACK_SIGNING_SECRET", "SLACK_TOKEN_ENCRYPTION_KEY", "SLACK_PUBLIC_BASE_URL"] as const;
  if (names.every((name) => !env[name])) return null;
  const config = { appId: SlackAppIdSchema.parse(env.SLACK_APP_ID), clientId: z.string().regex(/^\d+\.\d+$/).parse(env.SLACK_CLIENT_ID),
    clientSecret: z.string().min(16).max(256).parse(env.SLACK_CLIENT_SECRET), signingSecret: z.string().min(16).max(256).parse(env.SLACK_SIGNING_SECRET),
    tokenEncryptionKey: z.string().min(1).parse(env.SLACK_TOKEN_ENCRYPTION_KEY), publicBaseUrl: z.url().parse(env.SLACK_PUBLIC_BASE_URL) };
  const origin = new URL(config.publicBaseUrl);
  if (origin.protocol !== "https:" || origin.pathname !== "/" || origin.username || origin.password || origin.search || origin.hash) throw new Error("Slack public origin unavailable");
  encryptSlackToken("configuration-probe", config.tokenEncryptionKey, "configuration-probe");
  return config;
}

/** The caller owns the shared database. close() drains this component only, never destroys the pool. */
export async function createSlackApp(options: SlackAuthorityDependencies & SlackThreadContextOptions & Pick<SlackAppRouteOptions,
  "readOnlyDev" | "devBrowserOAuth" | "agentChannels" | "dispatchRouted" | "dispatchWorkspace" | "workspaceRuntimeCurrent" | "privatePreview"> & {
  db: Kysely<SlackDatabase>; config: SlackAppConfig; api?: SlackApi; fetchImpl?: typeof fetch; now?: () => Date; startCleanup?: boolean; linkTransaction?: SlackLinkTransaction;
  /** Spec 2795: env (MATRIX_FLAGS, MESSAGING_PAYLOAD_KEY) and PostHog flags for messaging v2. */
  env?: Readonly<Record<string, string | undefined>>; featureFlags?: ServerFeatureFlags;
  relayDecision?: SlackDecisionRelay;
}) {
  await bootstrapSlackDatabase(options.db);
  const repository = new SlackRepository(options.db, { now: options.now, linkTransaction: options.linkTransaction });
  const api = options.api ?? createSlackApi({ clientId: options.config.clientId, clientSecret: options.config.clientSecret,
    fetchImpl: options.fetchImpl, readOnlyPrivateChannel: options.privatePreview?.channelId, readOnlyDev: options.readOnlyDev,
    metadataChannels: options.agentChannels?.channels.map(c => c.channelId) });
  const v2db = options.db as unknown as Kysely<SlackMessagingV2Database>;
  const routeSettings = new SlackRouteSettingsRepository(v2db, { now: options.now });
  const replay = new SlackReplayStore(v2db, loadMessagingPayloadKeys(options.env ?? {}, options.config.tokenEncryptionKey), { now: options.now });
  const gate = createMessagingFeatureGate({ env: options.env ?? {}, flags: options.featureFlags });
  const spend = new SlackSpendRepository(options.db as unknown as Kysely<SlackSpendDatabase>, { now: options.now });
  const analytics = createMessagingAnalytics(options.env ?? {});
  const routes = createSlackAppRoutes({ ...options, repository, api, messaging: { gate, routeSettings, replay, spend, analytics,
    db: options.db as unknown as Kysely<SlackProgressDatabase>, ...(options.relayDecision ? { relayDecision: options.relayDecision } : {}) } });
  const now = options.now ?? (() => new Date());
  let closed = false;
  let nextSweepAt = 0;
  let sweeping: Promise<void> | undefined;
  const cleanup = () => {
    if (closed || sweeping) return;
    nextSweepAt = now().getTime() + CLEANUP_INTERVAL_MS;
    sweeping = Promise.all([repository.cleanup(options.readOnlyDev || options.privatePreview ? options.config.appId : undefined), replay.sweep(), routeSettings.sweepNotices(), spend.sweep(), routes.replayPending(), routes.recoverInteractions()]).then(() => undefined).catch((error: unknown) => console.warn("[slack] cleanup failed", error instanceof Error ? error.name : "UnknownError"))
      .finally(() => { sweeping = undefined; });
    return sweeping;
  };
  cleanup();
  const timer = options.startCleanup === false ? undefined : setInterval(cleanup, CLEANUP_INTERVAL_MS);
  timer?.unref();
  return { routes, repository, api, cleanupIfDue: () => now().getTime() >= nextSweepAt ? cleanup() : undefined,
    async close() { closed = true; if (timer) clearInterval(timer); await routes.shutdownSlack(); await sweeping; await analytics.shutdown(); } };
}
