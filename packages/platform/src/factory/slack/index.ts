/**
 * `registerPlatformFactorySlack(deps)` (spec 2730 plan "Interfaces between builders").
 *
 * The integrator mounts, in this order:
 *   app.route("/", factorySlack.ingress);   // before the company Slack routes
 *   app.route("/", slackRoutes);
 *   app.route("/", factorySlack.routes);
 * or uses `withFactorySlackIngress(slackRoutes, factorySlack)` to get one Hono
 * with the ingress already in front. `close()` drains in-flight forwards and
 * stops the intent cleanup; it never closes the shared database.
 */
import { Hono } from "hono";
import type { Kysely } from "kysely";
import { bootstrapFactorySlackDatabase, type FactorySlackDatabase } from "./database.js";
import { createFactorySlackIngress } from "./ingress.js";
import { FactorySlackRepository } from "./repository.js";
import { createFactorySlackRoutes } from "./routes.js";
import type { PlatformFactorySlackDeps } from "./types.js";

export type { FactorySlackEventPayload, PlatformFactorySlackDeps } from "./types.js";
export { FactorySlackRepository } from "./repository.js";
export { bootstrapFactorySlackDatabase, type FactorySlackDatabase } from "./database.js";

export interface PlatformFactorySlack {
  /** `POST /webhooks/slack/events` front: factory channels handled here, everything else passed on. */
  ingress: Hono;
  /** Factory channel binding, publish and react routes. */
  routes: Hono;
  repository: FactorySlackRepository;
  close(): Promise<void>;
}

const CLEANUP_INTERVAL_MS = 60 * 60 * 1000;

export async function registerPlatformFactorySlack(deps: PlatformFactorySlackDeps & {
  db: Kysely<FactorySlackDatabase>;
  startCleanup?: boolean;
}): Promise<PlatformFactorySlack> {
  await bootstrapFactorySlackDatabase(deps.db);
  const log = deps.log ?? ((message: string) => console.warn(`[factory-slack] ${message}`));
  const repository = new FactorySlackRepository(deps.db, deps.now ? { now: deps.now } : {});
  const ingress = createFactorySlackIngress({ ...deps, repository });
  const routes = createFactorySlackRoutes({ ...deps, repository });
  let sweeping: Promise<unknown> | undefined;
  const cleanup = () => {
    if (sweeping) return;
    sweeping = repository.cleanup()
      .catch((error: unknown) => log(`intent cleanup failed: ${error instanceof Error ? error.name : "UnknownError"}`))
      .finally(() => { sweeping = undefined; });
  };
  const timer = deps.startCleanup === false ? undefined : setInterval(cleanup, CLEANUP_INTERVAL_MS);
  timer?.unref();
  return {
    ingress: ingress.routes, routes, repository,
    async close() {
      if (timer) clearInterval(timer);
      await ingress.close();
      await sweeping;
    },
  };
}

/** One Hono: factory ingress first, then today's Slack routes, then the factory routes. */
export function withFactorySlackIngress(slackRoutes: Hono, factorySlack: Pick<PlatformFactorySlack, "ingress" | "routes">): Hono {
  const app = new Hono();
  app.route("/", factorySlack.ingress);
  app.route("/", slackRoutes);
  app.route("/", factorySlack.routes);
  return app;
}
