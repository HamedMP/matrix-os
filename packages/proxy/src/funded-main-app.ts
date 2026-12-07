import { FUNDED_AI_READINESS_TIMEOUTS, isFundedCloudflarePreviewCohortModel, isFundedThirdPartyPreviewModel, isManagedFundedOpenAiModel } from "@matrix-os/contracts";
import { installPostHogHonoErrorTracking } from "@matrix-os/observability";
import { Hono } from "hono";
import { timingSafeEqual } from "node:crypto";

import {
  createFundedRelay,
  resolveFundedRelayConfig,
  type FundedRelayConfig,
} from "./funded-relay.js";
import { FUNDED_SONNET, probeFundedModel } from "./funded-relay-readiness.js";
import { fundedModelPriceValidThrough, isFundedModelPriceCurrent } from "./funded-relay-model.js";
import { createBedrockRouteRegistry } from "./funded-bedrock-route-registry.js";
import { FUNDED_BEDROCK_ERGO_ID, isBedrockPricingCurrent, priceBedrockUsageMicrousd } from "./funded-bedrock-route.js";
import { RELAY_SHUTDOWN_TIMEOUT_MS, waitForRelayWork } from "./funded-relay-lifecycle.js";
import { createManagedRouteControl } from './managed-route-control.js';
import { parseManagedRouteControlConfig, readManagedRouteControlConfig, snapshotFundedRelayConfig,
  type ManagedRouteControlConfig, type FundedRelayServiceConfig as ManagedFundedRelayServiceConfig } from './managed-route-control-config.js';
import { serializeFundedOpenAiRequest } from "./funded-relay-openai-request.js";
import { createFundedUsageTracker } from "./funded-relay-usage.js";
import type { FundedGenerationUpstream } from "./funded-relay-upstream.js";
import type { FundedPlatformClient } from "./funded-relay-platform-client.js";
import { z } from "zod/v4";

const ReadinessQuerySchema = z.object({
  model: z.string().min(1).max(256),
  upstream: z.literal("aws_bedrock").optional(),
}).strict();

export interface FundedRelayService {
  app: Hono;
  close(signal?: AbortSignal): Promise<boolean>;
}

type FundedRelayServiceConfig = ManagedFundedRelayServiceConfig & {
  fetch?: typeof fetch;
  now?: () => Date;
  platformClient?: FundedPlatformClient;
  bedrockUpstream?: FundedGenerationUpstream;
};

export function requireFundedRelayServiceConfig(
  env: NodeJS.ProcessEnv = process.env,
): FundedRelayServiceConfig {
  const config = resolveFundedRelayConfig(env);
  if (!config) {
    throw new Error("MATRIX_FUNDED_AI_ENABLED must be true for the dedicated relay service");
  }
  const managedRouteControl = readManagedRouteControlConfig(env);
  return managedRouteControl ? { ...config, managedRouteControl } : config;
}

export function createFundedRelayService(input: FundedRelayServiceConfig, options: {
  fetchFn?: typeof fetch;
  now?: () => Date;
  managedRouteControl?: ManagedRouteControlConfig;
  bedrockUpstream?: FundedGenerationUpstream;
} = {}): FundedRelayService {
  const { fetch: providedFetch, now: providedNow, platformClient, bedrockUpstream: providedBedrock, ...configInput } = input;
  const settings = options.managedRouteControl ?? configInput.managedRouteControl;
  const config: FundedRelayConfig = settings ? snapshotFundedRelayConfig(configInput) : configInput;
  const fetchFn = options.fetchFn ?? providedFetch;
  const now = options.now ?? providedNow ?? (() => new Date());
  const control = settings ? createManagedRouteControl({ config, settings: parseManagedRouteControlConfig(settings), now }) : undefined;
  const app = new Hono();
  const errorTracker = installPostHogHonoErrorTracking(app, {
    service: "matrix-funded-ai-relay",
  });
  const bedrockRoutes = createBedrockRouteRegistry(config, options.bedrockUpstream ?? providedBedrock);
  const relay = createFundedRelay({
    ...config,
    ...(settings ? { managedRouteControl: settings } : {}),
    fetch: fetchFn,
    platformClient,
    now,
    bedrockRegistry: bedrockRoutes,
  });
  control?.register(app);

  app.get("/health", (c) => c.json({ status: "ok" }));
  app.get("/ready", async (c) => {
    c.header("Cache-Control", "no-store");
    const bearer = /^Bearer (\S+)$/i.exec(c.req.header("authorization") ?? "")?.[1] ?? "";
    const supplied = Buffer.from(bearer);
    const expected = Buffer.from(config.relayControlToken);
    if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
      return c.json({ ready: false }, 401);
    }
    const query = ReadinessQuerySchema.safeParse(Object.fromEntries(new URL(c.req.url).searchParams));
    if (!query.success) return c.json({ ready: false }, 400);
    const { model } = query.data;
    if (query.data.upstream === "aws_bedrock") {
      const entry = bedrockRoutes.get(model);
      if (!entry || (model !== entry.route.clientModelId && model !== entry.route.canonicalModelId)
        || config.reservationMode !== "usage" || !isBedrockPricingCurrent(entry.route, now())) {
        return c.json({ ready: false }, 503);
      }
      const { route: bedrockRoute, upstream: bedrockUpstream } = entry;
      const priceValidThrough = bedrockRoute.pricing.validThrough;
      try {
        // Both models reject the one-token request and accept a bounded 16-token probe.
        const probeOutputTokens = bedrockRoute.canonicalModelId === "bedrock/moonshotai.kimi-k3.1"
          || bedrockRoute.canonicalModelId === FUNDED_BEDROCK_ERGO_ID ? 16 : 1;
        const request = serializeFundedOpenAiRequest({ model: bedrockRoute.clientModelId,
          messages: [{ role: "user", content: "ping" }], max_tokens: probeOutputTokens, stream: true },
        new Set([bedrockRoute.clientModelId])).request;
        const result = await bedrockUpstream.dispatch({ request, requestId: `readiness_${now().getTime()}`,
          signal: AbortSignal.timeout(FUNDED_AI_READINESS_TIMEOUTS.relayUpstreamProbeMs) });
        if (!result.response.ok || result.provenance.upstream !== "aws_bedrock"
          || result.provenance.bedrockRouteFingerprint !== entry.fingerprint || !result.response.body) {
          void result.response.body?.cancel("Bedrock readiness could not verify its route")
            .catch((error: unknown) => console.warn("[proxy] Bedrock response cancellation failed", error instanceof Error ? error.name : typeof error));
          return c.json({ ready: false }, 503);
        }
        const tracker = createFundedUsageTracker({ contentType: result.response.headers.get("content-type") ?? "",
          nativeModelId: bedrockRoute.clientModelId, canonicalModelId: bedrockRoute.canonicalModelId,
          pricingVersion: bedrockRoute.pricing.version, maxCaptureBytes: 64 * 1024,
          priceUsage: (usage) => priceBedrockUsageMicrousd({ route: bedrockRoute,
            pricingVersion: bedrockRoute.pricing.version, usage }) });
        const reader = result.response.body.getReader();
        let bytes = 0;
        while (true) {
          const chunk = await reader.read();
          if (chunk.done) break;
          bytes += chunk.value.byteLength;
          if (bytes > 64 * 1024) {
            await reader.cancel("readiness response exceeded limit");
            return c.json({ ready: false }, 503);
          }
          tracker.push(chunk.value);
        }
        if (tracker.complete().mode !== "exact" || !isBedrockPricingCurrent(bedrockRoute, now())) {
          return c.json({ ready: false }, 503);
        }
        return c.json({ ready: true, priceValidThrough, bedrockRouteFingerprint: entry.fingerprint });
      } catch (error) {
        console.warn("[proxy] Bedrock readiness probe failed", {
          errorName: error instanceof Error ? error.name : "UnknownError",
        });
        return c.json({ ready: false }, 503);
      }
    }
    if ((!model || !isManagedFundedOpenAiModel(model)) && model !== FUNDED_SONNET) return c.json({ ready: false }, 400);
    if (isFundedThirdPartyPreviewModel(model)
      || config.cloudflarePreview && !isFundedCloudflarePreviewCohortModel(model)) return c.json({ ready: false }, 400);
    const initial = await relay.pricingReviewsFor(model, c.req.raw.signal);
    if (!initial || !isFundedModelPriceCurrent(model, now(), initial)) {
      return c.json({ ready: false }, 503);
    }
    const probed = await probeFundedModel(config, model, fetchFn, {
      probeId: c.req.header("x-matrix-readiness-probe-id"),
      traceId: c.req.header("x-cloud-trace-context")?.split("/")[0],
    });
    const current = probed ? await relay.pricingReviewsFor(model, c.req.raw.signal) : null;
    const priceValidThrough = current && isFundedModelPriceCurrent(model, now(), current)
      ? fundedModelPriceValidThrough(model, current) : undefined;
    return priceValidThrough
      ? c.json({ ready: true, priceValidThrough }, 200) : c.json({ ready: false }, 503);
  });
  relay.register(app);
  let closing: Promise<boolean> | undefined;

  return {
    app,
    close(shutdownSignal?: AbortSignal) {
      if (closing) return closing;
      const signal = shutdownSignal ?? AbortSignal.timeout(RELAY_SHUTDOWN_TIMEOUT_MS);
      closing = (async () => {
        const [drained, controlDrained] = await Promise.all([relay.close(signal),
          waitForRelayWork(control?.close() ?? Promise.resolve(), signal)]);
        if (signal.aborted) return false;
        const tracked = await waitForRelayWork(errorTracker.shutdown(), signal);
        return drained && controlDrained && tracked && !signal.aborted;
      })();
      return closing;
    },
  };
}
