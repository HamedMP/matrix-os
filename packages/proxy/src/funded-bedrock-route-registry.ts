import { bedrockModelAliases, fingerprintBedrockRoute, type BedrockRouteConfig } from "./funded-bedrock-route.js";
import { createBedrockGoogleCredentials } from "./funded-bedrock-identity.js";
import { createBedrockFundedUpstream } from "./funded-bedrock-upstream.js";
import type { FundedRelayConfig } from "./funded-relay-config.js";
import type { FundedGenerationUpstream } from "./funded-relay-upstream.js";

export function createBedrockRouteRegistry(
  config: Pick<FundedRelayConfig, "bedrockRoute" | "bedrockRoutes" | "bedrockAwsRoleArn">,
  upstreamOverride?: FundedGenerationUpstream,
) {
  const routes = config.bedrockRoutes ?? (config.bedrockRoute ? [config.bedrockRoute] : []);
  const byAlias = new Map<string, { route: BedrockRouteConfig; fingerprint: string; upstream: FundedGenerationUpstream }>();
  const upstreams = new Set<FundedGenerationUpstream>();
  for (const route of routes) {
    const credentials = config.bedrockAwsRoleArn
      ? createBedrockGoogleCredentials({ roleArn: config.bedrockAwsRoleArn, region: route.region })
      : undefined;
    const upstream = upstreamOverride ?? createBedrockFundedUpstream(route, { credentials });
    const entry = { route, fingerprint: fingerprintBedrockRoute(route), upstream };
    upstreams.add(upstream);
    for (const alias of bedrockModelAliases(route)) byAlias.set(alias, entry);
  }
  return {
    aliases: new Set(byAlias.keys()) as ReadonlySet<string>,
    get: (modelId: string) => byAlias.get(modelId),
    close: () => { for (const upstream of upstreams) upstream.close(); },
  };
}

export type BedrockRouteRegistry = ReturnType<typeof createBedrockRouteRegistry>;
