import { describe, expect, it } from "vitest";
import { FUNDED_AI_READINESS_CATALOG, FundedAiRouteReadinessReceiptSchema, MANAGED_WORKERS_AI_MODEL_IDS } from "@matrix-os/contracts";
import { serializeFundedOpenAiRequest, workersAiTarget } from "../../packages/proxy/src/funded-relay-openai-request.js";
import { mapFundedModel, estimateWorstCaseMicrousd, maximumFundedInputTokens, priceActualUsageMicrousd } from "../../packages/proxy/src/funded-relay-model.js";
import { readFundedPricingReviews } from "../../packages/proxy/src/funded-pricing-review.js";

const additions = [
 {id:"@cf/deepseek-ai/deepseek-v4-flash-0731",prefix:"DEEPSEEK_FLASH",version:"cloudflare-2026-10-15-deepseek-v4-flash-0731",price:1762},
 {id:"@cf/zai-org/glm-5.3",prefix:"GLM_FULL",version:"cloudflare-2026-10-15-glm-5.3",price:5826},
 {id:"@cf/moonshotai/kimi-k2.7-code",prefix:"KIMI_CODE",version:"cloudflare-2026-10-15-kimi-k2.7-code",price:4969},
 {id:"@cf/openai/gpt-oss-120b",prefix:"GPT_OSS_120B",version:"cloudflare-2026-10-15-gpt-oss-120b",price:1135},
 {id:"@cf/google/gemma-4-26b-a4b-it",prefix:"GEMMA_4",version:"cloudflare-2026-11-30-gemma-4-26b",price:410},
 {id:"@cf/deepseek-ai/deepseek-v4-pro-0813",prefix:"DEEPSEEK_PRO",version:"cloudflare-2026-10-15-deepseek-v4-pro-0813",price:5285},
 {id:"@cf/qwen/qwen3.8-27b",prefix:"QWEN_38",version:"cloudflare-2026-10-15-qwen3.8-27b",price:3655},
 {id:"@cf/openai/gpt-oss-20b",prefix:"GPT_OSS_20B",version:"cloudflare-2026-10-15-gpt-oss-20b",price:520},
];
const gateway="https://gateway.ai.cloudflare.com/v1/0123456789abcdef0123456789abcdef/test/anthropic";
const now=new Date("2026-10-15T12:00:00.000Z");
const messages=[{role:"user",content:"hi"}];
const deepSeekV41 = "@cf/deepseek-ai/deepseek-v4.1-flash-1017";
const deepSeekV41Version = "cloudflare-2026-11-12-deepseek-v4.1-flash-1017";

describe("reviewed Workers AI additions",()=>{
 it.each(additions)("routes and prices $id with its own expiring review",({id,prefix,version,price})=>{
  expect(mapFundedModel(id)).toEqual({nativeModelId:id,canonicalModelId:id});
  const body=JSON.parse(serializeFundedOpenAiRequest({model:id,messages,max_tokens:128,stream:true}).body);
  expect(body).toMatchObject({model:id,store:false,stream_options:{include_usage:true}});
  expect(workersAiTarget(gateway,id).url).toBe(`https://api.cloudflare.com/client/v4/accounts/0123456789abcdef0123456789abcdef/ai/run/${id}`);
  const reviews=readFundedPricingReviews({[`MATRIX_FUNDED_${prefix}_PRICING_REVIEW_VERSION`]:version,[`MATRIX_FUNDED_${prefix}_PRICING_REVIEWED_AT`]:'2026-10-15T00:00:00.000Z',[`MATRIX_FUNDED_${prefix}_PRICING_VALID_THROUGH`]:'2026-10-16T00:00:00.000Z'});
  expect(estimateWorstCaseMicrousd({canonicalModelId:id,inputTokens:100,maxOutputTokens:100,now,pricingReviews:reviews})).toMatchObject({pricingVersion:version});
  expect(()=>estimateWorstCaseMicrousd({canonicalModelId:id,inputTokens:100,maxOutputTokens:100,now})).toThrow(/expired/);
  expect(priceActualUsageMicrousd({canonicalModelId:id,pricingVersion:version,usage:{inputTokens:1000,outputTokens:1000,cacheReadTokens:100,cacheWrite5mTokens:0,cacheWrite1hTokens:0}})).toBe(price);
 });
 it.each(['@cf/deepseek-ai/deepseek-v4-flash-0731','@cf/deepseek-ai/deepseek-v4-pro-0813'])("permits explicit none reasoning for %s",model=>{
  expect(JSON.parse(serializeFundedOpenAiRequest({model,messages,reasoning_effort:'none'}).body).reasoning_effort).toBe('none');
 });
 it("uses Qwen's supported output bound for both input aliases",()=>{
  for(const bound of ['max_tokens','max_completion_tokens']){
   const body=JSON.parse(serializeFundedOpenAiRequest({model:'@cf/qwen/qwen3.8-27b',messages,[bound]:128}).body);
   expect(body.max_completion_tokens).toBe(128);expect(body.max_tokens).toBeUndefined();
  }
 });
 it("uses DeepSeek V4.1 Flash's exact output field and independently reviewed rates", () => {
  for (const bound of ["max_tokens", "max_completion_tokens"]) {
   const body = JSON.parse(serializeFundedOpenAiRequest({
    model: deepSeekV41, messages, [bound]: 128, reasoning_effort: "none",
   }).body);
   expect(body).toMatchObject({ model: deepSeekV41, max_completion_tokens: 128, reasoning_effort: "none" });
   expect(body.max_tokens).toBeUndefined();
  }
  const reviews = readFundedPricingReviews({
   MATRIX_FUNDED_DEEPSEEK_V41_FLASH_PRICING_REVIEW_VERSION: deepSeekV41Version,
   MATRIX_FUNDED_DEEPSEEK_V41_FLASH_PRICING_REVIEWED_AT: "2026-10-15T00:00:00.000Z",
   MATRIX_FUNDED_DEEPSEEK_V41_FLASH_PRICING_VALID_THROUGH: "2026-10-16T00:00:00.000Z",
  });
  expect(estimateWorstCaseMicrousd({ canonicalModelId: deepSeekV41,
   inputTokens: 100, maxOutputTokens: 100, now, pricingReviews: reviews,
  }).pricingVersion).toBe(deepSeekV41Version);
  expect(priceActualUsageMicrousd({ canonicalModelId: deepSeekV41, pricingVersion: deepSeekV41Version,
   usage: { inputTokens: 1_000, outputTokens: 1_000, cacheReadTokens: 1_000, cacheWrite5mTokens: 0, cacheWrite1hTokens: 0 },
  })).toBe(1_506);
 });
 it("routes Inkling 2 Small with bounded tool calls and its own expiring price review", () => {
  const model = "@cf/thinkingmachines/inkling-2-small";
  const pricingVersion = "cloudflare-2026-11-25-inkling-2-small";
  const reviewedAt = "2026-11-25T00:00:00.000Z";
  const validThrough = "2026-11-26T00:00:00.000Z";
  const tools = [{ type: "function", function: {
   name: "read_file", parameters: { type: "object", properties: { path: { type: "string" } } },
  } }];
  expect(mapFundedModel(model)).toEqual({ canonicalModelId: model, nativeModelId: model });
  expect(maximumFundedInputTokens(model)).toBe(1_048_576);
  expect(workersAiTarget(gateway, model)).toEqual({
   gatewayId: "test",
   url: `https://api.cloudflare.com/client/v4/accounts/0123456789abcdef0123456789abcdef/ai/run/${model}`,
  });
  const body = JSON.parse(serializeFundedOpenAiRequest({
   model, messages, max_tokens: 128, tools, tool_choice: "auto", stream: true,
  }).body);
  expect(body).toMatchObject({ model, reasoning_effort: "low", max_completion_tokens: 128,
   tools, tool_choice: "auto", stream_options: { include_usage: true }, store: false });
  expect(body.max_tokens).toBeUndefined();

  const estimate = { canonicalModelId: model, inputTokens: 100, maxOutputTokens: 100,
   now: new Date("2026-11-25T12:00:00.000Z") };
  expect(() => estimateWorstCaseMicrousd(estimate)).toThrow(/expired/);
  const pricingReviews = readFundedPricingReviews({
   MATRIX_FUNDED_INKLING_2_SMALL_PRICING_REVIEW_VERSION: pricingVersion,
   MATRIX_FUNDED_INKLING_2_SMALL_PRICING_REVIEWED_AT: reviewedAt,
   MATRIX_FUNDED_INKLING_2_SMALL_PRICING_VALID_THROUGH: validThrough,
  });
  expect(estimateWorstCaseMicrousd({ ...estimate, pricingReviews })).toEqual({
   amountMicrousd: 156, pricingVersion, pricingValidThrough: validThrough,
  });
  expect(priceActualUsageMicrousd({ canonicalModelId: model, pricingVersion,
   usage: { inputTokens: 1_000, outputTokens: 1_000, cacheReadTokens: 1_000, cacheWrite5mTokens: 0, cacheWrite1hTokens: 0 },
  })).toBe(1_400);
 });
 it("validates effort against the selected model rather than a global enum",()=>{
  expect(()=>serializeFundedOpenAiRequest({model:'@cf/zai-org/glm-5.3',messages,reasoning_effort:'none'})).toThrow();
  expect(()=>serializeFundedOpenAiRequest({model:'@cf/openai/gpt-oss-120b',messages,reasoning_effort:'max'})).toThrow();
  expect(()=>serializeFundedOpenAiRequest({model:'@cf/moonshotai/kimi-k2.7-code',messages,reasoning_effort:'low'})).toThrow();
  expect(JSON.parse(serializeFundedOpenAiRequest({model:'@cf/openai/gpt-oss-20b',messages,reasoning_effort:'medium'}).body).reasoning_effort).toBe('medium');
 });
 it("rejects unreviewed models before target construction",()=>{
  expect(()=>workersAiTarget(gateway,'@cf/unreviewed/model')).toThrow();
 });
 it("keeps the old bundle bounded to unchanged rates and requires a new Gemma attestation",()=>{
  const env={MATRIX_FUNDED_WORKERS_PRICING_REVIEW_VERSION:'cloudflare-2026-10-15-workers-eight',MATRIX_FUNDED_WORKERS_PRICING_REVIEWED_AT:'2026-10-15T00:00:00.000Z',MATRIX_FUNDED_WORKERS_PRICING_VALID_THROUGH:'2026-10-16T00:00:00.000Z'};
  const reviews=readFundedPricingReviews(env);
  expect(reviews.map(r=>r.canonicalModelId).sort()).toEqual(additions.filter(m=>m.prefix!=="GEMMA_4").map(m=>m.id).sort());
  const gemmaReview={
   MATRIX_FUNDED_GEMMA_4_PRICING_REVIEW_VERSION:"cloudflare-2026-11-30-gemma-4-26b",
   MATRIX_FUNDED_GEMMA_4_PRICING_REVIEWED_AT:"2026-12-01T00:00:00.000Z",
   MATRIX_FUNDED_GEMMA_4_PRICING_VALID_THROUGH:"2026-12-02T00:00:00.000Z",
  };
  expect(readFundedPricingReviews({...env,...gemmaReview})).toContainEqual(expect.objectContaining({
   canonicalModelId:"@cf/google/gemma-4-26b-a4b-it",version:gemmaReview.MATRIX_FUNDED_GEMMA_4_PRICING_REVIEW_VERSION,
  }));
  expect(()=>readFundedPricingReviews({...env,MATRIX_FUNDED_WORKERS_PRICING_REVIEW_VERSION:'other'})).toThrow();
  expect(()=>readFundedPricingReviews({...env,MATRIX_FUNDED_WORKERS_PRICING_VALID_THROUGH:'2026-12-01T00:00:00.000Z'})).toThrow();
  expect(()=>readFundedPricingReviews({MATRIX_FUNDED_WORKERS_PRICING_REVIEW_VERSION:env.MATRIX_FUNDED_WORKERS_PRICING_REVIEW_VERSION})).toThrow();
  expect(()=>readFundedPricingReviews({...env,MATRIX_FUNDED_GLM_FULL_PRICING_REVIEW_VERSION:additions[1]!.version,MATRIX_FUNDED_GLM_FULL_PRICING_REVIEWED_AT:env.MATRIX_FUNDED_WORKERS_PRICING_REVIEWED_AT,MATRIX_FUNDED_GLM_FULL_PRICING_VALID_THROUGH:env.MATRIX_FUNDED_WORKERS_PRICING_VALID_THROUGH})).toThrow();
 });
 it("retains the prior Gemma tariff for settlement only",()=>{
  const canonicalModelId="@cf/google/gemma-4-26b-a4b-it";
  const pricingVersion="cloudflare-2026-10-15-gemma-4-26b";
  expect(()=>readFundedPricingReviews({
   MATRIX_FUNDED_GEMMA_4_PRICING_REVIEW_VERSION:pricingVersion,
   MATRIX_FUNDED_GEMMA_4_PRICING_REVIEWED_AT:"2026-12-01T00:00:00.000Z",
   MATRIX_FUNDED_GEMMA_4_PRICING_VALID_THROUGH:"2026-12-02T00:00:00.000Z",
  })).toThrow("Invalid funded AI pricing review version");
  expect(priceActualUsageMicrousd({ canonicalModelId,pricingVersion,
   usage:{inputTokens:1000,outputTokens:1000,cacheReadTokens:100,cacheWrite5mTokens:0,cacheWrite1hTokens:0},
  })).toBe(405);
 });
 it("fits the Cloudflare and Bedrock catalogs without extending evidence lifetime",()=>{
  const receipt={contractVersion:1,globalRevision:1,runtimeRevision:1,checkedAt:now.toISOString(),staleAfter:'2026-10-15T12:00:30.000Z',readyModelIds:['anthropic/claude-sonnet-5','@cf/zai-org/glm-5.3-flash',...additions.map(m=>m.id),deepSeekV41]};
  expect(MANAGED_WORKERS_AI_MODEL_IDS).toContain(deepSeekV41);
  expect(receipt.readyModelIds).toHaveLength(FUNDED_AI_READINESS_CATALOG.maxModels);
  expect(FundedAiRouteReadinessReceiptSchema.safeParse(receipt).success).toBe(true);
  const bedrockModelIds = Array.from({ length: FUNDED_AI_READINESS_CATALOG.maxBedrockModels }, (_, index) =>
    `anthropic/bedrock-fixture-${index + 1}`);
  const expanded = { ...receipt, readyModelIds: [...receipt.readyModelIds, ...bedrockModelIds] };
  expect(FundedAiRouteReadinessReceiptSchema.safeParse(expanded).success).toBe(true);
  expect(FundedAiRouteReadinessReceiptSchema.safeParse({
    ...expanded, readyModelIds: [...expanded.readyModelIds, "anthropic/overflow"],
  }).success).toBe(false);
  expect(FundedAiRouteReadinessReceiptSchema.safeParse({...expanded,staleAfter:'2026-10-15T12:00:31.000Z'}).success).toBe(false);
  expect(FundedAiRouteReadinessReceiptSchema.safeParse({...receipt,readyModelIds:[...receipt.readyModelIds,receipt.readyModelIds[0]]}).success).toBe(false);
 });
});
