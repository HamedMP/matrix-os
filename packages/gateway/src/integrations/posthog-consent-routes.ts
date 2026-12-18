import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod/v4";
import { POSTHOG_REST_AUTHORIZE_PATH, POSTHOG_REST_CHOICE_STATE, postHogRestChoiceState } from "@matrix-os/contracts/integration-marketplace";
import type { PostHogConsentBroker, PostHogRestRegion } from "@matrix-os/contracts/posthog-rest-integration";

const fields = z.strictObject({ state: z.string().max(1024).regex(POSTHOG_REST_CHOICE_STATE),
  proof: z.string().regex(/^[A-Za-z0-9_-]{43}$/), method: z.enum(["us", "eu", "mcp"]) });
const route = POSTHOG_REST_AUTHORIZE_PATH.slice("/api/integrations".length);
const options = { us: "US Cloud", eu: "EU Cloud" };

function renderChoice(state: string, proof: string, regions: readonly PostHogRestRegion[]) {
  const choices = regions.map(region => `<p><label><input type="radio" name="method" value="${region}" required> ${options[region]}</label></p>`).join("");
  return `<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Connect PostHog</title><main><h1>Connect PostHog</h1>
<form method="post" action="${POSTHOG_REST_AUTHORIZE_PATH}">
<input type="hidden" name="state" value="${state}"><input type="hidden" name="proof" value="${proof}">
<fieldset><legend>Connection type</legend>
${choices}<p><label><input type="radio" name="method" value="mcp" required> PostHog MCP</label></p></fieldset>
<button type="submit">Continue to PostHog</button></form></main></html>`;
}

export function createPostHogConsentRoutes(broker: PostHogConsentBroker, resolveUser: (c: Context) => Promise<string | null>) {
  const app = new Hono();
  app.use(route, async (c, next) => {
    const providerOrigins = "https://us.posthog.com https://eu.posthog.com https://oauth.posthog.com";
    c.header("Cache-Control", "no-store");
    c.header("Referrer-Policy", "same-origin");
    c.header("X-Content-Type-Options", "nosniff");
    c.header("Content-Security-Policy", `default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self' ${providerOrigins}`);
    await next();
  });
  app.get(route, async c => {
    const owner = await resolveUser(c);
    if (!owner) return c.json({ error: "Unauthorized" }, 401);
    const target = new URL(c.req.url);
    target.pathname = POSTHOG_REST_AUTHORIZE_PATH;
    const state = postHogRestChoiceState(target);
    if (!state) return c.json({ error: "Connection unavailable" }, 400);
    try {
      const { regions, proof } = broker.render(owner, state);
      if (!fields.shape.proof.safeParse(proof).success) return c.json({ error: "Connection unavailable" }, 403);
      return c.html(renderChoice(state, proof, regions));
    } catch (error: unknown) {
      console.warn("[integrations] consent choice unavailable", error instanceof Error ? error.name : "unknown");
      return c.json({ error: "Connection unavailable. Start again from Matrix." }, 403);
    }
  });
  app.post(route, bodyLimit({ maxSize: 4096 }), async c => {
    const owner = await resolveUser(c);
    if (!owner) return c.json({ error: "Unauthorized" }, 401);
    const origin = broker.origin();
    if (!origin || c.req.header("origin") !== origin) return c.json({ error: "Connection unavailable" }, 403);
    if (new URL(c.req.url).search || c.req.header("content-type")?.split(";", 1)[0]?.trim() !== "application/x-www-form-urlencoded") {
      return c.json({ error: "Connection unavailable" }, 400);
    }
    const form = new URLSearchParams(await c.req.text());
    const parsed = fields.safeParse(Object.fromEntries(form));
    if (form.size !== 3 || !parsed.success) return c.json({ error: "Choose a connection type" }, 400);
    try {
      const { state, proof, method } = parsed.data;
      const { url } = await broker.authorize(owner, state, proof, method);
      return c.redirect(url, 303);
    } catch (error: unknown) {
      console.warn("[integrations] authorization choice unavailable", error instanceof Error ? error.name : "unknown");
      return c.json({ error: "Connection unavailable. Start again from Matrix." }, 403);
    }
  });
  return app;
}
