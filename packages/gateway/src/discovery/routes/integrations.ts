import type { Context, Hono, MiddlewareHandler } from "hono";
import { z } from "zod/v4";
import { DEFAULT_VOICE_PERSONAS, UpdateIntegrationSettingsSchema } from "@matrix-os/contracts/discovery";
import { DiscoveryError } from "../errors.js";
import type { IntegrationsStatus } from "../integrations-status.js";
import { requireAdmin, type DiscoveryPrincipalResolver } from "../principal.js";
import type { PrivacyService } from "../privacy-service.js";
import type { VoicePersonasPort } from "./interviews.js";

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) throw new DiscoveryError("invalid_request");
  return result.data;
}

async function body(c: Context): Promise<unknown> {
  try {
    return await c.req.json();
  } catch (error: unknown) {
    if (error instanceof SyntaxError) throw new DiscoveryError("invalid_request");
    throw error;
  }
}

/** Integrations and SSO (spec 2790 R38). Admin only; SSO is read-only (there is no write route). */
export function registerIntegrationRoutes(app: Hono, deps: { status: IntegrationsStatus; privacy: PrivacyService; resolveActor: DiscoveryPrincipalResolver; jsonLimit: MiddlewareHandler; personas?: VoicePersonasPort }): void {
  app.get("/integrations", async (c) => {
    requireAdmin(deps.resolveActor(c));
    return c.json(await deps.status.get(await deps.privacy.settings()));
  });

  app.patch("/integrations/settings", deps.jsonLimit, async (c) => {
    requireAdmin(deps.resolveActor(c));
    const request = parse(UpdateIntegrationSettingsSchema, await body(c));
    if (request.voicePersona) {
      const personas = deps.personas ? await deps.personas() : DEFAULT_VOICE_PERSONAS;
      if (!personas.slice(0, 20).includes(request.voicePersona)) throw new DiscoveryError("invalid_request");
    }
    const { revision, ...current } = await deps.privacy.settings();
    try {
      // The write itself is revision-checked; a stale base never reaches it with fresher values.
      if (revision !== request.baseRevision) throw new DiscoveryError("revision_conflict");
      const saved = await deps.privacy.updateSettings(request.baseRevision, {
        ...current,
        ...(request.emailCodesForOutsiders !== undefined ? { emailCodesForOutsiders: request.emailCodesForOutsiders } : {}),
        ...(request.voicePersona !== undefined ? { voicePersona: request.voicePersona } : {}),
      });
      return c.json(await deps.status.get(saved));
    } catch (error: unknown) {
      if (error instanceof DiscoveryError && error.code === "revision_conflict") {
        throw new DiscoveryError("revision_conflict", { current: await deps.status.get(await deps.privacy.settings()) });
      }
      throw error;
    }
  });
}
