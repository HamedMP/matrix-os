import { Hono } from "hono";
import { createPosthogRoutes, type PosthogRouteOptions } from "./ingest/posthog-route.js";
import { createPubsubRoutes, type PubsubRouteOptions } from "./ingest/pubsub-route.js";

export interface GuardianAppOptions {
  ingest?: { pubsub: PubsubRouteOptions; posthog: PosthogRouteOptions };
}

// HTTP surface of the central Guardian: health plus the signed ingestion webhooks.
export function createGuardianApp(options: GuardianAppOptions = {}): Hono {
  const app = new Hono();
  app.get("/healthz", c => c.json({ ok: true }));
  if (options.ingest) {
    app.route("/", createPubsubRoutes(options.ingest.pubsub));
    app.route("/", createPosthogRoutes(options.ingest.posthog));
  }
  return app;
}
