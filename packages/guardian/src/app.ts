import { Hono } from "hono";

// HTTP surface of the central Guardian. Ingestion routes arrive in later tasks.
export function createGuardianApp(): Hono {
  const app = new Hono();
  app.get("/healthz", c => c.json({ ok: true }));
  return app;
}
