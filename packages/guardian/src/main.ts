import { serve } from "@hono/node-server";
import { diagnose } from "./agent/diagnose.js";
import { toolSourcesFromConfig } from "./agent/sources.js";
import { createGuardianToolHandlers } from "./agent/tools.js";
import { createGuardianApp } from "./app.js";
import { createCaseStore } from "./case-store.js";
import { handleTriage, retryFleetAlerts, retrySlackCases, retryUndeliveredMessages, type CaseDeps } from "./cases.js";
import { GuardianConfigError, loadGuardianConfig } from "./config.js";
import { createGuardianDb, createGuardianStore } from "./db.js";
import { runDetectorLoop } from "./detector.js";
import { createFleetTracker } from "./fleet.js";
import { startIncidentPoller } from "./ingest/incident-poller.js";
import { createGoogleOidcVerifier } from "./ingest/pubsub-route.js";
import { runGuardianMigrations } from "./migrations.js";
import { createPlatformClient } from "./platform-client.js";
import { createTriageQueue } from "./queue.js";
import { runShutdown } from "./shutdown.js";
import { createSignalBuffer, type GuardianSignal } from "./signals.js";
import { createSlackClient } from "./slack.js";

const RETRY_SWEEP_MS = 60_000;

// Composes the central Guardian: config, its own store, migrations, then HTTP.
// Loops register through `timers` so shutdown clears them.

async function main(): Promise<void> {
  const config = loadGuardianConfig(process.env);
  const db = createGuardianDb(config.databaseUrl);
  await runGuardianMigrations(db);
  const timers = new Set<NodeJS.Timeout>();
  const platform = createPlatformClient({ url: config.platformInternalUrl, token: config.serviceToken });
  const signals = createSignalBuffer();
  const fleet = createFleetTracker(db);
  const toolSources = toolSourcesFromConfig(config);
  let detector: ReturnType<typeof runDetectorLoop> | undefined;
  let incidentPoller: ReturnType<typeof startIncidentPoller> | undefined;
  const caseDeps: CaseDeps = {
    store: createGuardianStore(db),
    cases: createCaseStore(db),
    fleet,
    diagnose: (input, options) => diagnose(input, {
      tools: createGuardianToolHandlers(input.user, toolSources),
      apiKey: config.anthropicApiKey,
      maxRunUsd: options.maxRunUsd,
    }),
    platform,
    slack: createSlackClient({ token: config.slackBotToken, channelId: config.slackChannelId }),
    lookupUser: id => detector?.user(id),
    recentSignals: id => signals.getRecentSignals(id),
    config,
  };
  const triage = createTriageQueue({
    recentSignals: id => signals.getRecentSignals(id),
    handler: item => handleTriage(item, caseDeps),
    // Dropped or unsaved items come back: stalls via a later scan, incidents via the poller.
    onDrop: signal => {
      detector?.forget(signal);
      incidentPoller?.redeliver(signal);
    },
  });
  // Shutdown aborts the sweep and awaits it, so claimed retries are handed back before the pool closes.
  const sweepStop = new AbortController();
  let sweep: Promise<void> | null = null;
  const retryTimer = setInterval(() => {
    if (sweep) return;
    sweep = retryFleetAlerts(caseDeps)
      .then(() => retrySlackCases(caseDeps, sweepStop.signal))
      .then(() => retryUndeliveredMessages(caseDeps, sweepStop.signal))
      .finally(() => { sweep = null; });
  }, RETRY_SWEEP_MS);
  retryTimer.unref();
  timers.add(retryTimer);
  const onSignal = (signal: GuardianSignal) => {
    signals.add(signal);
    triage.enqueue(signal);
    detector?.onSignal(signal);
  };
  detector = runDetectorLoop({ platform, sink: onSignal });
  const app = createGuardianApp({
    ingest: {
      pubsub: {
        audience: config.pubsubAudience,
        serviceAccountEmail: config.pubsubServiceAccountEmail,
        verifyIdToken: createGoogleOidcVerifier(),
        onSignal,
      },
      posthog: { secret: config.posthogWebhookSecret, appHost: config.posthogAppHost, onSignal },
    },
    fleet: { serviceToken: config.serviceToken, fleet },
  });
  const server = serve({ fetch: app.fetch, port: config.port });
  incidentPoller = startIncidentPoller(platform, onSignal);
  console.log(`[guardian] listening on :${config.port}`);

  let stopping = false;
  const destroyDb = () => db.destroy().then(
    () => true,
    (error: unknown) => {
      console.error("[guardian] database close failed:", error instanceof Error ? error.message : "unknown");
      return false;
    },
  );
  const shutdown = (signal: string) => {
    if (stopping) return;
    stopping = true;
    console.log(`[guardian] ${signal} received, shutting down`);
    runShutdown({
      stopLoops: () => {
        incidentPoller?.stop();
        detector?.stop();
        for (const timer of timers) clearInterval(timer);
        timers.clear();
      },
      drainTriage: async (timeoutMs) => {
        sweepStop.abort();
        const budget = AbortSignal.timeout(timeoutMs);
        await Promise.all([triage.stop(timeoutMs), Promise.race([sweep, new Promise(resolve => budget.addEventListener("abort", resolve))])]);
      },
      closeServer: callback => server.close(callback),
      closeAllConnections: () => {
        if ("closeAllConnections" in server) server.closeAllConnections();
      },
      destroyDb,
      exit: code => process.exit(code),
    });
  };
  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));
}

main().catch((error: unknown) => {
  if (error instanceof GuardianConfigError) console.error(`[guardian] ${error.message}`);
  else console.error("[guardian] startup failed:", error instanceof Error ? error.message : "unknown");
  process.exit(1);
});
