import { serve } from "@hono/node-server";
import { createGuardianApp } from "./app.js";
import { GuardianConfigError, loadGuardianConfig } from "./config.js";
import { createGuardianDb } from "./db.js";
import { runDetectorLoop } from "./detector.js";
import { startIncidentPoller } from "./ingest/incident-poller.js";
import { createGoogleOidcVerifier } from "./ingest/pubsub-route.js";
import { runGuardianMigrations } from "./migrations.js";
import { createPlatformClient } from "./platform-client.js";
import { createTriageQueue } from "./queue.js";
import { runShutdown } from "./shutdown.js";
import { createSignalBuffer, type GuardianSignal } from "./signals.js";

// Composes the central Guardian: config, its own store, migrations, then HTTP.
// Later tasks register loops through `timers` so shutdown clears them.

async function main(): Promise<void> {
  const config = loadGuardianConfig(process.env);
  const db = createGuardianDb(config.databaseUrl);
  await runGuardianMigrations(db);
  const timers = new Set<NodeJS.Timeout>();
  const platform = createPlatformClient({ url: config.platformInternalUrl, token: config.serviceToken });
  const signals = createSignalBuffer();
  let detector: ReturnType<typeof runDetectorLoop> | undefined;
  let incidentPoller: ReturnType<typeof startIncidentPoller> | undefined;
  // Diagnosis and case handling (Tasks 2.4/2.5) replace this handler.
  const triage = createTriageQueue({
    recentSignals: id => signals.getRecentSignals(id),
    // Dropped or unsaved items come back: stalls via a later scan, incidents via the poller.
    onDrop: signal => {
      detector?.forget(signal);
      incidentPoller?.redeliver(signal);
    },
    handler: async item => {
      console.log(`[guardian] triage item ready: ${item.signal.errorClass}`);
    },
  });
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
      drainTriage: timeoutMs => triage.stop(timeoutMs),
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
