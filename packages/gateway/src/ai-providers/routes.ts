import { MATRIX_BEDROCK_SOURCE_ID } from "@matrix-os/contracts";
import { Hono, type Context } from "hono";
import { z } from "zod/v4";
import type { AiProviderSnapshotReader } from "./service.js";
import { projectConnectionModelInputs } from "./connection-model-input-projection.js";
import { withoutAntigravityNativeCatalog } from "./antigravity-presentation.js";

const ProviderQuerySchema = z.object({
  includeNativeProfiles: z.enum(["true", "false"]).optional(),
  includeAntigravity: z.enum(["true", "false"]).optional(),
  refresh: z.enum(["true", "false"]).optional(),
  includeFundingState: z.enum(["true", "false"]).optional(),
  includeChatFunding: z.enum(["true", "false"]).optional(),
  includeMatrixOpenAiConnection: z.enum(["true", "false"]).optional(),
  includeMatrixAnthropicConnection: z.enum(["true", "false"]).optional(),
  includeUpstreamPreference: z.enum(["true", "false"]).optional(),
}).strict();

export function createAiProviderRoutes(options: {
  service: AiProviderSnapshotReader;
  getPrincipal: (context: Context) => unknown;
  canReadMatrixConnections?: (context: Context) => boolean;
  canAccessUpstreamPreference?: (context: Context) => boolean;
}) {
  if (!options.service) throw new Error("AI provider service is required");
  if (!options.getPrincipal) throw new Error("AI provider principal resolver is required");

  const app = new Hono();
  app.get("/providers", async (context) => {
    context.header("Cache-Control", "private, no-store");
    options.getPrincipal(context);
    const query = ProviderQuerySchema.safeParse(context.req.query());
    if (!query.success) return context.json({ error: "Invalid provider status query" }, 400);
    try {
      const internalSnapshot = await options.service.getSnapshot({
        refresh: query.data.refresh === "true",
      });
      const legacyReadiness = <T extends { safeReason: string | null }>(readiness: T): T =>
        readiness.safeReason === "budget_exceeded" && query.data.includeChatFunding !== "true"
          ? { ...readiness, safeReason: "policy" }
          : readiness.safeReason === "credit_reserved" && query.data.includeFundingState !== "true"
            ? { ...readiness, safeReason: "credit_required" } : readiness;
      const { matrixOpenAiConnection, matrixAnthropicConnection, upstreamPreference, ...baseSnapshot } = internalSnapshot;
      const includeUpstream = query.data.includeUpstreamPreference === "true"
        && options.canAccessUpstreamPreference?.(context) === true;
      const snapshot = {
        ...baseSnapshot,
        ...(query.data.includeMatrixOpenAiConnection === "true" && options.canReadMatrixConnections?.(context) === true && matrixOpenAiConnection ? { matrixOpenAiConnection: projectConnectionModelInputs(matrixOpenAiConnection) } : {}),
        ...(query.data.includeMatrixAnthropicConnection === "true" && options.canReadMatrixConnections?.(context) === true && matrixAnthropicConnection ? { matrixAnthropicConnection: projectConnectionModelInputs(matrixAnthropicConnection) } : {}),
        ...(includeUpstream && upstreamPreference ? { upstreamPreference } : {}),
        models: internalSnapshot.models.filter(model => includeUpstream
          || !model.eligibleAccessSourceIds.includes(MATRIX_BEDROCK_SOURCE_ID)),
        // Internal policy inventory is projected through the canonical Chat
        // catalog. Historical V3 clients reject unknown source fields.
        accessSources: internalSnapshot.accessSources.filter(source => includeUpstream || source.id !== MATRIX_BEDROCK_SOURCE_ID)
          .map(({ discoverableModelIds: _discovery, ...source }) => legacyReadiness(source)),
        accounts: internalSnapshot.accounts.map(legacyReadiness),
        instances: internalSnapshot.instances.map(instance => ({ ...instance, readiness: legacyReadiness(instance.readiness) })),
      };
      if (query.data.includeNativeProfiles === "true") {
        return context.json(query.data.includeAntigravity === "true" || !snapshot.nativeHarnessCatalog ? snapshot
          : { ...snapshot, nativeHarnessCatalog: withoutAntigravityNativeCatalog(snapshot.nativeHarnessCatalog) });
      }
      const { nativeHarnessCatalog: _nativeHarnessCatalog, ...legacySnapshot } = snapshot;
      return context.json({ ...legacySnapshot,
        drivers: snapshot.drivers.map(({ nativeRouteObservation: _nativeRouteObservation, ...driver }) => driver),
      });
    } catch (err) {
      console.warn(
        "[ai-providers] Failed to build provider status:",
        err instanceof Error ? err.name : "UnknownError",
      );
      return context.json({ error: "AI provider status is unavailable" }, 503);
    }
  });
  return app;
}
