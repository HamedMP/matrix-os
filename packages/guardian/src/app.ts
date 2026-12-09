import { Hono } from "hono";
import { createFleetRoutes, type FleetRouteOptions } from "./fleet.js";
import { createPosthogRoutes, type PosthogRouteOptions } from "./ingest/posthog-route.js";
import { createPubsubRoutes, type PubsubRouteOptions } from "./ingest/pubsub-route.js";

export interface GuardianAppOptions {
  ingest?: { pubsub: PubsubRouteOptions; posthog: PosthogRouteOptions };
  fleet?: FleetRouteOptions;
}

// HTTP surface of the central Guardian: health, the signed ingestion webhooks
// and the service-token fleet alert acknowledgement.
export function createGuardianApp(options: GuardianAppOptions = {}): Hono {
  const app = new Hono();
  app.get("/healthz", c => c.json({ ok: true }));
  if (options.ingest) {
    app.route("/", createPubsubRoutes(options.ingest.pubsub));
    app.route("/", createPosthogRoutes(options.ingest.posthog));
  }
  if (options.fleet) app.route("/", createFleetRoutes(options.fleet));
  return app;
}
