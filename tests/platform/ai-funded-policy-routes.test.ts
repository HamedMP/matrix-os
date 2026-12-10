import { bindMatrixCreditReader } from "../../packages/gateway/src/ai-usage/credit-reader.js";
import { createAiUsageRoutes } from "../../packages/gateway/src/ai-usage/routes.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  FUNDED_AI_READINESS_CATALOG,
  FUNDED_AI_READINESS_TIMEOUTS,
  FundedAiAuthorizationResponseSchema,
  JEV_MODEL_ID,
  MANAGED_WORKERS_AI_MODEL_IDS,
  FundedAiOperatorGlobalPolicyResponseSchema,
  FundedAiOperatorRuntimePolicyResponseSchema,
  FundedAiPromotionalGrantResponseSchema,
  FundedAiFinalizationResponseSchema,
  FundedAiPolicyCheckResponseSchema,
  FundedAiRuntimeCredentialIssueResponseSchema,
  FundedAiRuntimeFundingSummaryResponseSchema,
  FundedAiRuntimeChatFundingSummaryResponseSchema,
  FundedAiRouteReadinessReceiptSchema,
  FundedAiSettlementResponseSchema,
  FundedAiStartResponseSchema,
  FundedAiUpstreamPreferenceResponseSchema,
} from "@matrix-os/contracts";
import { AiFundedPolicyError, createAiFundedPolicyRepository } from "../../packages/platform/src/ai-funded-policy-repository.js";
import {
  createAiFundedRelayRoutes,
  createAiFundedOperatorRoutes,
  createAiFundedRuntimeRoutes,
  loadAiFundedControlPlaneConfig,
} from "../../packages/platform/src/ai-funded-policy-routes.js";
import { insertContainer, insertUserMachine, type PlatformDB } from "../../packages/platform/src/db.js";
import { createApp } from "../../packages/platform/src/main.js";
import type { Orchestrator } from "../../packages/platform/src/orchestrator.js";
import {
  buildPlatformRuntimeVerificationToken,
  buildPlatformSpeechRuntimeVerificationToken,
} from "../../packages/platform/src/platform-token.js";
import { createTestPlatformDb, destroyTestPlatformDb } from "./native-platform-db-test-helper.js";
import { createFundedModelProbeService, FUNDED_PROBE_MODELS, type FundedModelProbeService } from "../../packages/platform/src/ai-funded-model-probes.js";
import { loadFundedAiRuntimeConfig } from "../../packages/gateway/src/funded-ai-credential-manager.js";
import { createFundedAiFundingSummaryClient } from "../../packages/gateway/src/funded-ai-funding-summary-client.js";
import { createFundedAiRouteReadinessClient } from "../../packages/gateway/src/funded-ai-route-readiness-client.js";
import { createFundedAiReadinessReader } from "../../packages/gateway/src/funded-ai-readiness.js";
import { createAiFundedUpstreamPreferenceRepository } from "../../packages/platform/src/ai-funded-upstream-preference.js";

const platformSecret = "platform-secret-for-tests-123456789";
const relayControlToken = "relay-control-token-for-tests-123456";
const hashSecret = "credential-hash-secret-for-tests-123";
const now = "2026-08-30T20:00:00.000Z";
const modelId = "anthropic/claude-sonnet-5";

function bearerFor(handle: string, machineId = "machine_123", runtimeSlot = "primary"): string {
  return buildPlatformRuntimeVerificationToken({ handle, machineId, runtimeSlot }, platformSecret);
}

function fundedCredentialPath(handle = "alice", runtimeSlot = "primary"): string {
  return `/internal/containers/${handle}/ai/funded-credential?runtimeSlot=${runtimeSlot}`;
}

function stubOrchestrator(): Orchestrator {
  return {
    provision: vi.fn(), start: vi.fn(), stop: vi.fn(), destroy: vi.fn(), upgrade: vi.fn(),
    rollingRestart: vi.fn(), getInfo: vi.fn(), getImage: vi.fn(), listAll: vi.fn().mockReturnValue([]),
    syncStates: vi.fn(),
  };
}

describe("funded AI policy routes", () => {
  let db: PlatformDB;

  beforeEach(async () => {
    ({ db } = await createTestPlatformDb());
    await insertUserMachine(db, {
      machineId: "machine_123", clerkUserId: "user_alice", handle: "alice", runtimeSlot: "primary",
      status: "running", imageVersion: "v1", provisionedAt: "2026-08-30T19:00:00.000Z",
      activationState: "authorized",
    });
  });

  afterEach(async () => {
    await destroyTestPlatformDb(db);
    vi.restoreAllMocks();
  });

  async function createTestApp(options: {
    promotionalGrantEnabled?: boolean;
    promotionalCreditMicrousd?: number;
    topUpEnabled?: boolean;
    routeProbes?: FundedModelProbeService;
    tokenIdFactory?: () => string;
    allowedModelIds?: string[];
    upstreamPreferences?: boolean;
    allowedModelIds?: string[];
    bedrockModelIds?: string[];
    bedrockCustomerDefault?: boolean;
    readCachedBedrock?: (modelId: string) => Promise<{
      ready: boolean;
      checkedAt: string;
      staleAfter: string;
      priceValidThrough?: string;
      bedrockRouteFingerprint?: string;
    }>;
  } = {}) {
    const upstreamPreferences = options.upstreamPreferences
      ? createAiFundedUpstreamPreferenceRepository({
          db,
          featureFlags: { configured: true, evaluate: async () => true, onFlagChange: () => vi.fn(),
            shutdown: async () => undefined },
          config: { enabled: true,
            ownerIds: [options.bedrockCustomerDefault ? "user_nima" : "user_alice", "user_hamed", "user_stefan", "user_yuhan"],
            bedrockModelIds: options.bedrockModelIds ?? [modelId], validThrough: "2026-09-30T20:00:00.000Z" },
          selectionSecret: "upstream-selection-secret-for-tests-123",
          readCachedBedrock: options.readCachedBedrock ?? vi.fn(async () => ({ ready: true, checkedAt: now,
            staleAfter: "2026-08-30T20:00:30.000Z", priceValidThrough: "2026-09-30T20:00:00.000Z", bedrockRouteFingerprint: "a".repeat(64) })),
          now: () => new Date(now), eventIdFactory: () => "event_upstream_1",
        })
      : undefined;
    const repository = createAiFundedPolicyRepository({
      db, credentialHashSecret: hashSecret, now: () => new Date(now),
      tokenIdFactory: options.tokenIdFactory ?? (() => "credential_123"), tokenSecretFactory: () => "s".repeat(43),
      issueCooldownMs: 60_000,
      verifyUpstream: upstreamPreferences?.verifyUpstream,
    });
    const allowedModelIds = options.allowedModelIds ?? [modelId];
    await repository.updateGlobalPolicy({ expectedRevision: 0, enabled: true, allowedModelIds,
      ...(options.bedrockCustomerDefault ? { defaultUpstream: "aws_bedrock" } : {}) });
    await repository.setRuntimePolicy({
      identity: { ownerId: "user_alice", machineId: "machine_123", runtimeSlot: "primary" },
      expectedRevision: 0, enabled: true, allowedModelIds, expiresAt: null,
      monthlyBudgetMicrousd: 1_000,
    });
    await repository.grantCredit({
      entryId: "grant_routes", identity: { ownerId: "user_alice", machineId: "machine_123", runtimeSlot: "primary" },
      kind: "promotional_grant", amountMicrousd: options.promotionalCreditMicrousd ?? 1_000, sourceReference: "route-fixture",
    });
    await repository.grantCredit({
      entryId: "grant_routes_addon", identity: { ownerId: "user_alice", machineId: "machine_123", runtimeSlot: "primary" },
      kind: "addon_grant", amountMicrousd: 500, sourceReference: "route-addon-fixture",
    });
    const promotionalGrant = options.promotionalGrantEnabled
      ? {
          enabled: true as const,
          campaignId: "first-launch-2026",
          amountMicrousd: 250,
          expiresAt: "2026-09-30T20:00:00.000Z",
        }
      : { enabled: false as const };
    return {
      repository,
      app: createApp({
        db,
        orchestrator: stubOrchestrator(),
        platformSecret,
        internalFundedAiRuntimeRoutes: createAiFundedRuntimeRoutes({
          db,
          platformSecret,
          repository,
          topUpEnabled: options.topUpEnabled,
          promotionalGrant,
          routeProbes: options.routeProbes,
          upstreamPreferences,
          now: () => new Date(now),
        }),
        internalFundedAiRelayRoutes: createAiFundedRelayRoutes({ relayControlToken, repository, upstreamPreferences }),
        internalFundedAiOperatorRoutes: createAiFundedOperatorRoutes({
          db,
          operatorSecret: platformSecret,
          repository,
          now: () => new Date(now),
          promotionalGrant,
        }),
      }),
      upstreamPreferences,
    };
  }

  it("hides the cohort preference unless entitled and binds the resolved upstream through authorization", async () => {
    const { app } = await createTestApp({ upstreamPreferences: true });
    await insertUserMachine(db, { machineId: "machine_bob", clerkUserId: "user_bobby", handle: "bob", runtimeSlot: "primary",
      status: "running", imageVersion: "v1", provisionedAt: "2026-08-30T19:00:00.000Z", activationState: "authorized" });
    const hidden = await app.request("/internal/containers/bob/ai/upstream-preference?runtimeSlot=primary", {
      method: "POST", headers: { authorization: `Bearer ${bearerFor("bob", "machine_bob")}`, "content-type": "application/json" },
      body: JSON.stringify({ idempotencyKey: "hidden_preference", expectedRevision: 0,
        selectedUpstream: "aws_bedrock" }),
    });
    expect(hidden.status).toBe(404);
    expect(JSON.stringify(await hidden.json())).not.toMatch(/bedrock|cloudflare|cohort|entitl/i);
    const runtimeHeaders = { authorization: `Bearer ${bearerFor("alice")}`, "content-type": "application/json" };
    const summary = await app.request("/internal/containers/alice/ai/funding-summary?runtimeSlot=primary", {
      method: "POST", headers: runtimeHeaders,
      body: JSON.stringify({ includeChatAvailability: true, includeUpstreamPreference: true }),
    });
    expect(summary.status).toBe(200);
    expect(await summary.json()).toMatchObject({ upstreamPreference: {
      selectedUpstream: "cloudflare", effectiveUpstream: "cloudflare", revision: 0,
    } });
    const updated = await app.request("/internal/containers/alice/ai/upstream-preference?runtimeSlot=primary", {
      method: "POST", headers: runtimeHeaders,
      body: JSON.stringify({ idempotencyKey: "upstream_preference_1", expectedRevision: 0,
        selectedUpstream: "aws_bedrock" }),
    });
    expect(updated.status).toBe(200);
    expect(FundedAiUpstreamPreferenceResponseSchema.parse(await updated.json()).preference).toMatchObject({
      selectedUpstream: "aws_bedrock", effectiveUpstream: "aws_bedrock", revision: 1,
    });
    const issued = FundedAiRuntimeCredentialIssueResponseSchema.parse(await (await app.request(fundedCredentialPath(), {
      method: "POST", headers: runtimeHeaders, body: "{}",
    })).json());
    const legacyCheck = await app.request("/internal/ai/funded/check", {
      method: "POST", headers: { authorization: `Bearer ${relayControlToken}`, "content-type": "application/json" },
      body: JSON.stringify({ credential: issued.credential.token, modelId }),
    });
    expect(legacyCheck.status).toBe(200);
    expect(await legacyCheck.json()).not.toHaveProperty("upstreamSelection");
    const prePinCheck = await app.request("/internal/ai/funded/check", {
      method: "POST", headers: { authorization: `Bearer ${relayControlToken}`, "content-type": "application/json" },
      body: JSON.stringify({ credential: issued.credential.token, modelId, upstreamSelectionVersion: 1 }),
    });
    expect(prePinCheck.status).toBe(200);
    const prePin = await prePinCheck.json();
    expect(prePin).toMatchObject({ upstreamSelectionVersion: 1 });
    expect(prePin).not.toHaveProperty("upstreamSelection");
    const check = await app.request("/internal/ai/funded/check", {
      method: "POST", headers: { authorization: `Bearer ${relayControlToken}`, "content-type": "application/json" },
      body: JSON.stringify({ credential: issued.credential.token, modelId, upstreamSelectionVersion: 2 }),
    });
    const negotiatedCheck = FundedAiPolicyCheckResponseSchema.parse(await check.json());
    expect(negotiatedCheck.upstreamSelectionVersion).toBe(2);
    const selection = negotiatedCheck.upstreamSelection;
    expect(selection).toMatchObject({ upstream: "aws_bedrock", preferenceRevision: 1 });
    const authorized = await app.request("/internal/ai/funded/authorize", {
      method: "POST", headers: { authorization: `Bearer ${relayControlToken}`, "content-type": "application/json" },
      body: JSON.stringify({ credential: issued.credential.token, requestId: "request_upstream_1", modelId,
        maxCostMicrousd: 100, upstream: "aws_bedrock", upstreamSelection: selection }),
    });
    expect(authorized.status).toBe(200);
    expect(FundedAiAuthorizationResponseSchema.parse(await authorized.json()).reservation.upstream).toBe("aws_bedrock");
  });

  it("uses cached Bedrock health for funding summaries without starting a live paid probe", async () => {
    const probeBedrock = vi.fn(async () => {
      throw new Error("live Bedrock probe must not run during a funding summary");
    });
    const readCached = vi.fn(async () => ({
      ready: false,
      checkedAt: now,
      staleAfter: "2026-08-30T20:00:05.000Z",
    }));
    const created = await createTestApp({
      upstreamPreferences: true,
      routeProbes: { probe: probeBedrock, readCached },
    });
    await created.upstreamPreferences!.setPreference({
      ownerId: "user_alice",
      actorOwnerId: "user_alice",
      idempotencyKey: "cached_summary_health",
      expectedRevision: 0,
      selectedUpstream: "aws_bedrock",
    });

    const response = await created.app.request(
      "/internal/containers/alice/ai/funding-summary?runtimeSlot=primary",
      {
        method: "POST",
        headers: { authorization: `Bearer ${bearerFor("alice")}`, "content-type": "application/json" },
        body: JSON.stringify({ includeChatAvailability: true, includeUpstreamPreference: true }),
      },
    );

    expect(response.status).toBe(200);
    expect(FundedAiRuntimeChatFundingSummaryResponseSchema.parse(await response.json()).upstreamPreference)
      .toMatchObject({ selectedUpstream: "aws_bedrock", effectiveUpstream: "cloudflare", revision: 1 });
    expect(readCached).toHaveBeenCalledExactlyOnceWith(modelId, expect.objectContaining({
      upstream: "aws_bedrock",
      signal: expect.any(AbortSignal),
      deadlineAtMs: expect.any(Number),
    }));
    expect(probeBedrock).not.toHaveBeenCalled();
  });

  it("uses bounded cached Bedrock health for preference writes and relay policy checks", async () => {
    const probeBedrock = vi.fn(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
      return { ready: true, checkedAt: now, staleAfter: "2026-08-30T20:00:30.000Z",
        priceValidThrough: "2026-09-30T20:00:00.000Z", bedrockRouteFingerprint: "a".repeat(64) };
    });
    const readCachedBedrock = vi.fn(async () => ({ ready: true, checkedAt: now,
      staleAfter: "2026-08-30T20:00:30.000Z", priceValidThrough: "2026-09-30T20:00:00.000Z", bedrockRouteFingerprint: "a".repeat(64) }));
    const created = await createTestApp({ upstreamPreferences: true, readCachedBedrock,
      routeProbes: { probe: probeBedrock, readCached: readCachedBedrock } });
    const runtimeHeaders = { authorization: `Bearer ${bearerFor("alice")}`, "content-type": "application/json" };

    const updated = await created.app.request("/internal/containers/alice/ai/upstream-preference?runtimeSlot=primary", {
      method: "POST", headers: runtimeHeaders,
      body: JSON.stringify({ idempotencyKey: "cached_short_paths", expectedRevision: 0,
        selectedUpstream: "aws_bedrock" }),
    });
    expect(updated.status).toBe(200);
    expect(FundedAiUpstreamPreferenceResponseSchema.parse(await updated.json()).preference)
      .toMatchObject({ selectedUpstream: "aws_bedrock", effectiveUpstream: "aws_bedrock" });

    const issued = FundedAiRuntimeCredentialIssueResponseSchema.parse(await (await created.app.request(fundedCredentialPath(), {
      method: "POST", headers: runtimeHeaders, body: "{}",
    })).json());
    const check = await created.app.request("/internal/ai/funded/check", {
      method: "POST", headers: { authorization: `Bearer ${relayControlToken}`, "content-type": "application/json" },
      body: JSON.stringify({ credential: issued.credential.token, modelId, upstreamSelectionVersion: 2 }),
    });
    expect(check.status).toBe(200);
    expect(FundedAiPolicyCheckResponseSchema.parse(await check.json()).upstreamSelection)
      .toMatchObject({ upstream: "aws_bedrock" });
    expect(readCachedBedrock).toHaveBeenCalledTimes(2);
    expect(probeBedrock).not.toHaveBeenCalled();
  });

  it("returns a model receipt only for healthy eligible models without claiming promotion credit", async () => {
    const probe = vi.fn(async (model: string) => ({
      ready: model === modelId, checkedAt: now,
      staleAfter: "2026-08-30T20:00:30.000Z",
    }));
    const { app, repository } = await createTestApp({ promotionalGrantEnabled: true, routeProbes: { probe } });
    const identity = { ownerId: "user_alice", machineId: "machine_123", runtimeSlot: "primary" };
    const before = await repository.getCheckoutFundingSummary(identity, Date.now() + 6_000);
    const response = await app.request("/internal/containers/alice/ai/route-readiness?runtimeSlot=primary", {
      method: "POST", headers: { authorization: `Bearer ${bearerFor("alice")}`, "content-type": "application/json" }, body: "{}",
    });
    expect(response.status).toBe(200);
    expect(FundedAiRouteReadinessReceiptSchema.parse(await response.json()).readyModelIds).toEqual([modelId]);
    expect(probe).toHaveBeenCalledExactlyOnceWith(modelId, expect.objectContaining({
      signal: expect.any(AbortSignal), deadlineAtMs: expect.any(Number),
    }));
    const after = await repository.getCheckoutFundingSummary(identity, Date.now() + 6_000);
    expect(after.funding.creditBalanceMicrousd).toBe(before.funding.creditBalanceMicrousd);
  });

  it("probes a configured custom model through the owner's resolved Bedrock upstream", async () => {
    const customModel = "anthropic/claude-opus-5";
    const probe = vi.fn(async () => ({ ready: true, checkedAt: now,
      staleAfter: "2026-08-30T20:00:30.000Z", priceValidThrough: "2026-09-30T20:00:00.000Z", bedrockRouteFingerprint: "a".repeat(64) }));
    const created = await createTestApp({
      upstreamPreferences: true,
      allowedModelIds: [customModel],
      bedrockModelIds: [customModel],
      routeProbes: { probe },
    });
    await created.upstreamPreferences!.setPreference({
      ownerId: "user_alice",
      actorOwnerId: "user_alice",
      idempotencyKey: "custom_bedrock_readiness",
      expectedRevision: 0,
      selectedUpstream: "aws_bedrock",
    });
    const legacy = await created.app.request("/internal/containers/alice/ai/route-readiness?runtimeSlot=primary", {
      method: "POST",
      headers: { authorization: `Bearer ${bearerFor("alice")}`, "content-type": "application/json",
        [FUNDED_AI_READINESS_CATALOG.header]: FUNDED_AI_READINESS_CATALOG.version },
      body: "{}",
    });
    expect(FundedAiRouteReadinessReceiptSchema.parse(await legacy.json()).readyModelIds).toEqual([]);
    expect(probe).not.toHaveBeenCalled();
    const response = await created.app.request("/internal/containers/alice/ai/route-readiness?runtimeSlot=primary", {
      method: "POST",
      headers: { authorization: `Bearer ${bearerFor("alice")}`, "content-type": "application/json",
        [FUNDED_AI_READINESS_CATALOG.header]: FUNDED_AI_READINESS_CATALOG.version,
        [FUNDED_AI_READINESS_CATALOG.bedrockHeader]: FUNDED_AI_READINESS_CATALOG.bedrockVersion },
      body: "{}",
    });
    expect(response.status).toBe(200);
    expect(FundedAiRouteReadinessReceiptSchema.parse(await response.json()).readyModelIds).toEqual([customModel]);
    expect(probe).toHaveBeenCalledExactlyOnceWith(customModel, expect.objectContaining({
      upstream: "aws_bedrock",
      signal: expect.any(AbortSignal),
      deadlineAtMs: expect.any(Number),
    }));
  });

  it("returns the full Cloudflare catalog and a healthy entitled custom Bedrock model", async () => {
    const customModel = "anthropic/claude-opus-5";
    const staticModels = FUNDED_PROBE_MODELS;
    const probe = vi.fn(async () => ({ ready: true, checkedAt: now,
      staleAfter: "2026-08-30T20:00:30.000Z", priceValidThrough: "2026-09-30T20:00:00.000Z", bedrockRouteFingerprint: "a".repeat(64) }));
    const created = await createTestApp({
      upstreamPreferences: true,
      allowedModelIds: [...staticModels, customModel],
      bedrockModelIds: [customModel],
      routeProbes: { probe },
    });
    await created.upstreamPreferences!.setPreference({
      ownerId: "user_alice", actorOwnerId: "user_alice", idempotencyKey: "all_healthy_routes",
      expectedRevision: 0, selectedUpstream: "aws_bedrock",
    });

    const response = await created.app.request("/internal/containers/alice/ai/route-readiness?runtimeSlot=primary", {
      method: "POST",
      headers: { authorization: `Bearer ${bearerFor("alice")}`, "content-type": "application/json",
        [FUNDED_AI_READINESS_CATALOG.header]: FUNDED_AI_READINESS_CATALOG.version,
        [FUNDED_AI_READINESS_CATALOG.bedrockHeader]: FUNDED_AI_READINESS_CATALOG.bedrockVersion },
      body: "{}",
    });

    expect(response.status).toBe(200);
    expect(FundedAiRouteReadinessReceiptSchema.parse(await response.json()).readyModelIds)
      .toEqual([...staticModels, customModel]);
  });

  it("prefers only verified Bedrock routes for a negotiated customer-default receipt", async () => {
    const customModel = "bedrock/amazon.nova-pro-v1:0";
    const probe = vi.fn(async () => ({ ready: true, checkedAt: now,
      staleAfter: "2026-08-30T20:00:30.000Z", priceValidThrough: "2026-09-30T20:00:00.000Z",
      bedrockRouteFingerprint: "a".repeat(64) }));
    const created = await createTestApp({ upstreamPreferences: true, bedrockCustomerDefault: true,
      allowedModelIds: [modelId, customModel], bedrockModelIds: [customModel], routeProbes: { probe } });
    const read = async (negotiated: boolean) => {
      const response = await created.app.request("/internal/containers/alice/ai/route-readiness?runtimeSlot=primary", {
        method: "POST",
        headers: { authorization: `Bearer ${bearerFor("alice")}`, "content-type": "application/json",
          [FUNDED_AI_READINESS_CATALOG.header]: FUNDED_AI_READINESS_CATALOG.version,
          [FUNDED_AI_READINESS_CATALOG.bedrockHeader]: FUNDED_AI_READINESS_CATALOG.bedrockVersion,
          ...(negotiated ? { [FUNDED_AI_READINESS_CATALOG.bedrockRoutingHeader]: FUNDED_AI_READINESS_CATALOG.bedrockRoutingVersion } : {}) },
        body: "{}",
      });
      expect(response.status).toBe(200);
      return FundedAiRouteReadinessReceiptSchema.parse(await response.json());
    };
    expect(await read(true)).toMatchObject({ readyModelIds: [customModel], bedrockReadyModelIds: [customModel] });
    const legacy = await read(false);
    expect(legacy.bedrockReadyModelIds).toBeUndefined();
    expect(legacy.readyModelIds).toEqual([modelId]);
    await expect(created.upstreamPreferences!.getPreferenceView("user_alice")).resolves.toBeNull();
  });

  it("requires a fresh inherited Bedrock selection after an operator changes the default", async () => {
    const { app, repository } = await createTestApp({ upstreamPreferences: true, bedrockCustomerDefault: true });
    const runtimeHeaders = { authorization: `Bearer ${bearerFor("alice")}`, "content-type": "application/json" };
    const issued = FundedAiRuntimeCredentialIssueResponseSchema.parse(await (await app.request(fundedCredentialPath(), {
      method: "POST", headers: runtimeHeaders, body: "{}",
    })).json());
    const relayRequest = (operation: "check" | "authorize", body: object) => app.request(`/internal/ai/funded/${operation}`, {
      method: "POST",
      headers: { authorization: `Bearer ${relayControlToken}`, "content-type": "application/json" },
      body: JSON.stringify({ credential: issued.credential.token, modelId, ...body }),
    });
    const selection = async () => FundedAiPolicyCheckResponseSchema.parse(
      await (await relayRequest("check", { upstreamSelectionVersion: 2 })).json(),
    ).upstreamSelection;
    const authorize = (upstreamSelection: Awaited<ReturnType<typeof selection>>, requestId: string) =>
      relayRequest("authorize", { requestId, maxCostMicrousd: 100, upstream: "aws_bedrock", upstreamSelection });

    const superseded = await selection();
    expect(superseded).toMatchObject({ upstream: "aws_bedrock", preferenceRevision: 0 });
    for (const [expectedRevision, defaultUpstream] of [[1, "cloudflare"], [2, "aws_bedrock"]] as const) {
      await repository.updateGlobalPolicy({ expectedRevision, defaultUpstream, enabled: true, allowedModelIds: [modelId] });
    }
    const denied = await authorize(superseded, "request_inherited_stale");
    expect(denied.status).toBe(403);
    expect(await denied.json()).toMatchObject({ error: { code: "access_disabled" } });
    const fresh = await authorize(await selection(), "request_inherited_fresh");
    expect(fresh.status).toBe(200);
    expect(FundedAiAuthorizationResponseSchema.parse(await fresh.json()).reservation.upstream).toBe("aws_bedrock");
  });

  it("preserves Cloudflare readiness for Sonnet when the owner prefers Bedrock", async () => {
    const probe = vi.fn(async (_model: string, call?: { upstream?: "aws_bedrock" }) => ({
      ready: call?.upstream !== "aws_bedrock",
      checkedAt: now,
      staleAfter: "2026-08-30T20:00:30.000Z",
      ...(call?.upstream === "aws_bedrock" ? {} : { priceValidThrough: "2026-09-30T20:00:00.000Z", bedrockRouteFingerprint: "a".repeat(64) }),
    }));
    const created = await createTestApp({ upstreamPreferences: true, routeProbes: { probe } });
    await created.upstreamPreferences!.setPreference({
      ownerId: "user_alice",
      actorOwnerId: "user_alice",
      idempotencyKey: "unhealthy_bedrock_fallback",
      expectedRevision: 0,
      selectedUpstream: "aws_bedrock",
    });
    const response = await created.app.request("/internal/containers/alice/ai/route-readiness?runtimeSlot=primary", {
      method: "POST",
      headers: { authorization: `Bearer ${bearerFor("alice")}`, "content-type": "application/json" },
      body: "{}",
    });
    expect(response.status).toBe(200);
    expect(FundedAiRouteReadinessReceiptSchema.parse(await response.json()).readyModelIds).toEqual([modelId]);
    expect(probe).toHaveBeenCalledExactlyOnceWith(modelId,
      expect.not.objectContaining({ upstream: "aws_bedrock" }));
  });

  it("does not report Sonnet ready from Bedrock when its Cloudflare request path is unavailable", async () => {
    const probe = vi.fn(async (_model: string, call?: { upstream?: "aws_bedrock" }) => ({
      ready: call?.upstream === "aws_bedrock",
      checkedAt: now,
      staleAfter: "2026-08-30T20:00:30.000Z",
      priceValidThrough: "2026-09-30T20:00:00.000Z", bedrockRouteFingerprint: "a".repeat(64),
    }));
    const created = await createTestApp({ upstreamPreferences: true, routeProbes: { probe } });
    await created.upstreamPreferences!.setPreference({
      ownerId: "user_alice", actorOwnerId: "user_alice", idempotencyKey: "sonnet_path_truth",
      expectedRevision: 0, selectedUpstream: "aws_bedrock",
    });

    const response = await created.app.request("/internal/containers/alice/ai/route-readiness?runtimeSlot=primary", {
      method: "POST",
      headers: { authorization: `Bearer ${bearerFor("alice")}`, "content-type": "application/json" },
      body: "{}",
    });

    expect(response.status).toBe(200);
    expect(FundedAiRouteReadinessReceiptSchema.parse(await response.json()).readyModelIds).toEqual([]);
    expect(probe).toHaveBeenCalledExactlyOnceWith(modelId, expect.not.objectContaining({ upstream: "aws_bedrock" }));
  });

  it.each(["disabled", "exhausted"])("rechecks %s owner policy while sharing older priced provider health", async (state) => {
    let providerClock = new Date(Date.parse(now) - 60_000);
    const fetchFn = vi.fn<typeof fetch>().mockImplementation(async () => Response.json({
      ready: true, priceValidThrough: "2026-08-31T20:00:00.000Z",
    }));
    const probes = createFundedModelProbeService({ db, relayBaseUrl: "https://relay.example.test",
      relayControlToken, dailyLimit: 2, minuteLimit: 2, fetchFn, now: () => providerClock });
    const health = await probes.probe(modelId);
    expect(health.ready).toBe(true);
    providerClock = new Date(now);
    const { app, repository } = await createTestApp({ routeProbes: probes });
    const reads = vi.spyOn(repository, "getCheckoutFundingSummary");
    const request = () => app.request("/internal/containers/alice/ai/route-readiness?runtimeSlot=primary", {
      method: "POST", headers: { authorization: `Bearer ${bearerFor("alice")}`, "content-type": "application/json" }, body: "{}",
    });
    const first = FundedAiRouteReadinessReceiptSchema.parse(await (await request()).json());
    expect(first).toMatchObject({ checkedAt: now, staleAfter: "2026-08-30T20:00:30.000Z", readyModelIds: [modelId] });
    expect(health.checkedAt).toBe("2026-08-30T19:59:00.000Z");
    await repository.setRuntimePolicy({ identity: { ownerId: "user_alice", machineId: "machine_123", runtimeSlot: "primary" },
      expectedRevision: 1, enabled: state !== "disabled", allowedModelIds: [modelId], expiresAt: null,
      monthlyBudgetMicrousd: state === "exhausted" ? 0 : 1_000 });
    expect(FundedAiRouteReadinessReceiptSchema.parse(await (await request()).json()).readyModelIds).toEqual([]);
    expect(reads).toHaveBeenCalledTimes(4);
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(await probes.probe(modelId)).toEqual(health);
  });

  it("wires an exact runtime token through Platform receipt to Gateway readiness", async () => {
    const probe = vi.fn(async () => ({ ready: true, checkedAt: now, staleAfter: "2026-08-30T20:00:30.000Z" }));
    const { app } = await createTestApp({ routeProbes: { probe } });
    const config = loadFundedAiRuntimeConfig({ MATRIX_FUNDED_AI_ENABLED: "true",
      MATRIX_FUNDED_AI_RELAY_URL: "https://relay.example.test", PLATFORM_INTERNAL_URL: "https://platform.example.test",
      MATRIX_FUNDED_AI_RUNTIME_TOKEN: bearerFor("alice"), MATRIX_HANDLE: "alice",
      MATRIX_CLERK_USER_ID: "user_alice", MATRIX_MACHINE_ID: "machine_123", MATRIX_RUNTIME_SLOT: "primary" })!;
    const fetchFn = ((url: string, init?: RequestInit) => app.request(url, init)) as typeof fetch;
    const reader = createFundedAiReadinessReader({
      summary: createFundedAiFundingSummaryClient(config, { fetchFn }),
      routes: createFundedAiRouteReadinessClient(config, fetchFn),
      now: () => new Date(now),
    });
    expect(await reader.read()).toMatchObject({ readiness: { state: "ready" }, allowedModelIds: ["claude-sonnet-5"] });
    expect(probe).toHaveBeenCalledExactlyOnceWith(modelId, expect.objectContaining({
      signal: expect.any(AbortSignal), deadlineAtMs: expect.any(Number),
    }));
  });

  it("keeps incumbent readiness compatible and only probes the expanded catalog for a capable Gateway", async () => {
    const deepSeek = "@cf/deepseek-ai/deepseek-v4.1-flash-1017";
    const allModels = [...MANAGED_WORKERS_AI_MODEL_IDS, modelId];
    const incumbentModels = allModels.filter(id => id !== deepSeek);
    expect(incumbentModels).toHaveLength(10);
    const probe = vi.fn(async (_id: string) => ({ ready: true, checkedAt: now, staleAfter: "2026-08-30T20:00:30.000Z" }));
    const { app } = await createTestApp({ routeProbes: { probe }, allowedModelIds: allModels });
    const config = loadFundedAiRuntimeConfig({ MATRIX_FUNDED_AI_ENABLED: "true",
      MATRIX_FUNDED_AI_RELAY_URL: "https://relay.example.test", PLATFORM_INTERNAL_URL: "https://platform.example.test",
      MATRIX_FUNDED_AI_RUNTIME_TOKEN: bearerFor("alice"), MATRIX_HANDLE: "alice",
      MATRIX_CLERK_USER_ID: "user_alice", MATRIX_MACHINE_ID: "machine_123", MATRIX_RUNTIME_SLOT: "primary" })!;
    const fetchFn = ((url: string, init?: RequestInit) => app.request(url, init)) as typeof fetch;
    const oldRequest = (headers: Record<string, string> = {}) => fetchFn(config.routeReadinessUrl, {
      method: "POST",
      headers: { authorization: `Bearer ${bearerFor("alice")}`, "content-type": "application/json", ...headers },
      body: "{}",
    });

    for (const headers of [{}, { "x-matrix-funded-readiness-catalog-version": "unsupported" }]) {
      probe.mockClear();
      const response = await oldRequest(headers);
      expect(response.status).toBe(200);
      expect(FundedAiRouteReadinessReceiptSchema.parse(await response.json()).readyModelIds).toEqual(incumbentModels);
      expect(probe.mock.calls.map(([id]) => id)).toEqual(incumbentModels);
    }

    probe.mockClear();
    const client = createFundedAiRouteReadinessClient(config, fetchFn);
    expect((await client.getRouteReadiness()).readyModelIds).toEqual(allModels);
    expect(probe.mock.calls.map(([id]) => id)).toEqual(allModels);
  });

  it("fails closed after an asynchronous probe when owner policy is revoked", async () => {
    const probe = vi.fn(async () => {
      await repository.setRuntimePolicy({
        identity: { ownerId: "user_alice", machineId: "machine_123", runtimeSlot: "primary" },
        expectedRevision: 1, enabled: false, allowedModelIds: [], expiresAt: null,
        monthlyBudgetMicrousd: 1_000,
      });
      return { ready: true, checkedAt: now, staleAfter: "2026-08-30T20:00:30.000Z" };
    });
    const created = await createTestApp({ routeProbes: { probe } });
    const repository = created.repository;
    const response = await created.app.request("/internal/containers/alice/ai/route-readiness?runtimeSlot=primary", {
      method: "POST", headers: { authorization: `Bearer ${bearerFor("alice")}`, "content-type": "application/json" }, body: "{}",
    });
    expect(response.status).toBe(200);
    expect(FundedAiRouteReadinessReceiptSchema.parse(await response.json()).readyModelIds).toEqual([]);
  });

  it("requires exact runtime authentication before any model probe", async () => {
    const probe = vi.fn(async () => ({ ready: true, checkedAt: now, staleAfter: "2026-08-30T20:00:30.000Z" }));
    const { app } = await createTestApp({ routeProbes: { probe } });
    const response = await app.request("/internal/containers/alice/ai/route-readiness?runtimeSlot=primary", {
      method: "POST", headers: { authorization: "Bearer wrong", "content-type": "application/json" }, body: "{}",
    });
    expect(response.status).toBe(401);
    expect(probe).not.toHaveBeenCalled();
  });

  it("bounds a stalled no-grant funding read and never starts a late paid probe", async () => {
    const probe = vi.fn(async () => ({ ready: true, checkedAt: now, staleAfter: "2026-08-30T20:00:30.000Z" }));
    const { app, repository } = await createTestApp({ routeProbes: { probe } });
    vi.spyOn(repository, "getCheckoutFundingSummary").mockImplementation(() => new Promise(() => undefined));
    const response = await app.request("/internal/containers/alice/ai/route-readiness?runtimeSlot=primary", {
      method: "POST", headers: { authorization: `Bearer ${bearerFor("alice")}`, "content-type": "application/json" }, body: "{}",
    });
    expect(response.status).toBe(503);
    expect(probe).not.toHaveBeenCalled();
  }, FUNDED_AI_READINESS_TIMEOUTS.platformRouteMs + 5_000);

  it("normalizes relay control token transport whitespace without changing identity or hash secrets", () => {
    expect(loadAiFundedControlPlaneConfig({
      MATRIX_FUNDED_AI_CONTROL_PLANE_ENABLED: "true",
      PLATFORM_SECRET: `${platformSecret}\n`,
      AI_RELAY_CONTROL_TOKEN: ` ${relayControlToken}\r\n`,
      AI_FUNDED_CREDENTIAL_HASH_SECRET: `${hashSecret}\n`,
    })).toMatchObject({
      enabled: true,
      relayControlToken,
      platformSecret: `${platformSecret}\n`,
      credentialHashSecret: `${hashSecret}\n`,
    });
  });

  it("mounts funded AI control routes before personal session routing", async () => {
    const { app } = await createTestApp();
    const origin = "https://app.matrix-os.com";
    const host = "app.matrix-os.com";

    const operator = await app.request(`${origin}/api/operator/ai/funded/global-policy`, {
      headers: { authorization: `Bearer ${platformSecret}`, host },
    });
    expect(operator.status).toBe(200);

    const runtime = await app.request(`${origin}${fundedCredentialPath()}`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${bearerFor("alice")}`,
        "content-type": "application/json",
        host,
      },
      body: "{}",
    });
    expect(runtime.status).toBe(200);

    const relay = await app.request(`${origin}/internal/ai/funded/authorize`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${relayControlToken}`,
        "content-type": "application/json",
        host,
      },
      body: "{}",
    });
    expect(relay.status).toBe(400);
  });

  it("validates relay token length and separation after whitespace normalization", () => {
    for (const token of [" ".repeat(32), ` short${" ".repeat(32)}`, ` ${platformSecret}\n`]) {
      expect(() => loadAiFundedControlPlaneConfig({
        MATRIX_FUNDED_AI_CONTROL_PLANE_ENABLED: "true",
        PLATFORM_SECRET: platformSecret,
        AI_RELAY_CONTROL_TOKEN: token,
        AI_FUNDED_CREDENTIAL_HASH_SECRET: hashSecret,
      })).toThrow(/misconfigured/i);
    }
  });

  it("fails closed unless dedicated, distinct secrets are configured", () => {
    expect(loadAiFundedControlPlaneConfig({})).toEqual({ enabled: false });
    expect(() => loadAiFundedControlPlaneConfig({
      MATRIX_FUNDED_AI_CONTROL_PLANE_ENABLED: "true",
      PLATFORM_SECRET: platformSecret,
      AI_RELAY_CONTROL_TOKEN: platformSecret,
      AI_FUNDED_CREDENTIAL_HASH_SECRET: hashSecret,
    })).toThrow(/misconfigured/i);
    expect(loadAiFundedControlPlaneConfig({
      MATRIX_FUNDED_AI_CONTROL_PLANE_ENABLED: "true",
      PLATFORM_SECRET: platformSecret,
      AI_RELAY_CONTROL_TOKEN: relayControlToken,
      AI_FUNDED_CREDENTIAL_HASH_SECRET: hashSecret,
    })).toMatchObject({ enabled: true, credentialTtlMs: 900_000, promotionalGrant: { enabled: false } });
    expect(loadAiFundedControlPlaneConfig({
      MATRIX_FUNDED_AI_CONTROL_PLANE_ENABLED: "true",
      PLATFORM_SECRET: platformSecret,
      AI_RELAY_CONTROL_TOKEN: relayControlToken,
      AI_FUNDED_CREDENTIAL_HASH_SECRET: hashSecret,
      AI_FUNDED_PROMOTIONAL_GRANT_ENABLED: "true",
      AI_FUNDED_PROMOTIONAL_GRANT_CAMPAIGN_ID: "first-launch-2026",
      AI_FUNDED_PROMOTIONAL_GRANT_MICROUSD: "250000",
      AI_FUNDED_PROMOTIONAL_GRANT_EXPIRES_AT: "2026-09-30T20:00:00.000Z",
    })).toMatchObject({
      enabled: true,
      promotionalGrant: {
        enabled: true,
        campaignId: "first-launch-2026",
        amountMicrousd: 250_000,
        expiresAt: "2026-09-30T20:00:00.000Z",
      },
    });
    expect(() => loadAiFundedControlPlaneConfig({
      MATRIX_FUNDED_AI_CONTROL_PLANE_ENABLED: "true",
      PLATFORM_SECRET: platformSecret,
      AI_RELAY_CONTROL_TOKEN: relayControlToken,
      AI_FUNDED_CREDENTIAL_HASH_SECRET: hashSecret,
      AI_FUNDED_PROMOTIONAL_GRANT_ENABLED: "true",
      AI_FUNDED_PROMOTIONAL_GRANT_MICROUSD: "250000",
    })).toThrow(/misconfigured/i);
    expect(() => createAiFundedRelayRoutes({
      relayControlToken,
      repository: undefined as never,
    })).toThrow(/dependencies/i);
  });

  it("stores and audits the operator default while keeping the legacy global policy response compatible", async () => {
    const { app } = await createTestApp();
    const path = "/api/operator/ai/funded/global-policy";
    const headers = { authorization: `Bearer ${platformSecret}`, "content-type": "application/json" };
    const read = async (withDefault = false) => (await app.request(
      withDefault ? `${path}?includeDefaultUpstream=1` : path, { headers },
    )).json();
    const update = (expectedRevision: number, defaultUpstream?: string) => app.request(path, {
      method: "PUT", headers,
      body: JSON.stringify({ expectedRevision, enabled: true, allowedModelIds: [modelId], defaultUpstream }),
    });
    expect((await read(true)).policy.defaultUpstream).toBe("cloudflare");
    expect((await read()).policy).not.toHaveProperty("defaultUpstream");
    expect((await update(1, "other")).status).toBe(400);
    const changed = await update(1, "aws_bedrock");
    expect(changed.status).toBe(200);
    expect((await changed.json()).policy).toMatchObject({ revision: 2, defaultUpstream: "aws_bedrock" });
    expect((await update(1, "cloudflare")).status).toBe(409);
    expect((await (await update(2)).json()).policy).not.toHaveProperty("defaultUpstream");
    expect((await read(true)).policy).toMatchObject({ revision: 3, defaultUpstream: "aws_bedrock" });
    expect(await db.executor.selectFrom("ai_funded_global_upstream_audit").selectAll().execute())
      .toEqual([{ revision: 2, previous_upstream: "cloudflare", selected_upstream: "aws_bedrock", created_at: now }]);
  });

  it("authenticates bounded operator policy changes and derives exact runtime identity", async () => {
    const { app, repository } = await createTestApp();
    const headers = { authorization: `Bearer ${platformSecret}`, "content-type": "application/json" };
    const currentGlobal = await app.request("/api/operator/ai/funded/global-policy", {
      headers: { authorization: `Bearer ${platformSecret}` },
    });
    expect(FundedAiOperatorGlobalPolicyResponseSchema.parse(await currentGlobal.json()))
      .toMatchObject({ policy: { revision: 1 } });
    const currentRuntime = await app.request("/api/operator/ai/funded/runtimes/alice/policy", {
      headers: { authorization: `Bearer ${platformSecret}` },
    });
    const currentRuntimeBody = FundedAiOperatorRuntimePolicyResponseSchema.parse(await currentRuntime.json());
    expect(currentRuntimeBody).toMatchObject({ policy: { revision: 1, monthlyBudgetMicrousd: 1_000 } });
    expect(JSON.stringify(currentRuntimeBody)).not.toMatch(/user_alice|machine_123|primary/i);
    expect((await app.request("/api/operator/ai/funded/global-policy", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ expectedRevision: 1, enabled: true, allowedModelIds: [modelId] }),
    })).status).toBe(401);

    const global = await app.request("/api/operator/ai/funded/global-policy", {
      method: "PUT",
      headers,
      body: JSON.stringify({ expectedRevision: 1, enabled: true, allowedModelIds: [modelId] }),
    });
    expect(global.status).toBe(200);
    expect(FundedAiOperatorGlobalPolicyResponseSchema.parse(await global.json()))
      .toMatchObject({ policy: { enabled: true, revision: 2, allowedModelIds: [modelId] } });

    const runtime = await app.request("/api/operator/ai/funded/runtimes/alice/policy", {
      method: "PUT",
      headers,
      body: JSON.stringify({
        expectedRevision: 1,
        enabled: true,
        allowedModelIds: [modelId],
        monthlyBudgetMicrousd: 2_000,
        expiresAt: "2026-09-30T20:00:00.000Z",
      }),
    });
    expect(runtime.status).toBe(200);
    const runtimeBody = FundedAiOperatorRuntimePolicyResponseSchema.parse(await runtime.json());
    expect(runtimeBody).toMatchObject({
      policy: { enabled: true, revision: 2, monthlyBudgetMicrousd: 2_000 },
    });
    expect(JSON.stringify(runtimeBody)).not.toMatch(/user_alice|machine_123|primary/i);

    const spoof = await app.request("/api/operator/ai/funded/runtimes/alice/policy", {
      method: "PUT",
      headers,
      body: JSON.stringify({
        expectedRevision: 2,
        enabled: true,
        allowedModelIds: [modelId],
        monthlyBudgetMicrousd: 2_000,
        expiresAt: null,
        ownerId: "user_other",
      }),
    });
    expect(spoof.status).toBe(400);
    const stale = await app.request("/api/operator/ai/funded/runtimes/alice/policy", {
      method: "PUT",
      headers,
      body: JSON.stringify({
        expectedRevision: 1,
        enabled: false,
        allowedModelIds: [],
        monthlyBudgetMicrousd: 0,
        expiresAt: null,
      }),
    });
    expect(stale.status).toBe(409);

    const oversized = await app.request("/api/operator/ai/funded/global-policy", {
      method: "PUT",
      headers,
      body: JSON.stringify({ padding: "x".repeat(5_000) }),
    });
    expect(oversized.status).toBe(413);
    const invalidQuery = await app.request("/api/operator/ai/funded/global-policy?ownerId=user_alice", {
      headers: { authorization: `Bearer ${platformSecret}` },
    });
    expect(invalidQuery.status).toBe(400);

    const unavailableApp = createApp({
      db,
      orchestrator: stubOrchestrator(),
      platformSecret,
      internalFundedAiOperatorRoutes: createAiFundedOperatorRoutes({
        db,
        operatorSecret: platformSecret,
        repository: {
          ...repository,
          updateGlobalPolicy: vi.fn(async () => {
            throw new Error("postgresql://secret@db.internal");
          }),
        },
        promotionalGrant: { enabled: false },
      }),
    });
    const unavailable = await unavailableApp.request("/api/operator/ai/funded/global-policy", {
      method: "PUT",
      headers,
      body: JSON.stringify({ expectedRevision: 2, enabled: false, allowedModelIds: [] }),
    });
    expect(unavailable.status).toBe(503);
    expect(JSON.stringify(await unavailable.json())).toBe(
      JSON.stringify({ error: { code: "unavailable", message: "Service unavailable" } }),
    );
  });

  it("defaults enabled starter credit to five dollars and accepts a ten dollar override", () => {
    const env = {
      MATRIX_FUNDED_AI_CONTROL_PLANE_ENABLED: "true", PLATFORM_SECRET: platformSecret,
      AI_RELAY_CONTROL_TOKEN: relayControlToken, AI_FUNDED_CREDENTIAL_HASH_SECRET: hashSecret,
      AI_FUNDED_PROMOTIONAL_GRANT_ENABLED: "true",
      AI_FUNDED_PROMOTIONAL_GRANT_CAMPAIGN_ID: "starter-2026",
      AI_FUNDED_PROMOTIONAL_GRANT_EXPIRES_AT: "2026-09-30T20:00:00.000Z",
    };
    expect(loadAiFundedControlPlaneConfig(env)).toMatchObject({ promotionalGrant: { amountMicrousd: 5_000_000 } });
    expect(loadAiFundedControlPlaneConfig({ ...env, AI_FUNDED_PROMOTIONAL_GRANT_MICROUSD: "10000000" }))
      .toMatchObject({ promotionalGrant: { amountMicrousd: 10_000_000 } });
  });

  it("creates one configured promotional grant per campaign/owner and stays disabled by default", async () => {
    const enabled = await createTestApp({ promotionalGrantEnabled: true });
    const disabledApp = createApp({
      db,
      orchestrator: stubOrchestrator(),
      platformSecret,
      internalFundedAiOperatorRoutes: createAiFundedOperatorRoutes({
        db,
        operatorSecret: platformSecret,
        repository: enabled.repository,
        now: () => new Date(now),
        promotionalGrant: { enabled: false },
      }),
    });
    const headers = { authorization: `Bearer ${platformSecret}`, "content-type": "application/json" };
    expect((await disabledApp.request("/api/operator/ai/funded/runtimes/alice/promotional-grant", {
      method: "POST",
      headers,
      body: "{}",
    })).status).toBe(403);

    const { app } = enabled;
    const first = await app.request("/api/operator/ai/funded/runtimes/alice/promotional-grant", {
      method: "POST",
      headers,
      body: "{}",
    });
    expect(first.status).toBe(200);
    const firstBody = FundedAiPromotionalGrantResponseSchema.parse(await first.json());
    expect(firstBody).toMatchObject({
      grant: {
        kind: "promotional",
        amountMicrousd: 250,
        expiresAt: "2026-09-30T20:00:00.000Z",
        status: "active",
      },
    });
    expect(JSON.stringify(firstBody)).not.toMatch(/user_alice|machine_123|primary|campaign|entry/i);
    const replay = await app.request("/api/operator/ai/funded/runtimes/alice/promotional-grant", {
      method: "POST",
      headers,
      body: "{}",
    });
    expect(await replay.json()).toEqual(firstBody);
    await insertUserMachine(db, {
      machineId: "machine_second", clerkUserId: "user_alice", handle: "alice-second", runtimeSlot: "preview",
      status: "running", imageVersion: "v1", provisionedAt: "2026-08-30T19:00:00.000Z",
      activationState: "authorized",
    });
    await enabled.repository.setRuntimePolicy({
      identity: { ownerId: "user_alice", machineId: "machine_second", runtimeSlot: "preview" },
      expectedRevision: 0, enabled: true, allowedModelIds: [modelId], expiresAt: null,
      monthlyBudgetMicrousd: 1_000,
    });
    const otherMachine = await app.request("/api/operator/ai/funded/runtimes/alice-second/promotional-grant", {
      method: "POST", headers, body: "{}",
    });
    expect(otherMachine.status).toBe(200);
    expect(await otherMachine.json()).toEqual(firstBody);
    expect(await db.executor.selectFrom("ai_funded_credit_ledger")
      .selectAll().where("source_reference", "=", "first-launch-2026").execute()).toHaveLength(1);

    const secondIdentity = { ownerId: "user_alice", machineId: "machine_second", runtimeSlot: "preview" };
    await expect(enabled.repository.getFundingSummary(secondIdentity)).resolves.toMatchObject({
      promotionalBalanceMicrousd: 250,
      remainingBalanceMicrousd: 250,
    });
    const movedGrant = await db.executor.selectFrom("ai_funded_promotional_grant_balances")
      .select(["grant_entry_id", "revision"]).executeTakeFirstOrThrow();
    expect((await app.request("/api/operator/ai/funded/runtimes/alice-second/promotional-grant", {
      method: "POST", headers, body: "{}",
    })).status).toBe(200);
    expect(await db.executor.selectFrom("ai_funded_promotional_grant_balances")
      .select("revision").where("grant_entry_id", "=", movedGrant.grant_entry_id).executeTakeFirstOrThrow())
      .toEqual({ revision: movedGrant.revision });

    expect((await app.request("/api/operator/ai/funded/runtimes/alice/promotional-grant", {
      method: "POST", headers, body: "{}",
    })).status).toBe(200);
    await expect(enabled.repository.getFundingSummary(secondIdentity)).resolves.toMatchObject({
      promotionalBalanceMicrousd: 0,
      remainingBalanceMicrousd: 0,
    });
    await expect(enabled.repository.getFundingSummary({
      ownerId: "user_alice", machineId: "machine_123", runtimeSlot: "primary",
    })).resolves.toMatchObject({ promotionalBalanceMicrousd: 1_250 });
    expect((await app.request("/api/operator/ai/funded/runtimes/alice-second/promotional-grant", {
      method: "POST", headers, body: "{}",
    })).status).toBe(200);
    const secondCredential = await enabled.repository.issueRuntimeCredential(secondIdentity);
    await expect(enabled.repository.authorize({
      credential: secondCredential.credential.token,
      requestId: "owner-promotion-on-second-runtime",
      modelId,
      maxCostMicrousd: 250,
    })).resolves.toMatchObject({ authorized: true, reservation: { reservedMicrousd: 250 } });

    const oversized = await app.request("/api/operator/ai/funded/runtimes/alice/promotional-grant", {
      method: "POST",
      headers,
      body: JSON.stringify({ padding: "x".repeat(2_000) }),
    });
    expect(oversized.status).toBe(413);
  });

  it("claims the configured owner starter grant when Matrix AI funding first loads", async () => {
    const { app } = await createTestApp({ promotionalGrantEnabled: true });
    const request = () => app.request("/internal/containers/alice/ai/funding-summary?runtimeSlot=primary", {
      method: "POST",
      headers: { authorization: `Bearer ${bearerFor("alice")}`, "content-type": "application/json" },
      body: "{}",
    });
    const first = await request();
    expect(first.status).toBe(200);
    expect(FundedAiRuntimeFundingSummaryResponseSchema.parse(await first.json()).funding)
      .toMatchObject({ promotionalBalanceMicrousd: 1_250, creditBalanceMicrousd: 1_750 });
    expect((await request()).status).toBe(200);
    expect(await db.executor.selectFrom("ai_funded_credit_ledger")
      .selectAll().where("source_reference", "=", "first-launch-2026").execute()).toHaveLength(1);
  });

  it.each([
    ["disabled", async (repository: ReturnType<typeof createAiFundedPolicyRepository>) => {
      await repository.setRuntimePolicy({
        identity: { ownerId: "user_alice", machineId: "machine_123", runtimeSlot: "primary" },
        expectedRevision: 1, enabled: false, allowedModelIds: [modelId], expiresAt: null,
        monthlyBudgetMicrousd: 1_000,
      });
    }],
    ["expired", async (repository: ReturnType<typeof createAiFundedPolicyRepository>) => {
      await repository.setRuntimePolicy({
        identity: { ownerId: "user_alice", machineId: "machine_123", runtimeSlot: "primary" },
        expectedRevision: 1, enabled: true, allowedModelIds: [modelId], expiresAt: now,
        monthlyBudgetMicrousd: 1_000,
      });
    }],
    ["model-less", async (repository: ReturnType<typeof createAiFundedPolicyRepository>) => {
      await repository.updateGlobalPolicy({ expectedRevision: 1, enabled: true, allowedModelIds: [] });
    }],
  ])("does not consume the owner starter grant for a %s policy", async (_label, makeIneligible) => {
    const { app, repository } = await createTestApp({ promotionalGrantEnabled: true });
    await makeIneligible(repository);

    const response = await app.request("/internal/containers/alice/ai/funding-summary?runtimeSlot=primary", {
      method: "POST",
      headers: { authorization: `Bearer ${bearerFor("alice")}`, "content-type": "application/json" },
      body: "{}",
    });

    expect(response.status).toBe(200);
    expect(FundedAiRuntimeFundingSummaryResponseSchema.parse(await response.json()).policy.enabled).toBe(false);
    expect(await db.executor.selectFrom("ai_funded_credit_ledger")
      .selectAll().where("source_reference", "=", "first-launch-2026").execute()).toEqual([]);
  });

  it("issues a scoped credential from the authenticated running machine record", async () => {
    const { app } = await createTestApp();
    const response = await app.request(fundedCredentialPath(), {
      method: "POST",
      headers: { authorization: `Bearer ${bearerFor("alice")}`, "content-type": "application/json" },
      body: "{}",
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toContain("no-store");
    const issued = FundedAiRuntimeCredentialIssueResponseSchema.parse(await response.json());
    expect(issued.identity).toEqual({ ownerId: "user_alice", machineId: "machine_123", runtimeSlot: "primary" });
    expect((await app.request(fundedCredentialPath(), {
      method: "POST",
      headers: { authorization: `Bearer ${bearerFor("alice", "machine_predecessor")}` },
    })).status).toBe(401);
    expect((await app.request(fundedCredentialPath(), {
      method: "POST",
      headers: { authorization: `Bearer ${bearerFor("alice", "machine_123", "staging")}` },
    })).status).toBe(401);
  });

  it("issues class-bound credentials with per-class cooldowns and keeps the legacy shape", async () => {
    let counter = 0;
    const { app } = await createTestApp({ tokenIdFactory: () => `credential_class_${++counter}` });
    const issue = (body: string) => app.request(fundedCredentialPath(), {
      method: "POST",
      headers: { authorization: `Bearer ${bearerFor("alice")}`, "content-type": "application/json" },
      body,
    });

    const background = await issue(JSON.stringify({ requestClass: "background" }));
    expect(background.status).toBe(200);
    expect(FundedAiRuntimeCredentialIssueResponseSchema.parse(await background.json()).requestClass).toBe("background");
    const legacy = await issue("{}");
    expect(legacy.status).toBe(200);
    expect(await legacy.json()).not.toHaveProperty("requestClass");
    expect((await issue(JSON.stringify({ requestClass: "interactive" }))).status).toBe(429);
    expect((await issue(JSON.stringify({ requestClass: "background" }))).status).toBe(429);
    const invalid = await issue(JSON.stringify({ requestClass: "urgent" }));
    expect(invalid.status).toBe(400);
    expect(await invalid.json()).toEqual({ error: { code: "invalid_request", message: "Invalid request" } });
  });

  it("returns the allowlisted priority reason on a rate-limited authorization", async () => {
    const { app } = await createTestApp();
    const issued = FundedAiRuntimeCredentialIssueResponseSchema.parse(await (await app.request(fundedCredentialPath(), {
      method: "POST",
      headers: { authorization: `Bearer ${bearerFor("alice")}`, "content-type": "application/json" },
      body: JSON.stringify({ requestClass: "background" }),
    })).json());
    await db.executor.insertInto("ai_funded_priority_claims").values({
      owner_id: "user_alice", machine_id: "machine_other", runtime_slot: "primary", billing_mode: "usage",
      created_at: now, expires_at: new Date(Date.parse(now) + 120_000).toISOString(),
    }).execute();

    const response = await app.request("/internal/ai/funded/authorize", {
      method: "POST",
      headers: { authorization: `Bearer ${relayControlToken}`, "content-type": "application/json" },
      body: JSON.stringify({ credential: issued.credential.token, requestId: "request_held", modelId, maxCostMicrousd: 100 }),
    });

    expect(response.status).toBe(429);
    expect(await response.json()).toEqual({ error: { code: "rate_limited", message: "Try again later", reason: "priority_hold" } });
  });

  it("rejects the prior runtime token after this machine's epoch advances", async () => {
    const { app } = await createTestApp();
    await db.executor.updateTable("user_machines")
      .set({ runtime_token_epoch: 2 })
      .where("machine_id", "=", "machine_123")
      .execute();

    const request = (token: string) => app.request(fundedCredentialPath(), {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: "{}",
    });
    expect((await request(bearerFor("alice"))).status).toBe(401);
    expect((await request(buildPlatformRuntimeVerificationToken(
      { handle: "alice", machineId: "machine_123", runtimeSlot: "primary" },
      platformSecret,
      2,
    ))).status).toBe(200);
  });

  it("resolves the requested runtime slot before verifying exact machine proof", async () => {
    await insertUserMachine(db, {
      machineId: "machine_staging", clerkUserId: "user_alice", handle: "alice", runtimeSlot: "staging",
      status: "running", imageVersion: "v1", provisionedAt: "2026-08-30T19:30:00.000Z",
      activationState: "authorized",
    });
    const { app, repository } = await createTestApp();
    await repository.setRuntimePolicy({
      identity: { ownerId: "user_alice", machineId: "machine_staging", runtimeSlot: "staging" },
      expectedRevision: 0, enabled: true, allowedModelIds: [modelId], expiresAt: null,
      monthlyBudgetMicrousd: 1_000,
    });
    await repository.grantCredit({
      entryId: "grant_routes_staging",
      identity: { ownerId: "user_alice", machineId: "machine_staging", runtimeSlot: "staging" },
      kind: "promotional_grant",
      amountMicrousd: 1_000,
      sourceReference: "route-fixture-staging",
    });

    const response = await app.request(fundedCredentialPath("alice", "staging"), {
      method: "POST",
      headers: {
        authorization: `Bearer ${bearerFor("alice", "machine_staging", "staging")}`,
        "content-type": "application/json",
      },
      body: "{}",
    });

    expect(response.status).toBe(200);
    const issued = FundedAiRuntimeCredentialIssueResponseSchema.parse(await response.json());
    expect(issued.identity).toEqual({
      ownerId: "user_alice",
      machineId: "machine_staging",
      runtimeSlot: "staging",
    });
  });

  it("negotiates an identity-free Chat projection while retaining the exact legacy response", async () => {
    const { app } = await createTestApp();
    const request = (body: unknown, authorization = `Bearer ${bearerFor("alice")}`) => app.request("/internal/containers/alice/ai/funding-summary?runtimeSlot=primary", {
      method: "POST", headers: { authorization, "content-type": "application/json" }, body: JSON.stringify(body),
    });
    const legacy = await (await request({})).json();
    const response = await request({ includeChatAvailability: true });
    expect(response.status).toBe(200);
    const modern = FundedAiRuntimeChatFundingSummaryResponseSchema.parse(await response.json());
    expect(modern).toEqual({ ...legacy, chatAvailability: { contractVersion: 1, asOf: now, eligibleBalanceMicrousd: 1_500, availableBalanceMicrousd: 1_500 } });
    expect(FundedAiRuntimeFundingSummaryResponseSchema.safeParse(modern).success).toBe(false);
    expect((await request({ includeChatAvailability: true }, "Bearer invalid")).status).toBe(401);
    expect((await request({ includeChatAvailability: true, ownerId: "spoof" })).status).toBe(400);
    expect((await request({ includeChatAvailability: false })).status).toBe(400);
    expect(JSON.stringify(modern.chatAvailability)).not.toMatch(/user_alice|machine_123|token|credential/);
  });

  it("returns the exact identity-free Postgres funding summary for the authenticated runtime", async () => {
    const { app, repository } = await createTestApp();
    for (const authorization of [
      undefined,
      "Bearer wrong-runtime-token",
      `Bearer ${bearerFor("bob")}`,
      `Bearer ${bearerFor("alice", "machine_predecessor")}`,
      `Bearer ${buildPlatformSpeechRuntimeVerificationToken({
        handle: "alice", machineId: "machine_123", runtimeSlot: "primary",
      }, platformSecret)}`,
    ]) {
      const denied = await app.request("/internal/containers/alice/ai/funding-summary?runtimeSlot=primary", {
        method: "POST",
        headers: authorization ? { authorization, "content-type": "application/json" } : undefined,
        body: "{}",
      });
      expect(denied.status).toBe(401);
      await expect(denied.json()).resolves.toMatchObject({ error: { code: "unauthorized" } });
    }
    const response = await app.request("/internal/containers/alice/ai/funding-summary?runtimeSlot=primary", {
      method: "POST",
      headers: { authorization: `Bearer ${bearerFor("alice")}`, "content-type": "application/json" },
      body: "{}",
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toContain("no-store");
    const summary = FundedAiRuntimeFundingSummaryResponseSchema.parse(await response.json());
    expect(summary.funding).toMatchObject({
      monthlyBudgetMicrousd: 1_000,
      promotionalBalanceMicrousd: 1_000,
      addonBalanceMicrousd: 500,
      creditBalanceMicrousd: 1_500,
      remainingBalanceMicrousd: 1_500,
      remainingBudgetMicrousd: 1_000,
    });
    expect(summary.policy).toMatchObject({
      enabled: true,
      allowedModelIds: [modelId],
      monthlyBudgetMicrousd: 1_000,
    });
    expect(JSON.stringify(summary)).not.toMatch(/user_alice|machine_123|primary|credential|token/i);
    expect((await app.request("/internal/containers/alice/ai/funding-summary?runtimeSlot=primary", {
      method: "POST",
      headers: { authorization: `Bearer ${bearerFor("alice", "machine_predecessor")}` },
    })).status).toBe(401);
    expect((await app.request("/internal/containers/alice/ai/funding-summary", {
      method: "POST",
      headers: { authorization: `Bearer ${bearerFor("alice")}` },
    })).status).toBe(400);

    const enabledApp = createApp({
      db,
      orchestrator: stubOrchestrator(),
      platformSecret,
      internalFundedAiRuntimeRoutes: createAiFundedRuntimeRoutes({
        db, platformSecret, repository, topUpEnabled: true,
      }),
    });
    const enabledResponse = await enabledApp.request("/internal/containers/alice/ai/funding-summary?runtimeSlot=primary", {
      method: "POST",
      headers: { authorization: `Bearer ${bearerFor("alice")}`, "content-type": "application/json" },
      body: "{}",
    });
    expect(FundedAiRuntimeFundingSummaryResponseSchema.parse(await enabledResponse.json()).funding.topUpEnabled)
      .toBe(true);
  });

  it("rejects missing auth, malformed or oversized bodies, caller identity fields, and legacy-only handles", async () => {
    const { app } = await createTestApp();
    const warning = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    expect((await app.request("/internal/containers/alice/ai/funded-credential", {
      method: "POST",
      headers: { authorization: `Bearer ${bearerFor("alice")}` },
    })).status).toBe(400);
    expect((await app.request(fundedCredentialPath("alice", "invalid_slot"), {
      method: "POST",
      headers: { authorization: `Bearer ${bearerFor("alice")}` },
    })).status).toBe(400);
    expect((await app.request(fundedCredentialPath(), { method: "POST" })).status).toBe(401);
    const spoofed = await app.request(fundedCredentialPath(), {
      method: "POST",
      headers: { authorization: `Bearer ${bearerFor("alice")}`, "content-type": "application/json" },
      body: JSON.stringify({ ownerId: "user_bob", machineId: "machine_other" }),
    });
    expect(spoofed.status).toBe(400);
    const malformedSecret = "sk-provider-do-not-log";
    const malformed = await app.request(fundedCredentialPath(), {
      method: "POST",
      headers: { authorization: `Bearer ${bearerFor("alice")}`, "content-type": "application/json" },
      body: `{"credential":"${malformedSecret}"`,
    });
    expect(malformed.status).toBe(400);
    await expect(malformed.json()).resolves.toMatchObject({ error: { code: "invalid_request" } });
    expect(warning).toHaveBeenCalledWith("[ai-funded-policy] invalid JSON body (syntax_error)");
    expect(JSON.stringify(warning.mock.calls)).not.toContain(malformedSecret);
    const oversized = await app.request(fundedCredentialPath(), {
      method: "POST",
      headers: { authorization: `Bearer ${bearerFor("alice")}`, "content-type": "application/json" },
      body: JSON.stringify({ padding: "x".repeat(2_000) }),
    });
    expect(oversized.status).toBe(413);

    const summarySpoof = await app.request("/internal/containers/alice/ai/funding-summary?runtimeSlot=primary&ownerId=user_bob", {
      method: "POST",
      headers: { authorization: `Bearer ${bearerFor("alice")}`, "content-type": "application/json" },
      body: "{}",
    });
    expect(summarySpoof.status).toBe(400);
    const summaryBodySpoof = await app.request("/internal/containers/alice/ai/funding-summary?runtimeSlot=primary", {
      method: "POST",
      headers: { authorization: `Bearer ${bearerFor("alice")}`, "content-type": "application/json" },
      body: JSON.stringify({ machineId: "machine_other" }),
    });
    expect(summaryBodySpoof.status).toBe(400);
    const summaryOversized = await app.request("/internal/containers/alice/ai/funding-summary?runtimeSlot=primary", {
      method: "POST",
      headers: { authorization: `Bearer ${bearerFor("alice")}`, "content-type": "application/json" },
      body: JSON.stringify({ padding: "x".repeat(2_000) }),
    });
    expect(summaryOversized.status).toBe(413);

    await insertContainer(db, {
      handle: "legacy", clerkUserId: "user_legacy", port: 5001, shellPort: 6001, status: "running",
    });
    const legacy = await app.request(fundedCredentialPath("legacy"), {
      method: "POST", headers: { authorization: `Bearer ${bearerFor("legacy")}` },
    });
    expect(legacy.status).toBe(401);
  });

  it("authorizes only through the dedicated timing-safe relay service credential", async () => {
    const { app } = await createTestApp({ promotionalCreditMicrousd: 25 });
    const issuedResponse = await app.request(fundedCredentialPath(), {
      method: "POST",
      headers: { authorization: `Bearer ${bearerFor("alice")}`, "content-type": "application/json" },
      body: "{}",
    });
    const issued = FundedAiRuntimeCredentialIssueResponseSchema.parse(await issuedResponse.json());
    const body = JSON.stringify({
      credential: issued.credential.token, requestId: "request_123", modelId, maxCostMicrousd: 100,
    });

    const unauthenticated = await app.request("/internal/ai/funded/authorize", {
      method: "POST", headers: { "content-type": "application/json" }, body,
    });
    expect(unauthenticated.status).toBe(401);
    const authorized = await app.request("/internal/ai/funded/authorize", {
      method: "POST",
      headers: { authorization: `Bearer ${relayControlToken}`, "content-type": "application/json" },
      body,
    });
    expect(authorized.status).toBe(200);
    const authorization = FundedAiAuthorizationResponseSchema.parse(await authorized.json());
    expect(authorization).toMatchObject({ authorized: true, identity: { ownerId: "user_alice" } });

    const config = loadFundedAiRuntimeConfig({
      MATRIX_FUNDED_AI_ENABLED: "true", MATRIX_FUNDED_AI_RELAY_URL: "https://relay.example.test",
      PLATFORM_INTERNAL_URL: "https://platform.example.test", MATRIX_HANDLE: "alice",
      MATRIX_FUNDED_AI_RUNTIME_TOKEN: bearerFor("alice"), MATRIX_CLERK_USER_ID: "user_alice",
      MATRIX_MACHINE_ID: "machine_123", MATRIX_RUNTIME_SLOT: "primary",
    })!;
    const summaryClient = createFundedAiFundingSummaryClient(config, {
      fetchFn: async (url, init) => app.request(String(url), init),
    });
    const dailySpend = async () => (await summaryClient.getFundingSummary({ includeDailyCreditSpend: true })).funding.spentTodayMicrousd;
    expect(await dailySpend()).toBe(0);

    const lifecycleBody = {
      reservationId: authorization.reservation.reservationId,
      tokenId: issued.credential.tokenId,
    };
    const start = await app.request("/internal/ai/funded/start", {
      method: "POST",
      headers: { authorization: `Bearer ${relayControlToken}`, "content-type": "application/json" },
      body: JSON.stringify(lifecycleBody),
    });
    expect(FundedAiStartResponseSchema.parse(await start.json())).toMatchObject({ status: "in_flight" });
    const settle = await app.request("/internal/ai/funded/settle", {
      method: "POST",
      headers: { authorization: `Bearer ${relayControlToken}`, "content-type": "application/json" },
      body: JSON.stringify({ ...lifecycleBody, actualCostMicrousd: 60 }),
    });
    expect(FundedAiSettlementResponseSchema.parse(await settle.json()))
      .toMatchObject({ status: "settled", actualCostMicrousd: 60 });

    const range = { fromDay: "2026-08-29", throughDay: "2026-08-30", timeZone: "America/Los_Angeles" };
    const ledgerUsage = (body: unknown = range, token: string | null = bearerFor("alice")) =>
      app.request(fundedCredentialPath().replace("/funded-credential", "/credit-usage"), {
        method: "POST", headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), "content-type": "application/json" },
        body: JSON.stringify(body),
      });
    expect((await ledgerUsage(range, null)).status).toBe(401);
    expect((await ledgerUsage({ ...range, ownerId: "user_alice" })).status).toBe(400);
    const usageResponse = await ledgerUsage();
    expect(usageResponse.status).toBe(200);
    expect(await usageResponse.json()).toMatchObject({ usage: { ...range, spentMicrousd: 60 } });
    const readPlatform = (url: RequestInfo | URL, init?: RequestInit) => app.request(String(url), init);
    const gateway = createAiUsageRoutes({
      homePath: "/owner", runtimeOwnerId: "user_alice", getOwnerId: () => "user_alice",
      history: { read: async () => ({ version: 1, events: [], issues: 0 }) },
      matrixCredit: bindMatrixCreditReader(config, readPlatform),
    });
    const combined = await (await gateway.request("/api/ai-usage?creditFrom=2026-08-29&creditThrough=2026-08-30&timeZone=America%2FLos_Angeles")).json();
    expect(combined.matrixCredit).toMatchObject({ ...range, spentMicrousd: 60 });
    expect(JSON.stringify(combined)).not.toContain("user_alice");
    const wrongMachine = bindMatrixCreditReader({ ...config, identity: { ...config.identity, machineId: "another_machine" } }, readPlatform)!;
    await expect(wrongMachine.read(range, AbortSignal.timeout(5000))).rejects.toThrow();
    expect(await dailySpend()).toBe(60);
    expect((await summaryClient.getFundingSummary()).funding).not.toHaveProperty("spentTodayMicrousd");
    // The two settled entries draw on different buckets. A foreign runtime, a previous-day
    // charge and a charge after the observation time each fall outside this reading.
    const addon = () => db.executor.updateTable("ai_funded_credit_ledger")
      .where("reservation_id", "=", lifecycleBody.reservationId).where("kind", "=", "addon_debit");
    await addon().set({ owner_id: "other_owner" }).execute();
    expect(await (await ledgerUsage()).json()).toMatchObject({ usage: { spentMicrousd: 25 } });
    expect(await dailySpend()).toBe(25);
    await addon().set({ owner_id: "user_alice", runtime_slot: "other" }).execute();
    expect(await (await ledgerUsage()).json()).toMatchObject({ usage: { spentMicrousd: 25 } });
    expect(await dailySpend()).toBe(25);
    await addon().set({ runtime_slot: "primary", created_at: "2026-08-31T00:00:00.000Z" }).execute();
    expect(await dailySpend()).toBe(25);
    // Just before and at local midnight belong to different reporting days.
    await addon().set({ created_at: "2026-08-29T06:59:59.999Z" }).execute();
    expect(await (await ledgerUsage()).json()).toMatchObject({ usage: { spentMicrousd: 25 } });
    await addon().set({ created_at: "2026-08-29T07:00:00.000Z" }).execute();
    expect(await (await ledgerUsage()).json()).toMatchObject({ usage: { spentMicrousd: 60 } });
    // Midnight repeats in Havana. Both occurrences are part of the same reporting day.
    const repeatedDay = { fromDay: "2025-11-02", throughDay: "2025-11-02", timeZone: "America/Havana" };
    for (const [created_at, expected] of [
      ["2025-11-02T03:59:59.999Z", 0], ["2025-11-02T04:30:00.000Z", 35], ["2025-11-02T05:30:00.000Z", 35],
    ] as const) {
      await addon().set({ created_at }).execute();
      expect(await (await ledgerUsage(repeatedDay)).json()).toMatchObject({ usage: { spentMicrousd: expected } });
    }
    await addon().set({ created_at: "2025-11-01T20:00:00.000Z" }).execute();
    expect(await (await ledgerUsage({ ...repeatedDay, timeZone: "+05" })).json()).toMatchObject({ usage: { spentMicrousd: 35 } });
    await addon().set({ created_at: "2026-08-30T00:00:00.000Z" }).execute();
    expect(await dailySpend()).toBe(60);
    await db.executor.updateTable("ai_funded_credit_ledger").set({ created_at: "2026-08-29T23:59:59.999Z" })
      .where("reservation_id", "=", lifecycleBody.reservationId).execute();
    expect(await dailySpend()).toBe(0);

    const invalidRelease = await app.request("/internal/ai/funded/release", {
      method: "POST",
      headers: { authorization: `Bearer ${relayControlToken}`, "content-type": "application/json" },
      body: JSON.stringify({ ...lifecycleBody, reason: "ambiguous_upstream_failure" }),
    });
    expect(invalidRelease.status).toBe(400);
  });

  it("refuses invented post-start usage while releasing the customer hold and retaining unknown expense", async () => {
    const { app, repository } = await createTestApp();
    const issuedResponse = await app.request(fundedCredentialPath(), {
      method: "POST",
      headers: { authorization: `Bearer ${bearerFor("alice")}`, "content-type": "application/json" },
      body: "{}",
    });
    const issued = FundedAiRuntimeCredentialIssueResponseSchema.parse(await issuedResponse.json());
    const authorizationResponse = await app.request("/internal/ai/funded/authorize", {
      method: "POST",
      headers: { authorization: `Bearer ${relayControlToken}`, "content-type": "application/json" },
      body: JSON.stringify({
        credential: issued.credential.token, requestId: "request_finalize", modelId, maxCostMicrousd: 100,
      }),
    });
    const authorization = FundedAiAuthorizationResponseSchema.parse(await authorizationResponse.json());
    const locator = { reservationId: authorization.reservation.reservationId, tokenId: issued.credential.tokenId };
    await app.request("/internal/ai/funded/start", {
      method: "POST",
      headers: { authorization: `Bearer ${relayControlToken}`, "content-type": "application/json" },
      body: JSON.stringify(locator),
    });
    const finalized = await app.request("/internal/ai/funded/finalize", {
      method: "POST",
      headers: { authorization: `Bearer ${relayControlToken}`, "content-type": "application/json" },
      body: JSON.stringify({ ...locator, mode: "conservative" }),
    });
    expect(finalized.status).toBe(503);
    const retained = await db.executor.selectFrom("ai_funded_usage_reservations").selectAll()
      .where("reservation_id", "=", locator.reservationId).executeTakeFirstOrThrow();
    expect(retained).toMatchObject({ status: "expired", actual_microusd: null, settlement_response: null });
    expect(JSON.parse(retained.customer_charge_release!)).toMatchObject({ reason: "usage_unknown",
      reservedMicrousd: 100, releasedMicrousd: 100 });
    expect(await repository.getFundingSummary({ ownerId: "user_alice", machineId: "machine_123", runtimeSlot: "primary" }))
      .toMatchObject({ reservedMicrousd: 0, reservedThisMonthMicrousd: 0, settledThisMonthMicrousd: 0 });
  });

  it("limits no-dispatch zero settlement to the trusted relay and bound Jev request", async () => {
    const { app, repository } = await createTestApp();
    const identity = { ownerId: "user_alice", machineId: "machine_123", runtimeSlot: "primary" };
    await repository.updateGlobalPolicy({ expectedRevision: 1, enabled: true, allowedModelIds: [modelId, JEV_MODEL_ID] });
    await repository.setRuntimePolicy({ identity, expectedRevision: 1, enabled: true,
      allowedModelIds: [modelId, JEV_MODEL_ID], monthlyBudgetMicrousd: 1_000, expiresAt: null });
    const credential = (await repository.issueRuntimeCredential(identity)).credential;
    const authorization = await repository.authorize({ credential: credential.token, requestId: "jev_no_dispatch_route",
      modelId: JEV_MODEL_ID, maxCostMicrousd: 500, billingMode: "usage", jevPricingVersion: "typesafe-jev-input-2026-09" });
    const locator = { reservationId: authorization.reservation.reservationId, tokenId: credential.tokenId };
    await repository.startReservation(locator);
    const request = { ...locator, mode: "not_dispatched", expectedRequestId: "jev_no_dispatch_route",
      jevPricingVersion: "typesafe-jev-input-2026-09" };
    const finalize = (body = request, authorization = relayControlToken) => app.request("/internal/ai/funded/finalize", {
      method: "POST", headers: { authorization: `Bearer ${authorization}`, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    for (const caller of ["", credential.token, bearerFor("alice")]) expect((await finalize(request, caller)).status).toBe(401);
    expect((await finalize({ ...request, expectedRequestId: "wrong_request" })).status).toBe(409);
    expect(await repository.getFundingSummary(identity)).toMatchObject({ reservedMicrousd: 500 });
    const result = await finalize();
    expect(result.status).toBe(200);
    const settled = await result.json();
    expect(settled).toMatchObject({ status: "settled", actualCostMicrousd: 0, chargedCostMicrousd: 0,
      releasedMicrousd: 500, finalizationMode: "exact" });
    expect(await (await finalize()).json()).toEqual(settled);
  });

  it("returns temporary unavailability for unresolved usage instead of disabling access", async () => {
    const { app, repository } = await createTestApp();
    vi.spyOn(repository, "finalizeReservation").mockRejectedValueOnce(new AiFundedPolicyError("unavailable"));
    const response = await app.request("/internal/ai/funded/finalize", {
      method: "POST", headers: { authorization: `Bearer ${relayControlToken}`, "content-type": "application/json" },
      body: JSON.stringify({ reservationId: "reservation_test", tokenId: "credential_123", mode: "conservative" }),
    });
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ error: { code: "unavailable" } });
  });

  it("checks policy through service auth without reserving credit", async () => {
    const { app } = await createTestApp();
    const issuedResponse = await app.request(fundedCredentialPath(), {
      method: "POST",
      headers: { authorization: `Bearer ${bearerFor("alice")}`, "content-type": "application/json" },
      body: "{}",
    });
    const issued = FundedAiRuntimeCredentialIssueResponseSchema.parse(await issuedResponse.json());
    const body = JSON.stringify({ credential: issued.credential.token, modelId });

    expect((await app.request("/internal/ai/funded/check", {
      method: "POST", headers: { "content-type": "application/json" }, body,
    })).status).toBe(401);
    const checked = await app.request("/internal/ai/funded/check", {
      method: "POST",
      headers: { authorization: `Bearer ${relayControlToken}`, "content-type": "application/json" },
      body,
    });
    expect(checked.status).toBe(200);
    expect(FundedAiPolicyCheckResponseSchema.parse(await checked.json())).toMatchObject({
      authorized: true,
      identity: { ownerId: "user_alice", machineId: "machine_123", runtimeSlot: "primary" },
    });
    const extraField = await app.request("/internal/ai/funded/check", {
      method: "POST",
      headers: { authorization: `Bearer ${relayControlToken}`, "content-type": "application/json" },
      body: JSON.stringify({ credential: issued.credential.token, modelId, maxCostMicrousd: 1 }),
    });
    expect(extraField.status).toBe(400);
    const oversized = await app.request("/internal/ai/funded/check", {
      method: "POST",
      headers: { authorization: `Bearer ${relayControlToken}`, "content-type": "application/json" },
      body: JSON.stringify({ credential: issued.credential.token, modelId, padding: "x".repeat(5_000) }),
    });
    expect(oversized.status).toBe(413);
    expect(await db.executor.selectFrom("ai_funded_usage_reservations").select("reservation_id").execute()).toEqual([]);
  });
});
