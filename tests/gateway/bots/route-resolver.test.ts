import { MATRIX_BEDROCK_DISCLOSURE_KEY, type AiProviderSnapshotV3 } from "@matrix-os/contracts";
import { describe, expect, it } from "vitest";
import { BotRouteError, resolveBotRoute, resolveManagedPiRoute } from "../../../packages/gateway/src/bots/route-resolver.js";
import { resolveBotRouteForAccessSource } from "../../../packages/gateway/src/bots/route-resolver.js";

const NOW = Date.parse("2026-09-28T12:00:00.000Z");
const ready = { state: "ready", checkedAt: null, staleAfter: null, action: "none", safeReason: null };

function snapshot(overrides: {
  active?: { accessSourceId: string | null; modelId: string | null };
  sources?: Array<{ id: string; state?: string; staleAfter?: string | null; models: string[] }>;
  models?: Array<{ id: string; vendor: string; capabilities?: string[]; status?: string; sources: string[];
    dataPolicies?: AiProviderSnapshotV3["models"][number]["dataPolicies"] }>;
  instances?: Array<{ accessSourceId: string; defaultModelId: string | null; state?: string }>;
  bedrockModels?: string[];
} = {}): AiProviderSnapshotV3 {
  return {
    ...(overrides.bedrockModels ? { upstreamPreference: {
      selectedUpstream: "aws_bedrock", effectiveUpstream: "aws_bedrock",
      effectiveBedrockModelIds: overrides.bedrockModels, revision: 1,
      updatedAt: "2026-09-28T11:59:00.000Z", validThrough: "2026-10-01T00:00:00.000Z",
    } } : {}),
    active: { providerInstanceId: null, ...(overrides.active ?? { accessSourceId: null, modelId: null }) },
    accessSources: (overrides.sources ?? []).map((source) => ({
      ...ready, id: source.id, state: source.state ?? "ready", staleAfter: source.staleAfter ?? null, eligibleModelIds: source.models,
    })),
    models: (overrides.models ?? []).map((model) => ({
      id: model.id, vendor: model.vendor, status: model.status ?? "current", dataPolicies: model.dataPolicies,
      capabilities: model.capabilities ?? ["tools"], eligibleAccessSourceIds: model.sources,
    })),
    instances: (overrides.instances ?? []).map((instance, index) => ({
      id: `instance_${index}`, accessSourceId: instance.accessSourceId, defaultModelId: instance.defaultModelId,
      readiness: { ...ready, state: instance.state ?? "ready" },
    })),
  } as unknown as AiProviderSnapshotV3;
}

const GLM = "@cf/zai-org/glm-5.3-flash";
const SONNET = "claude-sonnet-5";

describe("bot route resolver", () => {
  it("chooses a qualified Bedrock model without a Claude kernel instance", () => {
    const resolved = resolveBotRoute(snapshot({
      bedrockModels: [`anthropic/${SONNET}`],
      sources: [{ id: "matrix_included", models: [SONNET] }],
      models: [{ id: SONNET, vendor: "anthropic", capabilities: ["tools", "vision"], sources: ["matrix_included"] }],
    }), NOW);
    expect(resolved).toEqual({ accessSourceId: "matrix_included", route: {
      api: "openai-completions", modelId: SONNET, input: ["text"],
      contextWindow: 32_768, maxOutputTokens: 8_192,
    } });
  });
  it("chooses ready customer Bedrock Opus without a developer preference or kernel instance", () => {
    const model = "claude-opus-5";
    const customer = snapshot({
      sources: [{ id: "matrix_included", models: [model] }],
      models: [{ id: model, vendor: "anthropic", capabilities: ["tools", "vision"], sources: ["matrix_included"],
        dataPolicies: [{ accessSourceId: "matrix_included", route: "matrix_relay",
          disclosureKey: MATRIX_BEDROCK_DISCLOSURE_KEY }] }],
    });
    expect(resolveBotRoute(customer, NOW)).toMatchObject({
      accessSourceId: "matrix_included",
      route: { modelId: model, api: "openai-completions", input: ["text"], contextWindow: 32_768 },
    });
    customer.models[0]!.dataPolicies = [];
    expect(() => resolveBotRoute(customer, NOW)).toThrow(BotRouteError);
  });

  it("uses the ready managed GLM source without a kernel harness instance", () => {
    const value = snapshot({
      sources: [{ id: "matrix_cloudflare", models: [GLM] }],
      models: [{ id: GLM, vendor: "cloudflare", sources: ["matrix_cloudflare"] }],
      instances: [],
    });
    expect(resolveBotRoute(value, NOW)).toMatchObject({
      accessSourceId: "matrix_included", route: { api: "openai-completions", modelId: GLM },
    });
    for (const source of value.accessSources) source.state = "disabled";
    expect(() => resolveBotRoute(value, NOW)).toThrow(BotRouteError);
  });

  it("uses the owner's active choice when bots can run on it", () => {
    const resolved = resolveBotRoute(snapshot({
      active: { accessSourceId: "owner_anthropic_key", modelId: SONNET },
      sources: [{ id: "owner_anthropic_key", models: [SONNET] }, { id: "matrix_included", models: [GLM] }],
      models: [{ id: SONNET, vendor: "anthropic", capabilities: ["tools", "vision"], sources: ["owner_anthropic_key"] }, { id: GLM, vendor: "zai", sources: ["matrix_included"] }],
      instances: [{ accessSourceId: "matrix_included", defaultModelId: GLM }],
    }), NOW);
    expect(resolved).toEqual({
      accessSourceId: "owner_anthropic_key",
      route: { api: "anthropic-messages", modelId: SONNET, input: ["text", "image"], contextWindow: 200_000, maxOutputTokens: 8_192 },
    });
  });

  it("prefers Matrix AI's GLM route, launched with the Matrix AI credential as chat completions", () => {
    const resolved = resolveBotRoute(snapshot({
      sources: [{ id: "matrix_cloudflare", models: [GLM] }, { id: "matrix_included", models: [SONNET] }],
      models: [{ id: GLM, vendor: "cloudflare", sources: ["matrix_cloudflare"] }, { id: SONNET, vendor: "anthropic", sources: ["matrix_included"] }],
      instances: [{ accessSourceId: "matrix_included", defaultModelId: SONNET }, { accessSourceId: "matrix_cloudflare", defaultModelId: GLM }],
    }), NOW);
    expect(resolved).toMatchObject({ accessSourceId: "matrix_included", route: { api: "openai-completions", modelId: GLM } });
    // Matrix AI's Anthropic source never serves another vendor's model.
    expect(() => resolveBotRoute(snapshot({
      sources: [{ id: "matrix_included", models: [GLM] }],
      models: [{ id: GLM, vendor: "cloudflare", sources: ["matrix_included"] }],
      instances: [{ accessSourceId: "matrix_included", defaultModelId: GLM }],
    }), NOW)).toThrow(BotRouteError);
  });

  it("falls back to Matrix AI's default, served as chat completions for other vendors", () => {
    const resolved = resolveBotRoute(snapshot({
      active: { accessSourceId: "owner_openai_profile", modelId: "gpt-5" },
      sources: [{ id: "matrix_cloudflare", models: [GLM] }],
      models: [{ id: GLM, vendor: "zai", sources: ["matrix_cloudflare"] }],
      instances: [{ accessSourceId: "matrix_cloudflare", defaultModelId: GLM }],
    }), NOW);
    expect(resolved).toMatchObject({ accessSourceId: "matrix_included", route: { api: "openai-completions", modelId: GLM, input: ["text"] } });
  });

  it("never selects stale or unready sources, retired or tool-less models, or other vendors off Matrix AI", () => {
    const refused = [
      snapshot({ sources: [{ id: "matrix_included", state: "setup_required", models: [GLM] }], models: [{ id: GLM, vendor: "zai", sources: ["matrix_included"] }], instances: [{ accessSourceId: "matrix_included", defaultModelId: GLM }] }),
      snapshot({ sources: [{ id: "matrix_included", staleAfter: "2026-09-28T11:00:00.000Z", models: [GLM] }], models: [{ id: GLM, vendor: "zai", sources: ["matrix_included"] }], instances: [{ accessSourceId: "matrix_included", defaultModelId: GLM }] }),
      snapshot({ sources: [{ id: "matrix_included", models: [GLM] }], models: [{ id: GLM, vendor: "zai", status: "retired", sources: ["matrix_included"] }], instances: [{ accessSourceId: "matrix_included", defaultModelId: GLM }] }),
      snapshot({ sources: [{ id: "matrix_included", models: [GLM] }], models: [{ id: GLM, vendor: "zai", capabilities: [], sources: ["matrix_included"] }], instances: [{ accessSourceId: "matrix_included", defaultModelId: GLM }] }),
      snapshot({ sources: [{ id: "owner_anthropic_key", models: ["gpt-5"] }], models: [{ id: "gpt-5", vendor: "openai", sources: ["owner_anthropic_key"] }], instances: [{ accessSourceId: "owner_anthropic_key", defaultModelId: "gpt-5" }] }),
      snapshot({ sources: [{ id: "matrix_included", models: [] }], models: [{ id: GLM, vendor: "zai", sources: ["matrix_included"] }], instances: [{ accessSourceId: "matrix_included", defaultModelId: GLM }] }),
      snapshot(),
    ];
    for (const value of refused) expect(() => resolveBotRoute(value, NOW)).toThrow(BotRouteError);
  });

  it("does not select a native Claude profile as a direct Pi Messages coordinator", () => {
    expect(() => resolveBotRoute(snapshot({ active: { accessSourceId: "owner_anthropic_profile", modelId: SONNET },
      sources: [{ id: "owner_anthropic_profile", models: [SONNET] }], models: [{ id: SONNET, vendor: "anthropic", sources: ["owner_anthropic_profile"] }], instances: [{ accessSourceId: "owner_anthropic_profile", defaultModelId: SONNET }] }), NOW)).toThrow(BotRouteError);
  });

  it("tries genuine API key after Matrix AI and skips native profile sources", () => {
    const resolved = resolveBotRoute(snapshot({
      sources: [{ id: "owner_anthropic_profile", models: [SONNET] }, { id: "owner_anthropic_key", models: [SONNET] }],
      models: [{ id: SONNET, vendor: "anthropic", sources: ["owner_anthropic_profile", "owner_anthropic_key"] }],
      instances: [{ accessSourceId: "owner_anthropic_profile", defaultModelId: SONNET }, { accessSourceId: "owner_anthropic_key", defaultModelId: SONNET }],
    }), NOW);
    expect(resolved.accessSourceId).toBe("owner_anthropic_key");
  });
});

describe("explicit managed Pi route", () => {
  const value = () => snapshot({
    sources: [{ id: "matrix_cloudflare", models: [GLM] }, { id: "matrix_included", models: [SONNET] }],
    models: [{ id: GLM, vendor: "cloudflare", sources: ["matrix_cloudflare"] }, { id: SONNET, vendor: "anthropic", sources: ["matrix_included"] }],
  });
  it("honors a concrete Anthropic model instead of the healthy GLM default", () => {
    expect(resolveManagedPiRoute(value(), { instanceId: "matrix_pi_default", model: SONNET }, NOW)).toMatchObject({
      accessSourceId: "matrix_included", route: { api: "anthropic-messages", modelId: SONNET },
    });
  });
  it("uses OpenAI chat completions for the exact platform-resolved Bedrock model", () => {
    const bedrock = snapshot({
      bedrockModels: [SONNET],
      sources: [{ id: "matrix_included", models: [SONNET] }],
      models: [{ id: SONNET, vendor: "anthropic", capabilities: ["tools", "vision"], sources: ["matrix_included"] }],
    });
    expect(resolveManagedPiRoute(bedrock, { instanceId: "matrix_pi_default", model: SONNET }, NOW))
      .toMatchObject({ accessSourceId: "matrix_included", route: {
        api: "openai-completions", modelId: SONNET, input: ["text"], contextWindow: 32_768,
      } });
  });
  it("keeps a customer-default GPT-OSS route within the bounded Bedrock worker budget", () => {
    const model = "bedrock/openai.gpt-oss-120b-1:0";
    const bedrock = snapshot({
      sources: [{ id: "matrix_bedrock", models: [model] }],
      models: [{ id: model, vendor: "amazon", sources: ["matrix_bedrock"] }],
    });
    const expected = { accessSourceId: "matrix_included", route: {
      api: "openai-completions", modelId: model, contextWindow: 32_768, maxOutputTokens: 8_192,
    } };
    expect(resolveManagedPiRoute(bedrock, { instanceId: "matrix_pi_default", model }, NOW)).toMatchObject(expected);
    expect(resolveBotRoute(bedrock, NOW)).toMatchObject(expected);
    bedrock.accessSources[0]!.state = "disabled";
    expect(() => resolveBotRoute(bedrock, NOW)).toThrow(BotRouteError);
  });
  it("refuses stale, forged, and revoked explicit routes without falling back", () => {
    const revoked = value(); revoked.accessSources[1]!.state = "disabled";
    const stale = value(); stale.accessSources[1]!.staleAfter = new Date(NOW - 1).toISOString();
    for (const current of [revoked, stale]) expect(() => resolveManagedPiRoute(current, { instanceId: "matrix_pi_default", model: SONNET }, NOW)).toThrow(BotRouteError);
    for (const selection of [{ instanceId: "kernel_matrix_included", model: SONNET }, { instanceId: "matrix_pi_default", model: "gpt-forged" }]) {
      expect(() => resolveManagedPiRoute(value(), selection, NOW)).toThrow(BotRouteError);
    }
  });
});

describe("explicit shared access source route", () => {
  it("never falls back to active personal choices when the scoped source is unavailable", () => {
    const value = snapshot({ active: { accessSourceId: "matrix_cloudflare", modelId: GLM },
      sources: [{ id: "matrix_cloudflare", models: [GLM] }, { id: "owner_anthropic_key", state: "disabled", models: [SONNET] }],
      models: [{ id: GLM, vendor: "cloudflare", sources: ["matrix_cloudflare"] }, { id: SONNET, vendor: "anthropic", sources: ["owner_anthropic_key"] }] });
    expect(() => resolveBotRouteForAccessSource(value, "owner_anthropic_key", SONNET, NOW)).toThrow(BotRouteError);
    expect(() => resolveBotRouteForAccessSource(value, "missing_source", SONNET, NOW)).toThrow(BotRouteError);
    value.accessSources.find((source) => source.id === "owner_anthropic_key")!.state = "ready";
    expect(resolveBotRouteForAccessSource(value, "owner_anthropic_key", SONNET, NOW)).toMatchObject({ accessSourceId: "owner_anthropic_key", route: { modelId: SONNET } });
  });
});
