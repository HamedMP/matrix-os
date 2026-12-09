import { describe, expect, it, vi } from "vitest";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ProviderSettingsSnapshot } from "@matrix-os/contracts";
import {
  createCodingHarnessCredentialResolver,
} from "../../packages/gateway/src/coding-agents/harness-credentials.js";

function snapshot(
  harness: "pi" | "opencode",
  accessSourceId: "matrix_included" | "owner_anthropic_key" | "owner_anthropic_profile",
): ProviderSettingsSnapshot {
  const ownerSource = accessSourceId !== "matrix_included";
  return {
    contractVersion: 1,
    projectionOf: { contract: "AiProviderSnapshotV3", contractVersion: 3, revision: "providers_test" },
    revision: 1,
    refreshedAt: "2026-08-31T00:00:00.000Z",
    access: { mode: "writable" },
    supportedActions: [],
    modelProviders: [],
    accessSources: [{
      id: accessSourceId,
      kind: ownerSource ? "provider_account" : "matrix_gateway",
      fundingKind: accessSourceId === "matrix_included"
        ? "matrix_included"
        : accessSourceId === "owner_anthropic_key"
          ? "owner_api_key"
          : "owner_subscription",
      providerId: "anthropic",
      accountId: ownerSource ? "owner_anthropic" : null,
      displayName: ownerSource ? "Owner Anthropic" : "Matrix AI",
      readiness: {
        state: "ready",
        checkedAt: "2026-08-31T00:00:00.000Z",
        staleAfter: "2026-08-31T00:05:00.000Z",
        action: "none",
        safeReason: null,
      },
      eligibleModelIds: ["claude-sonnet-5"],
      usage: {
        kind: "unavailable",
        authority: "unavailable",
        state: "not_applicable",
        scope: ownerSource ? "account" : "owner_entitlement",
        reason: "provider_does_not_report",
        asOf: null,
      },
    }],
    accounts: [],
    harnesses: [{
      id: `harness_${harness}`,
      harness,
      displayName: harness === "pi" ? "Pi" : "OpenCode",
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
      accessSourceId,
      route: { kind: "configurable", providerId: "anthropic", modelId: "claude-sonnet-5" },
      activeChatCount: 0,
    }],
    gatewayPolicy: null,
  };
}

describe("coding harness credential resolution", () => {
  it.each(["pi", "opencode"] as const)("maps %s's managed GLM route to only OpenAI-compatible lease credentials", async (harness) => {
    const value = snapshot(harness, "matrix_included");
    value.accessSources[0] = { ...value.accessSources[0]!, id: "matrix_cloudflare", providerId: "cloudflare", eligibleModelIds: ["@cf/zai-org/glm-5.3-flash"] };
    value.harnesses[0]!.accessSourceId = "matrix_cloudflare";
    value.harnesses[0]!.route = { kind: "configurable", providerId: "cloudflare", modelId: "@cf/zai-org/glm-5.3-flash" };
    const resolveCredentialLaunch = vi.fn(async () => ({ env: {
      ANTHROPIC_API_KEY: "lease-token", ANTHROPIC_BASE_URL: "https://relay.example.test/",
      DATABASE_URL: "postgres://private",
    } }));
    const resolver = createCodingHarnessCredentialResolver({
      harness, homePath: "/home/matrix/home", settings: { getSnapshot: async () => value }, resolveCredentialLaunch,
    });
    expect(await resolver()).toEqual({ env: { OPENAI_API_KEY: "lease-token", OPENAI_BASE_URL: "https://relay.example.test/v1" } });
    expect(resolveCredentialLaunch.mock.calls[0]?.[2]).toBe("matrix_included");
  });
  it.each([
    ["pi", ".pi/agent/auth.json"],
    ["opencode", ".local/share/opencode/auth.json"],
  ] as const)("uses %s's owner-local Terminal login when no Settings route exists", async (harness, relativePath) => {
    const homePath = await mkdtemp(join(tmpdir(), `native-${harness}-auth-`));
    const authPath = join(homePath, relativePath);
    await mkdir(join(authPath, ".."), { recursive: true });
    await writeFile(authPath, "{\"configured\":true}\n", { mode: 0o600 });
    const value = snapshot(harness, "matrix_included");
    value.harnesses = [];
    const resolveCredentialLaunch = vi.fn();
    try {
      const resolver = createCodingHarnessCredentialResolver({
        harness,
        homePath,
        settings: { getSnapshot: async () => value },
        resolveCredentialLaunch,
      });

      await expect(resolver()).resolves.toEqual({ env: {} });
      expect(resolveCredentialLaunch).not.toHaveBeenCalled();
    } finally {
      await rm(homePath, { recursive: true, force: true });
    }
  });

  it("resolves the unique enabled harness through its exact access source", async () => {
    const resolveCredentialLaunch = vi.fn(async (_home: string, _env: NodeJS.ProcessEnv, source: string) => ({
      env: {
        ANTHROPIC_API_KEY: source === "matrix_included" ? "lease-token" : "wrong",
        ANTHROPIC_BASE_URL: "https://relay.example.test",
        UPGRADE_TOKEN: "must-not-reach-adapter",
      },
      fundedRunTimeoutMs: 120_000,
    }));
    const resolver = createCodingHarnessCredentialResolver({
      harness: "pi",
      homePath: "/home/matrix/home",
      settings: { getSnapshot: async () => snapshot("pi", "matrix_included") },
      resolveCredentialLaunch,
      baseEnv: { UPGRADE_TOKEN: "platform-secret" },
    });

    await expect(resolver()).resolves.toEqual({
      env: {
        ANTHROPIC_API_KEY: "lease-token",
        ANTHROPIC_BASE_URL: "https://relay.example.test",
      },
      maxRunMs: 120_000,
    });
    expect(resolveCredentialLaunch).toHaveBeenCalledWith(
      "/home/matrix/home",
      { UPGRADE_TOKEN: "platform-secret" },
      "matrix_included",
      undefined,
      { requestClass: "interactive" },
    );
  });

  it("fails closed for duplicate profiles, mismatched vendors, and non-portable Claude login", async () => {
    const base = snapshot("opencode", "owner_anthropic_key");
    const duplicate = { ...base, harnesses: [...base.harnesses, { ...base.harnesses[0]!, id: "harness_other" }] };
    const mismatched = snapshot("opencode", "owner_anthropic_key");
    mismatched.harnesses[0]!.route = { kind: "configurable", providerId: "openai", modelId: "gpt-5" };
    const profile = snapshot("opencode", "owner_anthropic_profile");

    for (const value of [duplicate, mismatched, profile]) {
      const resolver = createCodingHarnessCredentialResolver({
        harness: "opencode",
        homePath: "/home/matrix/home",
        settings: { getSnapshot: async () => value },
        resolveCredentialLaunch: vi.fn(),
      });
      await expect(resolver()).rejects.toThrow("Selected coding harness access is unavailable");
    }
  });

  it("does not return unrelated process credentials", async () => {
    const resolver = createCodingHarnessCredentialResolver({
      harness: "pi",
      homePath: "/home/matrix/home",
      settings: { getSnapshot: async () => snapshot("pi", "owner_anthropic_key") },
      resolveCredentialLaunch: async () => ({
        env: {
          ANTHROPIC_API_KEY: "owner-key",
          DATABASE_URL: "postgres://private",
          MATRIX_FUNDED_AI_RUNTIME_TOKEN: "private",
        },
      }),
    });

    expect(await resolver()).toEqual({ env: { ANTHROPIC_API_KEY: "owner-key" } });
  });

  it("uses a harness-owned profile without injecting or resolving provider secrets", async () => {
    const value = snapshot("opencode", "matrix_included");
    value.modelProviders = [{
      id: "baseten",
      displayName: "Baseten",
      models: [{ id: "baseten:zai-org/GLM-5.3", displayName: "GLM-5.3", enabled: true }],
    }];
    value.accessSources = [{
      ...value.accessSources[0]!,
      id: "harness_opencode_baseten",
      kind: "harness_profile",
      harness: "opencode",
      fundingKind: "owner_account",
      providerId: "baseten",
      accountId: null,
      displayName: "OpenCode account",
      eligibleModelIds: ["baseten:zai-org/GLM-5.3"],
    }];
    Object.assign(value.harnesses[0]!, {
      accessSourceId: "harness_opencode_baseten",
      route: { kind: "configurable", providerId: "baseten", modelId: "baseten:zai-org/GLM-5.3" },
    });
    const resolveCredentialLaunch = vi.fn();
    const resolver = createCodingHarnessCredentialResolver({
      harness: "opencode",
      homePath: "/home/matrix/home",
      settings: { getSnapshot: async () => value },
      resolveCredentialLaunch,
    });

    await expect(resolver()).resolves.toEqual({ env: {} });
    expect(resolveCredentialLaunch).not.toHaveBeenCalled();
  });
});

// Execution side of the keyless OpenCode rule: a free model runs with no auth.json and an unknown auth state.
describe("free OpenCode models", () => {
  it("runs a free OpenCode route without a sign-in or a fresh observation", async () => {
    const value = snapshot("opencode", "matrix_included");
    value.accessSources = [{
      ...value.accessSources[0]!,
      id: "harness_opencode_opencode", kind: "harness_profile", harness: "opencode", fundingKind: "owner_account",
      providerId: "opencode", accountId: null, displayName: "OpenCode account", eligibleModelIds: ["opencode:big-pickle"],
      readiness: { state: "unknown", checkedAt: null, staleAfter: null, action: "retry", safeReason: "unknown" },
      localObservation: { state: "not_required", checkedAt: "2026-12-09T17:00:00.000Z", staleAfter: "2026-12-09T17:00:05.000Z" },
    }];
    Object.assign(value.harnesses[0]!, {
      accessSourceId: "harness_opencode_opencode", authState: "unknown", connectivity: "offline",
      route: { kind: "configurable", providerId: "opencode", modelId: "opencode:big-pickle" },
    });
    const resolveCredentialLaunch = vi.fn();
    const resolver = createCodingHarnessCredentialResolver({
      harness: "opencode", homePath: "/home/matrix/home", settings: { getSnapshot: async () => value }, resolveCredentialLaunch,
      now: () => new Date("2026-12-09T18:00:00.000Z"),
    });
    await expect(resolver()).resolves.toEqual({ env: {} });
    expect(resolveCredentialLaunch).not.toHaveBeenCalled();
  });
});
