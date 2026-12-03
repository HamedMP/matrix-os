import { serve } from "@hono/node-server";
import { createGuardianApp } from "./app.js";
import { GuardianConfigError, loadGuardianConfig } from "./config.js";
import { createGuardianDb } from "./db.js";
import { runGuardianMigrations } from "./migrations.js";

// Composes the central Guardian: config, its own store, migrations, then HTTP.
// Later tasks register loops through `timers` so shutdown clears them.

const SHUTDOWN_TIMEOUT_MS = 10_000;

async function main(): Promise<void> {
  const config = loadGuardianConfig(process.env);
  const db = createGuardianDb(config.databaseUrl);
  await runGuardianMigrations(db);
  const timers = new Set<NodeJS.Timeout>();
  const server = serve({ fetch: createGuardianApp().fetch, port: config.port });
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
    for (const timer of timers) clearInterval(timer);
    timers.clear();
    // Past the drain window, drop open connections; the pool is destroyed on every path.
    const force = setTimeout(() => {
      console.error("[guardian] http drain timed out, closing connections");
      if ("closeAllConnections" in server) server.closeAllConnections();
      void destroyDb().then(() => process.exit(1));
    }, SHUTDOWN_TIMEOUT_MS);
    force.unref();
    server.close(closeError => {
      clearTimeout(force);
      if (closeError) console.error("[guardian] http close failed:", closeError.message);
      void destroyDb().then(ok => process.exit(closeError || !ok ? 1 : 0));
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
