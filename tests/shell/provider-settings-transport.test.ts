// @vitest-environment jsdom

import { FUNDED_AI_READINESS_TIMEOUTS } from "@matrix-os/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ProviderSettingsSnapshotSchema } from "@matrix-os/contracts";

vi.mock("@matrix-os/ui", async () => ({
  ...await import("../../packages/ui/src/provider-projection-paths"),
  ...await import("../../packages/ui/src/agents-providers/provider-settings-stream"),
  ProviderSettingsTransportError: class ProviderSettingsTransportError extends Error {
    constructor(readonly code: string) {
      super("Provider settings are unavailable.");
      this.name = "ProviderSettingsTransportError";
    }
  },
}));

import {
  createProviderSettingsTransport,
  ProviderSettingsTransportError,
} from "../../shell/src/lib/provider-settings-transport.js";
import { PROVIDER_SETTINGS_CHANGED_EVENT } from "../../shell/src/lib/canonical-provider-setup.js";

const snapshot = ProviderSettingsSnapshotSchema.parse({
  contractVersion: 1,
  projectionOf: { contract: "AiProviderSnapshotV3", contractVersion: 3, revision: 4 },
  revision: 2,
  refreshedAt: "2026-08-30T10:00:00.000Z",
  access: { mode: "read_only", reason: "runtime_unavailable" },
  supportedActions: [],
  harnessCatalog: [
    { harness: "hermes", displayName: "Hermes", installState: "missing", available: false, runnable: false, setupAction: "none", safeReason: "runtime_not_supported" },
    { harness: "openclaw", displayName: "OpenClaw", installState: "missing", available: false, runnable: false, setupAction: "none", safeReason: "runtime_not_supported" },
    { harness: "pi", displayName: "Pi", installState: "missing", available: false, runnable: false, setupAction: "none", safeReason: "runtime_not_supported" },
    { harness: "opencode", displayName: "OpenCode", installState: "missing", available: false, runnable: false, setupAction: "none", safeReason: "runtime_not_supported" },
  ],
  modelProviders: [{
    id: "anthropic",
    displayName: "Anthropic",
    models: [{ id: "claude-opus-5", displayName: "Claude Opus 5", enabled: true }],
  }],
  accessSources: [{
    id: "matrix_included",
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
    eligibleModelIds: ["claude-opus-5"],
    usage: {
      kind: "unavailable",
      authority: "unavailable",
      state: "unavailable",
      scope: "owner_entitlement",
      reason: "ledger_not_available",
      asOf: null,
    },
  }],
  accounts: [],
  harnesses: [{
    id: "harness_kernel",
    harness: "claude",
    displayName: "Claude",
    accentColor: null,
    enabled: true,
    version: null,
    installState: "installed",
    authState: "authenticated",
    loginMethods: ["terminal"],
    recommendedLoginMethod: "terminal",
    connectivity: "online",
    accountIds: [],
    selectedAccountId: null,
    accessSourceId: "matrix_included",
    route: { kind: "fixed", providerId: "anthropic", modelId: "claude-opus-5" },
    activeChatCount: 0,
  }],
  gatewayPolicy: {
    accessSourceId: "matrix_included",
    monthlyBudgetMicrousd: null,
    allowedModelIds: ["claude-opus-5"],
    topUpEnabled: false,
  },
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("provider settings shell transport", () => {
  it("accepts a verified JSON snapshot when the selected gateway predates discovery streams", async () => {
    const fetcher = vi.fn(async () => Response.json(snapshot));
    const show = vi.fn();
    const transport = createProviderSettingsTransport({ gatewayUrl: "https://selected.example", fetcher });
    await expect(transport.getProgressiveSnapshot(new AbortController().signal, show)).resolves.toEqual(snapshot);
    expect(show).not.toHaveBeenCalled();
    expect(fetcher).toHaveBeenCalledWith(expect.stringContaining("https://selected.example/api/ai/provider-settings"),
      expect.objectContaining({ headers: { Accept: "text/event-stream" }, cache: "no-store" }));
  });
  it("loads and schema-validates a bounded no-store snapshot from the active gateway", async () => {
    const timeout = vi.spyOn(AbortSignal, "timeout");
    const fetcher = vi.fn(async () => Response.json(snapshot));
    const transport = createProviderSettingsTransport({ fetcher });

    await expect(transport.getSnapshot()).resolves.toEqual(snapshot);
    expect(fetcher).toHaveBeenCalledWith(
      `${window.location.origin}/api/ai/provider-settings?includeCapabilities=true&includeFundingState=true&includeChatFunding=true&includeModelCapabilities=true&includeMatrixModelInventory=true&includeAccountDetails=true&includeMatrixAnthropicConnection=true&includeMatrixOpenAiConnection=true&includeClaudeAccountDetails=true&includeUpstreamPreference=true&includeAllowanceWindows=true&includeDailyCreditSpend=true&includeHarnessDiscovery=true&includeHarnessDiscoverySafety=true`,
      expect.objectContaining({ cache: "no-store", signal: expect.any(AbortSignal) }),
    );
    expect(timeout).toHaveBeenCalledWith(FUNDED_AI_READINESS_TIMEOUTS.rendererRequestMs);
  });

  it("invalidates the shared Provider catalog only after a successful mutation", async () => {
    const timeout = vi.spyOn(AbortSignal, "timeout");
    const changed = vi.fn();
    window.addEventListener(PROVIDER_SETTINGS_CHANGED_EVENT, changed);
    const fetcher = vi.fn(async () => Response.json({ kind: "snapshot", snapshot }));
    const transport = createProviderSettingsTransport({ fetcher });

    await expect(transport.mutate({
      type: "set_gateway_budget",
      expectedRevision: 2,
      idempotencyKey: "budget_success",
      monthlyBudgetMicrousd: 2_000_000,
    })).resolves.toEqual({ kind: "snapshot", snapshot });
    expect(changed).toHaveBeenCalledOnce();
    expect(timeout).toHaveBeenCalledWith(10_000);

    window.removeEventListener(PROVIDER_SETTINGS_CHANGED_EVENT, changed);
  });

  it("forces new health checks only for an explicit refresh", async () => {
    const fetcher = vi.fn(async () => Response.json(snapshot));
    await createProviderSettingsTransport({ fetcher }).getSnapshot(undefined, { refresh: true });
    expect(fetcher).toHaveBeenCalledWith(
      `${window.location.origin}/api/ai/provider-settings?includeCapabilities=true&includeFundingState=true&includeChatFunding=true&includeModelCapabilities=true&includeMatrixModelInventory=true&includeAccountDetails=true&includeMatrixAnthropicConnection=true&includeMatrixOpenAiConnection=true&includeClaudeAccountDetails=true&includeUpstreamPreference=true&includeAllowanceWindows=true&includeDailyCreditSpend=true&includeHarnessDiscovery=true&includeHarnessDiscoverySafety=true&refresh=true`, expect.any(Object),
    );
  });

  it("validates mutation inputs and responses without exposing upstream details", async () => {
    const fetcher = vi.fn(async () => new Response("Anthropic sk-secret at /opt/private", { status: 503 }));
    const transport = createProviderSettingsTransport({ fetcher });
    await expect(transport.mutate({ type: "bad_action" })).rejects.toEqual(
      expect.objectContaining({ code: "invalid_request", message: "Provider settings are unavailable." }),
    );
    expect(fetcher).not.toHaveBeenCalled();

    await expect(transport.mutate({
      type: "set_gateway_budget",
      expectedRevision: 2,
      idempotencyKey: "budget_1",
      monthlyBudgetMicrousd: 2_000_000,
    })).rejects.toBeInstanceOf(ProviderSettingsTransportError);
    await expect(transport.mutate({
      type: "set_gateway_budget",
      expectedRevision: 2,
      idempotencyKey: "budget_2",
      monthlyBudgetMicrousd: 2_000_000,
    })).rejects.not.toThrow(/Anthropic|secret|private/i);
  });

  it("rejects oversized or malformed successful responses", async () => {
    const oversized = vi.fn(async () => new Response("x".repeat(1_100_000), {
      headers: { "content-length": "1100000" },
    }));
    await expect(createProviderSettingsTransport({ fetcher: oversized }).getSnapshot())
      .rejects.toEqual(expect.objectContaining({ code: "invalid_response" }));

    const malformed = vi.fn(async () => Response.json({ ...snapshot, revision: "not-a-number" }));
    await expect(createProviderSettingsTransport({ fetcher: malformed }).getSnapshot())
      .rejects.toEqual(expect.objectContaining({ code: "invalid_response" }));
  });

  it("preserves only allowlisted conflict codes from bounded error bodies", async () => {
    const conflict = vi.fn(async () => Response.json({
      error: { code: "revision_conflict", message: "Anthropic sk-secret at /opt/private" },
    }, { status: 409 }));
    const transport = createProviderSettingsTransport({ fetcher: conflict });

    await expect(transport.mutate({
      type: "set_gateway_budget",
      expectedRevision: 2,
      idempotencyKey: "budget_conflict",
      monthlyBudgetMicrousd: 2_000_000,
    })).rejects.toEqual(expect.objectContaining({
      code: "revision_conflict",
      message: "Provider settings are unavailable.",
    }));

    const unknown = vi.fn(async () => Response.json({
      error: { code: "database_failed", message: "/private/db" },
    }, { status: 500 }));
    await expect(createProviderSettingsTransport({ fetcher: unknown }).getSnapshot())
      .rejects.toEqual(expect.objectContaining({ code: "unavailable" }));
  });
});

describe("scoped managed credit transport", () => {
  it.each([404, 405, 401, 403])("classifies HTTP%s without a full-read fallback or error-body dependence", async status => {
    const response = new Response("old gateway or forbidden", { status });
    const cancel = vi.spyOn(response.body!, "cancel");
    const fetcher = vi.fn().mockResolvedValue(response);
    const transport = createProviderSettingsTransport({ fetcher });
    await expect(transport.getManagedCredit(new AbortController().signal)).rejects.toMatchObject({ code: status === 404 || status === 405 ? "managed_credit_unsupported" : "managed_credit_unauthorized" });
    expect(fetcher).toHaveBeenCalledTimes(1); expect(cancel).toHaveBeenCalledOnce();
    expect(fetcher.mock.calls[0]?.[0]).toContain("/api/ai/provider-settings/managed-credit");
    expect(fetcher.mock.calls[0]?.[1]).toMatchObject({ cache: "no-store" });
  });
  it("validates and bounds quiet responses without broadcasting provider changes", async () => {
    const { observation } = await import("../ui/provider-managed-credit-fixture");
    const changed = vi.fn(); window.addEventListener(PROVIDER_SETTINGS_CHANGED_EVENT, changed);
    try {
      const response = observation(); const fetcher = vi.fn().mockResolvedValueOnce(Response.json(response)).mockResolvedValueOnce(new Response(" ".repeat(16 * 1024 + 1)))
        .mockResolvedValueOnce(new Response("{}", { headers: { "content-length": String(16 * 1024 + 1) } }));
      const transport = createProviderSettingsTransport({ fetcher });
      expect(await transport.getManagedCredit(new AbortController().signal, true)).toEqual(response);
      expect(fetcher.mock.calls[0]?.[0]).toContain("/managed-credit?includeDailyCreditSpend=true");
      await expect(transport.getManagedCredit()).rejects.toMatchObject({ code: "invalid_response" });
      await expect(transport.getManagedCredit()).rejects.toMatchObject({ code: "invalid_response" });
      expect(changed).not.toHaveBeenCalled();
    } finally { window.removeEventListener(PROVIDER_SETTINGS_CHANGED_EVENT, changed); }
  });
});
