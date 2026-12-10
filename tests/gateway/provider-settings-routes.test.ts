import { z } from "zod/v4";
import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import {
  CHAT_EXPECTED_TARGET_HEADER,
  encodeChatExpectedTargetHeader,
  ProviderHarnessInstanceSchema,
  ProviderSettingsMutationResponseSchema,
  ProviderSettingsSnapshotSchema,
  type ProviderSettingsMutation,
  type ProviderSettingsMutationResponse,
  type ProviderSettingsSnapshot,
} from "@matrix-os/contracts";
import { createProviderSettingsRoutes } from "../../packages/gateway/src/ai-providers/provider-settings-routes.js";
import { ProviderSettingsStoreError } from "../../packages/gateway/src/ai-providers/provider-settings-store.js";

const snapshot: ProviderSettingsSnapshot = {
  contractVersion: 1,
  projectionOf: { contract: "AiProviderSnapshotV3", contractVersion: 3, revision: 12 },
  revision: 0,
  refreshedAt: "2026-08-30T10:00:00.000Z",
  access: { mode: "writable" },
  supportedActions: [
    "add_harness",
    "update_harness",
    "set_harness_enabled",
    "set_route",
    "select_account",
    "select_access_source",
    "set_gateway_budget",
    "set_gateway_allowlist",
  ],
  harnessCatalog: [
    { harness: "hermes", displayName: "Hermes", installState: "installed", available: true, runnable: true, setupAction: "none", safeReason: null },
    { harness: "openclaw", displayName: "OpenClaw", installState: "missing", available: true, runnable: false, setupAction: "install", safeReason: "not_installed" },
    { harness: "pi", displayName: "Pi", installState: "missing", available: false, runnable: false, setupAction: "none", safeReason: "runtime_not_supported" },
    { harness: "opencode", displayName: "OpenCode", installState: "missing", available: false, runnable: false, setupAction: "none", safeReason: "runtime_not_supported" },
  ],
  modelProviders: [{
    id: "anthropic",
    displayName: "Anthropic",
    models: [{ id: "anthropic/claude-opus-5", displayName: "Claude Opus 5", enabled: true }],
  }],
  accessSources: [{
    id: "source_matrix",
    kind: "matrix_gateway",
    fundingKind: "matrix_included",
    providerId: "anthropic",
    accountId: null,
    displayName: "Matrix AI",
    readiness: {
      state: "ready",
      checkedAt: "2026-08-30T10:00:00.000Z",
      staleAfter: "2026-08-30T10:05:00.000Z",
      action: "none",
      safeReason: null,
    },
    eligibleModelIds: ["anthropic/claude-opus-5"],
    usage: {
      kind: "managed_credit",
      authority: "matrix_ledger",
      state: "current",
      scope: "owner_entitlement",
      currency: "USD",
      usedMicrousd: 0,
      remainingMicrousd: 0,
      limitMicrousd: 0,
      periodStartedAt: "2026-08-30T10:00:00.000Z",
      resetsAt: null,
      asOf: "2026-08-30T10:00:00.000Z",
      credit: {
        promotionalBalanceMicrousd: 0,
        addonBalanceMicrousd: 0,
        creditBalanceMicrousd: 0,
        reservedMicrousd: 0,
        remainingBalanceMicrousd: 0,
      },
      budget: {
        monthlyBudgetMicrousd: 0,
        settledThisMonthMicrousd: 0,
        reservedThisMonthMicrousd: 0,
        remainingBudgetMicrousd: 0,
      },
    },
  }],
  accounts: [],
  harnesses: [],
  gatewayPolicy: {
    accessSourceId: "source_matrix",
    monthlyBudgetMicrousd: 10_000_000,
    allowedModelIds: ["anthropic/claude-opus-5"],
    topUpEnabled: false,
  },
};

function createApp(options: {
  getSnapshot?: () => Promise<ProviderSettingsSnapshot>;
  mutate?: (input: ProviderSettingsMutation) => Promise<ProviderSettingsMutationResponse>;
  getPrincipal?: () => unknown;
  canAccessUpstreamPreference?: () => boolean;
} = {}) {
  const getSnapshot = vi.fn(options.getSnapshot ?? (async () => snapshot));
  const mutate = vi.fn(options.mutate ?? (async () => ({
    kind: "snapshot" as const,
    snapshot: { ...snapshot, revision: 1 },
  })));
  const getPrincipal = vi.fn(options.getPrincipal ?? (() => ({ userId: "owner_123" })));
  const app = new Hono();
  app.route("/api/ai", createProviderSettingsRoutes({
    store: { getSnapshot, mutate },
    getPrincipal,
    ...(options.canAccessUpstreamPreference
      ? { canAccessUpstreamPreference: options.canAccessUpstreamPreference }
      : {}),
  }));
  return { app, getSnapshot, mutate, getPrincipal };
}

describe("provider settings routes", () => {
  it("writes provider configuration only on the computer and owner the bound Settings page displayed", async () => {
    const { app, mutate } = createApp();
    const target = { ownerId: "owner_123", machineId: "node-mac", runtimeSlot: "owned-1234abcd" };
    const send = (header: string) => app.request("/api/ai/provider-settings/actions", {
      method: "POST", headers: { "content-type": "application/json", [CHAT_EXPECTED_TARGET_HEADER]: header },
      body: JSON.stringify({ type: "set_harness_enabled", harnessInstanceId: "harness_pi", enabled: true,
        expectedRevision: 0, idempotencyKey: "enable_pi" }),
    });
    vi.stubEnv("MATRIX_MACHINE_ID", target.machineId);
    vi.stubEnv("MATRIX_RUNTIME_SLOT", target.runtimeSlot);
    try {
      for (const mismatch of [{ ownerId: "other" }, { machineId: "main" }, { runtimeSlot: "primary" }]) {
        expect((await send(encodeChatExpectedTargetHeader({ ...target, ...mismatch }))).status).toBe(409);
      }
      expect((await send("invalid!")).status).toBe(400);
      vi.stubEnv("MATRIX_MACHINE_ID", "");
      expect((await send(encodeChatExpectedTargetHeader(target))).status).toBe(503);
      expect(mutate).not.toHaveBeenCalled();
      vi.stubEnv("MATRIX_MACHINE_ID", target.machineId);
      expect((await send(encodeChatExpectedTargetHeader(target))).status).toBe(200);
      expect(mutate).toHaveBeenCalledOnce();
    } finally { vi.unstubAllEnvs(); }
  });
  it("negotiates the upstream field and mutation together for mixed-version clients", async () => {
    const preferenceSnapshot: ProviderSettingsSnapshot = {
      ...snapshot,
      supportedActions: [...snapshot.supportedActions, "set_gateway_upstream"],
      upstreamPreference: {
        selectedUpstream: "aws_bedrock", effectiveUpstream: "aws_bedrock",
        effectiveBedrockModelIds: ["anthropic/claude-opus-5"], revision: 2,
        updatedAt: "2026-08-30T09:59:00.000Z", validThrough: "2026-09-30T00:00:00.000Z",
      },
    };
    const { app, mutate } = createApp({ getSnapshot: async () => preferenceSnapshot,
      mutate: async () => ({ kind: "snapshot", snapshot: preferenceSnapshot }),
      canAccessUpstreamPreference: () => true });
    const legacy = await (await app.request("/api/ai/provider-settings")).json();
    expect(legacy).not.toHaveProperty("upstreamPreference");
    expect(legacy.supportedActions).not.toContain("set_gateway_upstream");
    const modern = await (await app.request("/api/ai/provider-settings?includeUpstreamPreference=true")).json();
    expect(modern.upstreamPreference).toEqual(preferenceSnapshot.upstreamPreference);
    expect(modern.supportedActions).toContain("set_gateway_upstream");
    const request = { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ type: "set_gateway_upstream", selectedUpstream: "cloudflare",
        expectedRevision: 0, expectedUpstreamRevision: 2, idempotencyKey: "preference" }) };
    const mutated = await (await app.request("/api/ai/provider-settings/actions?includeUpstreamPreference=true", request)).json();
    expect(mutated.snapshot.upstreamPreference).toEqual(preferenceSnapshot.upstreamPreference);
    mutate.mockClear();
    expect((await app.request("/api/ai/provider-settings/actions?includeUpstreamPreference=maybe", request)).status).toBe(400);
    expect(mutate).not.toHaveBeenCalled();
  });

  it("hides and rejects the owner preference for authenticated runtime guests", async () => {
    const preferenceSnapshot: ProviderSettingsSnapshot = {
      ...snapshot,
      supportedActions: [...snapshot.supportedActions, "set_gateway_upstream"],
      upstreamPreference: {
        selectedUpstream: "aws_bedrock", effectiveUpstream: "aws_bedrock",
        effectiveBedrockModelIds: ["anthropic/claude-opus-5"], revision: 2,
        updatedAt: "2026-08-30T09:59:00.000Z", validThrough: "2026-09-30T00:00:00.000Z",
      },
    };
    const { app, mutate } = createApp({ getSnapshot: async () => preferenceSnapshot,
      mutate: async () => ({ kind: "snapshot", snapshot: preferenceSnapshot }),
      getPrincipal: () => ({ userId: "reviewer_123" }), canAccessUpstreamPreference: () => false });

    const read = await (await app.request(
      "/api/ai/provider-settings?includeUpstreamPreference=true",
    )).json();
    expect(read).not.toHaveProperty("upstreamPreference");
    expect(read.supportedActions).not.toContain("set_gateway_upstream");
    const response = await app.request(
      "/api/ai/provider-settings/actions?includeUpstreamPreference=true",
      { method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ type: "set_gateway_upstream", selectedUpstream: "cloudflare",
          expectedRevision: 0, expectedUpstreamRevision: 2, idempotencyKey: "guest-preference" }) },
    );
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({
      error: { code: "not_found", message: "Provider settings item was not found." },
    });
    expect(mutate).not.toHaveBeenCalled();
  });

  it("negotiates atomic connection support without changing legacy snapshot responses", async () => {
    const enabledIntent: ProviderSettingsSnapshot = {
      ...snapshot,
      accessSources: [{ ...snapshot.accessSources[0]!, localObservation: {
        state: "present_unverified", checkedAt: "2026-08-30T10:00:00.000Z", staleAfter: "2026-08-30T10:00:05.000Z",
      } }],
      harnesses: [{
        id: "harness_claude", harness: "claude", displayName: "Claude", accentColor: null,
        enabled: false, configuredEnabled: true, configuredAccessSourceId: "removed_source", enablementOrigin: "generated_default", version: null,
        installState: "installed", authState: "unknown", localObservation: { state: "present_unverified", checkedAt: "2026-08-30T10:00:00.000Z", staleAfter: "2026-08-30T10:00:05.000Z" }, loginMethods: ["terminal"],
        recommendedLoginMethod: "terminal", connectivity: "offline", accountIds: [],
        selectedAccountId: null, accessSourceId: null,
        route: { kind: "fixed", providerId: "anthropic", modelId: "anthropic/claude-opus-5" },
        activeChatCount: 0,
      }],
    };
    const { app } = createApp({ getSnapshot: async () => enabledIntent });
    const legacy = await (await app.request("/api/ai/provider-settings")).json();
    expect(legacy).not.toHaveProperty("atomicConnectSupported");
    expect(legacy.harnesses[0]).not.toHaveProperty("configuredEnabled");
    expect(legacy.harnesses[0]).not.toHaveProperty("configuredAccessSourceId");
    expect(legacy.harnesses[0]).not.toHaveProperty("localObservation");
    const { configuredAccessSourceId: _configuredBinding, ...legacyShape } = ProviderHarnessInstanceSchema.shape;
    expect(z.object(legacyShape).strict().safeParse(legacy.harnesses[0]).success).toBe(true);
    expect(legacy.harnesses[0]).not.toHaveProperty("enablementOrigin");
    expect(legacy.accessSources[0]).not.toHaveProperty("localObservation");
    const modern = await (await app.request("/api/ai/provider-settings?includeCapabilities=true")).json();
    expect(modern).toHaveProperty("atomicConnectSupported", true);
    expect(modern.harnesses[0]).toHaveProperty("configuredEnabled", true);
    expect(modern.harnesses[0]).toHaveProperty("configuredAccessSourceId", "removed_source");
    expect(modern.harnesses[0]).not.toHaveProperty("enablementOrigin");
    expect(modern.harnesses[0].localObservation).toMatchObject({ state: "present_unverified" });
    expect(modern.accessSources[0].localObservation).toMatchObject({ state: "present_unverified" });
    expect(ProviderSettingsSnapshotSchema.safeParse(modern).success).toBe(true);
    expect((await app.request("/api/ai/provider-settings?includeCapabilities=maybe")).status).toBe(400);
  });

  it("retains negotiated capabilities after a mutation and rejects invalid negotiation before writing", async () => {
    const { app, mutate } = createApp();
    const request = { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ type: "set_harness_enabled", harnessInstanceId: "harness_pi", enabled: true,
        expectedRevision: 0, idempotencyKey: "enable_pi" }) };
    const response = await app.request("/api/ai/provider-settings/actions?includeCapabilities=true", request);
    expect(response.status).toBe(200);
    expect((await response.json()).snapshot.atomicConnectSupported).toBe(true);
    mutate.mockClear();
    expect((await app.request("/api/ai/provider-settings/actions?includeCapabilities=maybe", request)).status).toBe(400);
    expect(mutate).not.toHaveBeenCalled();
  });

  it("negotiates offered inventory independently of historical model metadata", async () => {
    const offered = [{ id: "anthropic/claude-opus-5", providerId: "anthropic", accessSourceId: "source_matrix", displayName: "Claude Opus 5", enabled: true }];
    const modernSnapshot = { ...snapshot, matrixModelInventory: offered };
    const { app, mutate } = createApp({ getSnapshot: async () => modernSnapshot,
      mutate: async () => ({ kind: "snapshot", snapshot: modernSnapshot }) });
    for (const query of ["", "?includeModelCapabilities=true", "?includeCapabilities=true"]) {
      expect(await (await app.request(`/api/ai/provider-settings${query}`)).json()).not.toHaveProperty("matrixModelInventory");
    }
    const modern = await (await app.request("/api/ai/provider-settings?includeMatrixModelInventory=true")).json();
    expect(modern.matrixModelInventory).toEqual(offered);
    expect(ProviderSettingsSnapshotSchema.safeParse(modern).success).toBe(true);
    const request = { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ type: "set_harness_enabled", harnessInstanceId: "harness_pi", enabled: true, expectedRevision: 0, idempotencyKey: "inventory" }) };
    expect((await (await app.request("/api/ai/provider-settings/actions?includeMatrixModelInventory=true", request)).json()).snapshot.matrixModelInventory).toEqual(offered);
    mutate.mockClear();
    expect((await app.request("/api/ai/provider-settings/actions?includeMatrixModelInventory=maybe", request)).status).toBe(400);
    expect(mutate).not.toHaveBeenCalled();
  });

  it("authenticates reads and returns the secret-free snapshot", async () => {
    const { app, getPrincipal, getSnapshot } = createApp();
    const response = await app.request("/api/ai/provider-settings");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(snapshot);
    expect(getPrincipal).toHaveBeenCalledOnce();
    expect(getSnapshot).toHaveBeenCalledWith({ refresh: false });
  });

  it("forces live provider discovery only for a validated refresh query", async () => {
    const { app, getSnapshot } = createApp();
    expect((await app.request("/api/ai/provider-settings?refresh=true")).status).toBe(200);
    expect(getSnapshot).toHaveBeenCalledWith({ refresh: true });

    getSnapshot.mockClear();
    expect((await app.request("/api/ai/provider-settings?refresh=maybe")).status).toBe(400);
    expect(getSnapshot).not.toHaveBeenCalled();
  });

  it("only opts into disabled OpenCode model discovery from the owner's explicit harness inventory request", async () => {
    const getSnapshot = vi.fn(async () => structuredClone(snapshot));
    const routes = (owner: boolean) => createProviderSettingsRoutes({ store: { getSnapshot, mutate: vi.fn() },
      getPrincipal: () => ({ userId: "owner_123" }), canReadNativeAccountMetadata: () => owner, harnessDiscoveryEnabled: async () => true });
    const owner = routes(true);
    expect((await owner.request("/provider-settings?refresh=true")).status).toBe(200);
    expect(getSnapshot).toHaveBeenLastCalledWith({ refresh: true, includeNativeAccountMetadata: true, recoverNativeConnection: true });
    expect((await owner.request("/provider-settings?includeHarnessDiscovery=true")).status).toBe(200);
    expect(getSnapshot).toHaveBeenLastCalledWith(expect.objectContaining({ includeDisabledOpenCodeDiscovery: true }));
    expect((await routes(false).request("/provider-settings?includeHarnessDiscovery=true")).status).toBe(200);
    expect(getSnapshot).toHaveBeenLastCalledWith({ refresh: false });
  });

  it("validates each revisioned action before mutation", async () => {
    const { app, mutate } = createApp();
    const invalid = await app.request("/api/ai/provider-settings/actions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ type: "set_gateway_budget", monthlyBudgetMicrousd: 20_000_000 }),
    });
    expect(invalid.status).toBe(400);
    expect(mutate).not.toHaveBeenCalled();

    const valid = await app.request("/api/ai/provider-settings/actions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        type: "set_gateway_budget",
        expectedRevision: 0,
        idempotencyKey: "budget_1",
        monthlyBudgetMicrousd: 20_000_000,
      }),
    });
    expect(valid.status).toBe(200);
    expect(ProviderSettingsMutationResponseSchema.safeParse(await valid.json()).success).toBe(true);
    expect(mutate).toHaveBeenCalledWith({
      type: "set_gateway_budget",
      expectedRevision: 0,
      idempotencyKey: "budget_1",
      monthlyBudgetMicrousd: 20_000_000,
    });
  });

  it("rejects unauthenticated reads and mutations before touching the store", async () => {
    const { app, getSnapshot, mutate } = createApp({
      getPrincipal: () => { throw new Error("private authentication detail"); },
    });
    expect((await app.request("/api/ai/provider-settings")).status).toBe(401);
    expect((await app.request("/api/ai/provider-settings/actions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        type: "set_gateway_budget",
        expectedRevision: 0,
        idempotencyKey: "budget_1",
        monthlyBudgetMicrousd: 20_000_000,
      }),
    })).status).toBe(401);
    expect(getSnapshot).not.toHaveBeenCalled();
    expect(mutate).not.toHaveBeenCalled();
  });

  it("applies body limits to POST and DELETE mutations", async () => {
    const { app, mutate } = createApp();
    const oversizedBody = JSON.stringify({
      type: "set_gateway_allowlist",
      expectedRevision: 0,
      idempotencyKey: "allowlist_large_1",
      allowedModelIds: Array.from({ length: 5_000 }, (_, index) => `model_${index}_${"x".repeat(20)}`),
    });
    const post = await app.request("/api/ai/provider-settings/actions", {
      method: "POST",
      headers: { "content-type": "application/json", "content-length": String(oversizedBody.length) },
      body: oversizedBody,
    });
    expect(post.status).toBe(413);

    const deleteBody = JSON.stringify({
      expectedRevision: 0,
      idempotencyKey: "remove_large_1",
      dependencyGuard: { activeChatCount: 0, resumableChatCount: 0, harnessInstanceCount: 0 },
      confirmation: "remove_account",
      padding: "x".repeat(70_000),
    });
    const remove = await app.request("/api/ai/provider-settings/accounts/account_personal", {
      method: "DELETE",
      headers: { "content-type": "application/json", "content-length": String(deleteBody.length) },
      body: deleteBody,
    });
    expect(remove.status).toBe(413);
    expect(mutate).not.toHaveBeenCalled();
  });

  it("supports a bounded DELETE account route without conflating logout", async () => {
    const { app, mutate } = createApp();
    const response = await app.request("/api/ai/provider-settings/accounts/account_personal", {
      method: "DELETE",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        expectedRevision: 4,
        idempotencyKey: "remove_personal_1",
        dependencyGuard: { activeChatCount: 0, resumableChatCount: 0, harnessInstanceCount: 0 },
        confirmation: "remove_account",
      }),
    });
    expect(response.status).toBe(200);
    expect(mutate).toHaveBeenCalledWith({
      type: "remove_account",
      expectedRevision: 4,
      idempotencyKey: "remove_personal_1",
      accountId: "account_personal",
      dependencyGuard: { activeChatCount: 0, resumableChatCount: 0, harnessInstanceCount: 0 },
      confirmation: "remove_account",
    });
  });

  it("keeps account-deletion snapshots compatible with legacy clients", async () => {
    const configured: ProviderSettingsSnapshot = {
      ...snapshot,
      harnesses: [{
        id: "harness_claude", harness: "claude", displayName: "Claude", accentColor: null,
        enabled: false, configuredEnabled: true, version: null,
        installState: "installed", authState: "unknown", loginMethods: ["terminal"],
        recommendedLoginMethod: "terminal", connectivity: "offline", accountIds: [],
        selectedAccountId: null, accessSourceId: null,
        route: { kind: "fixed", providerId: "anthropic", modelId: "anthropic/claude-opus-5" },
        activeChatCount: 0,
      }],
    };
    const { app } = createApp({ mutate: async () => ({ kind: "snapshot", snapshot: configured }) });
    const request = {
      method: "DELETE",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        expectedRevision: 0, idempotencyKey: "remove_personal_compat",
        dependencyGuard: { activeChatCount: 0, resumableChatCount: 0, harnessInstanceCount: 0 },
        confirmation: "remove_account",
      }),
    };
    const legacy = await app.request("/api/ai/provider-settings/accounts/account_personal", request);
    expect(legacy.status).toBe(200);
    expect((await legacy.json()).snapshot.harnesses[0]).not.toHaveProperty("configuredEnabled");
    const modern = await app.request("/api/ai/provider-settings/accounts/account_personal?includeCapabilities=true", request);
    expect(modern.status).toBe(200);
    expect((await modern.json()).snapshot.harnesses[0]).toHaveProperty("configuredEnabled", true);
  });

  it("maps typed conflicts and internal failures to provider-neutral errors", async () => {
    const conflict = createApp({
      mutate: async () => {
        throw new ProviderSettingsStoreError("revision_conflict", 409, { latestRevision: 7 });
      },
    });
    const conflictResponse = await conflict.app.request("/api/ai/provider-settings/actions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        type: "set_gateway_budget",
        expectedRevision: 0,
        idempotencyKey: "budget_conflict_1",
        monthlyBudgetMicrousd: 20_000_000,
      }),
    });
    expect(conflictResponse.status).toBe(409);
    expect(await conflictResponse.json()).toEqual({
      error: { code: "revision_conflict", message: "Provider settings changed. Refresh and try again." },
      latestRevision: 7,
    });

    const failure = createApp({
      getSnapshot: async () => { throw new Error("Anthropic sk-secret at /opt/private"); },
    });
    const failedResponse = await failure.app.request("/api/ai/provider-settings");
    expect(failedResponse.status).toBe(503);
    expect(await failedResponse.json()).toEqual({
      error: { code: "provider_settings_unavailable", message: "Provider settings are unavailable." },
    });
  });
});


describe("provider Settings reserved-credit negotiation", () => {
  it.each([false, true])("negotiates Chat funding on every snapshot response: %s", async include => {
    const funded = structuredClone(snapshot);
    const usage = funded.accessSources[0]!.usage;
    if (usage.kind !== "managed_credit") throw new Error("Managed fixture required");
    Object.assign(usage, { chatAvailability: { contractVersion: 1, asOf: usage.asOf,
      eligibleBalanceMicrousd: 0, availableBalanceMicrousd: 0 } });
    const f = createApp({ getSnapshot: async () => funded, mutate: async () => ({ snapshot: funded, kind: "snapshot" }) });
    for (const [path, method, body] of [
      ["/api/ai/provider-settings", "GET", undefined],
      ["/api/ai/provider-settings/actions", "POST", { type: "set_gateway_budget", expectedRevision: 0,
        idempotencyKey: "chat_budget", monthlyBudgetMicrousd: 10_000_000 }],
      ["/api/ai/provider-settings/accounts/account1", "DELETE", { expectedRevision: 0, idempotencyKey: "chat_delete",
        dependencyGuard: { activeChatCount: 0, resumableChatCount: 0, harnessInstanceCount: 0 }, confirmation: "remove_account" }],
    ] as const) {
      const response = await f.app.request(`${path}${include ? "?includeChatFunding=true" : ""}`, { method,
        ...(body ? { headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {}) });
      expect(response.status).toBe(200);
      const result = await response.json();
      expect("chatAvailability" in (result.snapshot ?? result).accessSources[0].usage).toBe(include);
      expect("chatAvailability" in usage).toBe(true);
      expect((await f.app.request(`${path}?includeChatFunding=invalid`, { method })).status).toBe(400);
    }
  });
  it.each([false, true])("negotiates the monthly budget reason without leaking a new enum to legacy clients: %s", async include => {
    const funded = structuredClone(snapshot);
    Object.assign(funded.accessSources[0]!.readiness, { state: "unavailable", action: "contact_owner", safeReason: "budget_exceeded" });
    const f = createApp({ getSnapshot: async () => funded });
    const response = await f.app.request(`/api/ai/provider-settings${include ? "?includeChatFunding=true" : ""}`);
    expect((await response.json()).accessSources[0].readiness.safeReason).toBe(include ? "budget_exceeded" : "policy");
  });
  it.each([false, true])("negotiates enum additions on GET, POST and DELETE: %s", async include => {
    const held = structuredClone(snapshot);
    Object.assign(held.accessSources[0]!.readiness, { state: "unavailable", action: "retry", safeReason: "credit_reserved" });
    const f = createApp({ getSnapshot: async () => held, mutate: async () => ({ snapshot: held, kind: "snapshot" }) });
    const query = `?includeCapabilities=true${include ? "&includeFundingState=true" : ""}`;
    const mutations = [
      { path: "/api/ai/provider-settings", method: "GET", body: undefined },
      { path: "/api/ai/provider-settings/actions", method: "POST", body: {
        type: "set_gateway_budget", expectedRevision: 0, idempotencyKey: "reserved_state", monthlyBudgetMicrousd: 10_000_000 } },
      { path: "/api/ai/provider-settings/accounts/account1", method: "DELETE", body: {
        expectedRevision: 0, idempotencyKey: "reserved_delete", dependencyGuard: {
          activeChatCount: 0, resumableChatCount: 0, harnessInstanceCount: 0 }, confirmation: "remove_account" } },
    ];
    for (const mutation of mutations) {
      const response = await f.app.request(mutation.path + query, { method: mutation.method,
        ...(mutation.body ? { headers: { "content-type": "application/json" }, body: JSON.stringify(mutation.body) } : {}) });
      expect(response.status).toBe(200);
      const body = await response.json();
      expect((body.snapshot ?? body).accessSources[0].readiness.safeReason).toBe(include ? "credit_reserved" : "credit_required");
      expect(held.accessSources[0]!.readiness.safeReason).toBe("credit_reserved");
    }
  });
  it("rejects invalid funding capability", async () => {
    const f = createApp();
    for (const [path, method] of [["/api/ai/provider-settings", "GET"], ["/api/ai/provider-settings/actions", "POST"],
      ["/api/ai/provider-settings/accounts/account1", "DELETE"]]) {
      expect((await f.app.request(`${path}?includeFundingState=yes`, { method })).status).toBe(400);
    }
    expect(f.getSnapshot).not.toHaveBeenCalled();
    expect(f.mutate).not.toHaveBeenCalled();
  });
});

it("returns detailed allowance windows only on an owner-negotiated Settings read", async () => {
  const windows = [{ id: "seven_day", label: "Weekly", usedBasisPoints: 1200, resetsAt: null }];
  const value = structuredClone(snapshot);
  value.accessSources[0]!.usage = { kind: "subscription_allowance", authority: "provider_allowance", state: "current",
    scope: "account", usedBasisPoints: 1200, resetsAt: null, asOf: snapshot.refreshedAt, windows };
  let owner = true;
  const app = createProviderSettingsRoutes({ store: {getSnapshot: async () => structuredClone(value),
    mutate: async () => ({kind: "snapshot", snapshot: value})}, getPrincipal: () => ({userId: "owner"}),
    canReadNativeAccountMetadata: () => owner });
  const read = async (query: string) => (await (await app.request("/provider-settings" + query)).json()).accessSources[0].usage;
  expect(await read("")).not.toHaveProperty("windows");
  expect(await read("?includeAllowanceWindows=true")).toHaveProperty("windows", windows);
  expect((await app.request("/provider-settings?includeAllowanceWindows=all")).status).toBe(400);
  owner = false;
  expect(await read("?includeAllowanceWindows=true")).not.toHaveProperty("windows");
});

it("shows today's settled Matrix credit only to an owner requesting the daily reading", async () => {
  const funded = structuredClone(snapshot);
  Object.assign(funded.accessSources[0]!.usage, { spentTodayMicrousd: 600 });
  let owner = true;
  const routes = createProviderSettingsRoutes({
    store: { getSnapshot: async () => funded, mutate: vi.fn() },
    getPrincipal: () => ({ userId: "owner_123" }), canReadNativeAccountMetadata: () => owner,
  });
  const usage = async (query: string) => (await (await routes.request("/provider-settings" + query)).json()).accessSources[0].usage;
  expect(await usage("")).not.toHaveProperty("spentTodayMicrousd");
  expect(await usage("?includeDailyCreditSpend=true")).toHaveProperty("spentTodayMicrousd", 600);
  owner = false;
  expect(await usage("?includeDailyCreditSpend=true")).not.toHaveProperty("spentTodayMicrousd");
  expect((await routes.request("/provider-settings?includeDailyCreditSpend=all")).status).toBe(400);
});

it("negotiates owner OpenAI metadata on both read and mutation responses", async () => {
 const connection = { connectionId: "matrix_openai_api" as const, providerId: "openai" as const, executionKind: "direct_pi" as const, billingKind: "api_key" as const,
 revision: 0, enabled: false, credentialGeneration: null, sourceCredentialGeneration: null, state: "disconnected" as const,
 models: [], actions: ["connect" as const], checkedAt: null, staleAfter: null, supports: { rootChat: true, recipeBots: true } };
 const value = { ...snapshot, matrixOpenAiConnection: connection };
 const app = createProviderSettingsRoutes({store: { getSnapshot: async () => value, mutate: async () => ({kind: "snapshot", snapshot: value}) }, getPrincipal: () => ({userId: "owner"}), canReadNativeAccountMetadata: () => true});
 const legacy = await (await app.request("/provider-settings")).json();
 expect(legacy).not.toHaveProperty("matrixOpenAiConnection");
 expect(z.object(Object.fromEntries(Object.entries(ProviderSettingsSnapshotSchema.shape).filter(([key]) => key !== "matrixOpenAiConnection"))).strict().safeParse(legacy).success).toBe(true);
 expect((await (await app.request("/provider-settings?includeMatrixOpenAiConnection=true")).json()).matrixOpenAiConnection).toEqual(connection);
 expect((await app.request("/provider-settings?includeMatrixOpenAiConnection=invalid")).status).toBe(400);
 const body = {type: "set_gateway_budget", expectedRevision: 0, idempotencyKey: "openai-projection", monthlyBudgetMicrousd: 0};
 const request = {method: "POST", headers: {"content-type": "application/json"}, body: JSON.stringify(body)};
 expect((await (await app.request("/provider-settings/actions", request)).json()).snapshot).not.toHaveProperty("matrixOpenAiConnection");
 expect((await (await app.request("/provider-settings/actions?includeMatrixOpenAiConnection=true", request)).json()).snapshot.matrixOpenAiConnection).toEqual(connection);
});
