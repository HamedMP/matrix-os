import {
  MATRIX_PI_BEDROCK_DEEPSEEK_V32_ID,
  MATRIX_PI_BEDROCK_GPT_OSS_120B_ID,
  MATRIX_PI_BEDROCK_GPT_OSS_20B_ID,
  MATRIX_PI_BEDROCK_GPT_OSS_120B_INPUT_TOKENS,
  MATRIX_PI_BEDROCK_MIN_INPUT_TOKENS,
  MATRIX_PI_DEFAULT_MAX_OUTPUT_TOKENS,
  ProviderModelReferenceSchema,
} from "@matrix-os/contracts";
import { createHash } from "node:crypto";
import { z } from "zod/v4";
import type { FundedTokenUsage } from "./funded-relay-model.js";

const MAX_ROUTE_CONFIG_BYTES = 16 * 1024;
const MAX_BEDROCK_ROUTES = 8;
export const FUNDED_BEDROCK_ERGO_ID = "bedrock/amazon.ergo-1.0";
const SAFE_ROUTE_ID = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;
const SAFE_REGION = /^[a-z0-9]+(?:-[a-z0-9]+){2,5}$/;
const SAFE_MODEL_ID = /^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,2047}$/;
const SAFE_PRICING_VERSION = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$/;
const TokenCountSchema = z.number().int().nonnegative().max(100_000_000);
// One fractional digit in the existing rate fields represents a thousandth of a microdollar.
const TokenRateSchema = z.number().nonnegative().max(100_000_000)
  .refine(rate => Number(rate.toFixed(1)) === rate, "Token rate must be exact to a thousandth");
const IsoTimestampSchema = z.iso.datetime({ offset: true });

const BedrockPricingSchema = z.object({
  version: z.string().regex(SAFE_PRICING_VERSION),
  reviewedAt: IsoTimestampSchema,
  validThrough: IsoTimestampSchema,
  inputRateHundredths: TokenRateSchema,
  outputRateHundredths: TokenRateSchema,
  cacheReadRateHundredths: TokenRateSchema,
  cacheWrite5mRateHundredths: TokenRateSchema,
  cacheWrite30mRateHundredths: TokenRateSchema.optional(),
  cacheWrite1hRateHundredths: TokenRateSchema,
}).strict().superRefine((value, ctx) => {
  if (Date.parse(value.validThrough) <= Date.parse(value.reviewedAt)) {
    ctx.addIssue({ code: "custom", path: ["validThrough"], message: "Pricing review window is invalid" });
  }
});

const BedrockRouteConfigSchema = z.object({
  routeId: z.string().regex(SAFE_ROUTE_ID),
  region: z.string().min(3).max(64).regex(SAFE_REGION),
  clientModelId: z.string().min(1).max(256).regex(SAFE_MODEL_ID),
  canonicalModelId: ProviderModelReferenceSchema,
  resolvedModel: z.string().min(1).max(256).regex(SAFE_MODEL_ID),
  inferenceProfile: z.string().min(1).max(2_048).regex(SAFE_MODEL_ID),
  maxInputTokens: z.number().int().min(MATRIX_PI_BEDROCK_GPT_OSS_120B_INPUT_TOKENS).max(10_000_000),
  // A route advertised to Matrix Pi must accept the ordinary turn ceiling.
  // Lower provider limits fail startup closed instead of producing a model
  // that passes readiness but rejects every normal message before dispatch.
  maxOutputTokens: z.number().int().min(MATRIX_PI_DEFAULT_MAX_OUTPUT_TOKENS).max(128_000),
  pricing: BedrockPricingSchema,
}).strict().superRefine((route, ctx) => {
  if (route.canonicalModelId === FUNDED_BEDROCK_ERGO_ID && route.pricing.cacheWrite30mRateHundredths === undefined) {
    ctx.addIssue({ code: "custom", path: ["pricing", "cacheWrite30mRateHundredths"],
      message: "Ergo requires a reviewed 30-minute cache write price" });
  }
  if (route.canonicalModelId === MATRIX_PI_BEDROCK_GPT_OSS_120B_ID
    || route.canonicalModelId === MATRIX_PI_BEDROCK_GPT_OSS_20B_ID) {
    if (route.maxInputTokens !== MATRIX_PI_BEDROCK_GPT_OSS_120B_INPUT_TOKENS
      || route.maxInputTokens + route.maxOutputTokens > 128_000) {
      ctx.addIssue({ code: "custom", path: ["maxInputTokens"], message: "GPT-OSS route exceeds its reviewed context window" });
    }
  } else if (route.canonicalModelId === MATRIX_PI_BEDROCK_DEEPSEEK_V32_ID) {
    // Bedrock's DeepSeek V3.2 has a 164K context window and an 8K output ceiling.
    if (route.maxInputTokens !== 150_000 || route.maxOutputTokens !== MATRIX_PI_DEFAULT_MAX_OUTPUT_TOKENS) {
      ctx.addIssue({ code: "custom", path: ["maxInputTokens"], message: "DeepSeek route exceeds its reviewed token limits" });
    }
  } else if (route.maxInputTokens < MATRIX_PI_BEDROCK_MIN_INPUT_TOKENS) {
    ctx.addIssue({ code: "custom", path: ["maxInputTokens"], message: "Bedrock route is below the Matrix Pi input budget" });
  }
});

export type BedrockRouteConfig = z.infer<typeof BedrockRouteConfigSchema>;

/** Stable across config serialization and bound to every dispatch and billing input. */
export function fingerprintBedrockRoute(route: BedrockRouteConfig): string {
  const pricing = route.pricing;
  const fields = [
    "matrix-funded-bedrock-route-v1", route.routeId, route.canonicalModelId, route.clientModelId,
    route.resolvedModel, route.region, route.inferenceProfile, route.maxInputTokens, route.maxOutputTokens,
    pricing.version, Date.parse(pricing.reviewedAt), Date.parse(pricing.validThrough),
    pricing.inputRateHundredths, pricing.outputRateHundredths, pricing.cacheReadRateHundredths,
    pricing.cacheWrite5mRateHundredths, pricing.cacheWrite1hRateHundredths,
  ];
  // Keep the existing fingerprints valid for routes without a 30-minute price.
  if (pricing.cacheWrite30mRateHundredths !== undefined) fields.push(pricing.cacheWrite30mRateHundredths);
  return createHash("sha256").update(JSON.stringify(fields)).digest("hex");
}

export function bedrockModelAliases(route: BedrockRouteConfig): ReadonlySet<string> {
  return new Set([
    route.clientModelId,
    route.canonicalModelId,
    route.canonicalModelId.replace(/^anthropic\//, ""),
  ]);
}

export function resolveBedrockRouteConfigs(env: NodeJS.ProcessEnv): readonly BedrockRouteConfig[] {
  const raw = env.MATRIX_FUNDED_BEDROCK_ROUTES?.trim();
  if (!raw) return [];
  if (env.MATRIX_FUNDED_BEDROCK_ROUTE?.trim() || Buffer.byteLength(raw, "utf8") > MAX_ROUTE_CONFIG_BYTES) {
    throw new Error("Bedrock route configuration is invalid");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch (error) {
    if (error instanceof SyntaxError) throw new Error("Bedrock route configuration is invalid");
    throw error;
  }
  const result = z.array(BedrockRouteConfigSchema).min(1).max(MAX_BEDROCK_ROUTES).safeParse(parsed);
  if (!result.success) throw new Error("Bedrock route configuration is invalid");
  const ids = new Set<string>();
  const aliases = new Set<string>();
  for (const route of result.data) {
    const modelAliases = [...bedrockModelAliases(route)];
    if (ids.has(route.routeId) || modelAliases.some(alias => aliases.has(alias))) {
      throw new Error("Bedrock route configuration has conflicting model or route identifiers");
    }
    ids.add(route.routeId);
    for (const alias of modelAliases) aliases.add(alias);
  }
  return result.data;
}

export function isBedrockPricingCurrent(route: BedrockRouteConfig, now: Date): boolean {
  const time = now.getTime();
  return Number.isFinite(time) && time >= Date.parse(route.pricing.reviewedAt)
    && time <= Date.parse(route.pricing.validThrough);
}

function tokenCostInThousandths(tokens: number, rateHundredths: number): bigint {
  return BigInt(tokens) * BigInt(Math.round(rateHundredths * 10));
}

function roundUpCost(numerator: bigint, denominator: bigint): number {
  return Number((numerator + denominator - 1n) / denominator);
}

export function estimateBedrockWorstCaseMicrousd(input: {
  route: BedrockRouteConfig;
  inputTokens: number;
  maxOutputTokens: number;
  now: Date;
}): { amountMicrousd: number; pricingVersion: string; pricingValidThrough: string } {
  const inputTokens = TokenCountSchema.parse(input.inputTokens);
  const maxOutputTokens = z.number().int().positive().max(128_000).parse(input.maxOutputTokens);
  if (!isBedrockPricingCurrent(input.route, input.now)) {
    throw new Error("Bedrock pricing has expired or its review is not current");
  }
  const pricing = input.route.pricing;
  const maximumInputRate = Math.max(
    pricing.inputRateHundredths,
    pricing.cacheReadRateHundredths,
    pricing.cacheWrite5mRateHundredths,
    pricing.cacheWrite30mRateHundredths ?? 0,
    pricing.cacheWrite1hRateHundredths,
  );
  const baseThousandths = tokenCostInThousandths(inputTokens, maximumInputRate)
    + tokenCostInThousandths(maxOutputTokens, pricing.outputRateHundredths);
  const amountMicrousd = roundUpCost(baseThousandths * 120n, 100_000n);
  if (!Number.isSafeInteger(amountMicrousd) || amountMicrousd <= 0) {
    throw new Error("Bedrock cost estimate exceeds supported bounds");
  }
  return { amountMicrousd, pricingVersion: pricing.version, pricingValidThrough: pricing.validThrough };
}

export function priceBedrockUsageMicrousd(input: {
  route: BedrockRouteConfig;
  pricingVersion: string;
  usage: FundedTokenUsage;
}): number {
  if (input.pricingVersion !== input.route.pricing.version) {
    throw new Error("Bedrock pricing version is unavailable");
  }
  const [inputTokens, outputTokens, cacheReadTokens, cacheWrite5mTokens, cacheWrite1hTokens] = [
    input.usage.inputTokens, input.usage.outputTokens, input.usage.cacheReadTokens,
    input.usage.cacheWrite5mTokens, input.usage.cacheWrite1hTokens,
  ].map((value) => TokenCountSchema.parse(value));
  const pricing = input.route.pricing;
  const cacheWrite30mTokens = TokenCountSchema.parse(input.usage.cacheWrite30mTokens ?? 0);
  const cacheWrite30mRate = pricing.cacheWrite30mRateHundredths;
  if (cacheWrite30mTokens > 0 && cacheWrite30mRate === undefined) {
    throw new Error("Bedrock 30-minute cache write pricing is unavailable");
  }
  const thousandths = tokenCostInThousandths(inputTokens!, pricing.inputRateHundredths)
    + tokenCostInThousandths(outputTokens!, pricing.outputRateHundredths)
    + tokenCostInThousandths(cacheReadTokens!, pricing.cacheReadRateHundredths)
    + tokenCostInThousandths(cacheWrite5mTokens!, pricing.cacheWrite5mRateHundredths)
    + tokenCostInThousandths(cacheWrite1hTokens!, pricing.cacheWrite1hRateHundredths)
    + tokenCostInThousandths(cacheWrite30mTokens, cacheWrite30mRate ?? 0);
  const amountMicrousd = roundUpCost(thousandths, 1_000n);
  if (!Number.isSafeInteger(amountMicrousd) || amountMicrousd < 0) {
    throw new Error("Bedrock actual cost exceeds supported bounds");
  }
  return amountMicrousd;
}

export function resolveBedrockRouteConfig(
  env: NodeJS.ProcessEnv = process.env,
): BedrockRouteConfig | null {
  const raw = env.MATRIX_FUNDED_BEDROCK_ROUTE?.trim();
  if (!raw) return null;
  if (Buffer.byteLength(raw, "utf8") > MAX_ROUTE_CONFIG_BYTES) {
    throw new Error("Bedrock route configuration is too large");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch (error) {
    if (error instanceof SyntaxError) throw new Error("Bedrock route configuration is invalid");
    throw error;
  }
  const result = BedrockRouteConfigSchema.safeParse(parsed);
  if (!result.success) throw new Error("Bedrock route configuration is invalid");
  return result.data;
}
