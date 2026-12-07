import { createChatProviderCatalogService, validateChatProviderSelection } from "../../packages/gateway/src/chat/provider-catalog.js";
import { managedPiChatInstances } from "../../packages/gateway/src/chat/managed-chat-catalog.js";
import { resolveManagedPiSelection } from "../../packages/gateway/src/chat/managed-pi-route.js";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AiProviderSnapshotV3Schema, type AiProviderSnapshotV3, type AiProviderReadiness } from "@matrix-os/contracts";
import {
  AiProviderService,
  type AiProviderHealthProbe,
} from "../../packages/gateway/src/ai-providers/service.js";
import { initialProviderSettingsConfiguration } from "../../packages/gateway/src/ai-providers/provider-settings-persistence.js";
import { projectProviderSettings } from "../../packages/gateway/src/ai-providers/provider-settings-projector.js";
import { projectMatrixModelInventory } from "../../packages/gateway/src/ai-providers/provider-matrix-model-inventory.js";
import type { MatrixFundedCredentialProvider } from "../../packages/gateway/src/funded-ai-credential-manager.js";
import { createAgentLauncher } from "../../packages/gateway/src/agent-launcher.js";
import type { GenericHarnessModelCatalogReader } from "../../packages/gateway/src/ai-providers/generic-harness-model-catalog.js";
import { CODEX_VERIFIED_VERSION } from "../../packages/contracts/src/index.js";

const NOW = new Date("2026-08-29T21:00:00.000Z");

function fundedProvider(): MatrixFundedCredentialProvider {
  return {
    enabled: true,
    maxRunMs: 600_000,
    getCredential: async () => { throw new Error("readiness must not acquire a credential"); },
    invalidate: () => {},
    close: () => {},
  };
}

describe("AiProviderService", () => {
  let homePath: string;

  beforeEach(async () => {
    homePath = await mkdtemp(join(tmpdir(), "ai-provider-service-"));
    await mkdir(join(homePath, "system"), { recursive: true });
  });

  afterEach(async () => {
    await rm(homePath, { recursive: true, force: true });
  });

  function createService(options: {
    nativeHarnessCatalogReader?: GenericHarnessModelCatalogReader;
    platformKey?: string;
    fundedEnabled?: boolean;
    healthProbe?: AiProviderHealthProbe;
    healthTimeoutMs?: number;
    driverInventory?: () => Promise<AiProviderSnapshotV3["drivers"]>;
    codexNativeKeyReadiness?: () => Promise<AiProviderReadiness | null>;
    codexLocalObservation?: () => Promise<{
      accessSourceId: string;
      state: "present_unverified" | "absent" | "unknown";
      checkedAt: string | null;
      staleAfter: string | null;
    }>;
  } = {}) {
    return new AiProviderService({
      homePath,
      nativeHarnessCatalogReader: options.nativeHarnessCatalogReader,
      env: options.platformKey ? {
        ANTHROPIC_API_KEY: options.platformKey,
        MATRIX_FUNDED_AI_ENABLED: options.fundedEnabled === false ? "0" : "1",
      } : {},
      fundedCredentialProvider: options.platformKey && options.fundedEnabled !== false
        ? fundedProvider()
        : undefined,
      now: () => NOW,
      fundedReadinessReader: { read: async () => ({
        readiness: { state: "ready", checkedAt: NOW.toISOString(), staleAfter: new Date(NOW.getTime() + 30_000).toISOString(), action: "none", safeReason: null },
        allowedModelIds: ["claude-sonnet-5"],
      }) },
      healthProbe: options.healthProbe,
      healthTimeoutMs: options.healthTimeoutMs,
      driverInventory: options.driverInventory === undefined
        ? undefined
        : async () => options.driverInventory!(),
      codexLocalObservation: options.codexLocalObservation,
      codexNativeKeyReadiness: options.codexNativeKeyReadiness,
    });
  }

  it.each([
    { sourceId: "owner_openai_profile", checkedAt: NOW.toISOString(), staleAfter: new Date(NOW.getTime() + 5_000).toISOString(), expected: "present_unverified" },
    { sourceId: "other_source", checkedAt: NOW.toISOString(), staleAfter: new Date(NOW.getTime() + 5_000).toISOString(), expected: "unknown" },
    { sourceId: "owner_openai_profile", checkedAt: NOW.toISOString(), staleAfter: new Date(NOW.getTime() - 1).toISOString(), expected: "unknown" },
    { sourceId: "owner_openai_profile", checkedAt: new Date(NOW.getTime() + 1).toISOString(), staleAfter: new Date(NOW.getTime() + 5_000).toISOString(), expected: "unknown" },
  ] as const)("projects only a fresh, source-matched Codex local observation: $expected ($sourceId)", async ({ sourceId, checkedAt, staleAfter, expected }) => {
    const service = createService({
      driverInventory: async () => [{
        id: "codex", displayName: "Codex", kind: "cli", installState: "installed",
        health: "unknown", capabilities: ["tools", "resume", "reasoning"], setupActions: [],
      }],
      codexLocalObservation: async () => ({
        accessSourceId: sourceId, state: "present_unverified", checkedAt, staleAfter,
      }),
    });
    try {
      const snapshot = await service.getSnapshot();
      const source = snapshot.accessSources.find((item) => item.id === "owner_openai_profile");
      expect(source?.localObservation?.state).toBe(expected);
      expect(source?.state).toBe("unknown");
      expect(snapshot.accounts.find((item) => item.id === "owner_codex")?.state).toBe("unknown");
      expect(snapshot.instances.find((item) => item.driverId === "codex")?.readiness.state).toBe("unknown");
      expect(snapshot.active.providerInstanceId).toBeNull();
      expect(AiProviderSnapshotV3Schema.safeParse(snapshot).success).toBe(true);
    } finally {
      service.close();
    }
  });

  it("returns a generic unverified Codex observation when the bounded local probe fails", async () => {
    const service = createService({
      driverInventory: async () => [{
        id: "codex", displayName: "Codex", kind: "cli", installState: "installed",
        health: "unknown", capabilities: ["tools", "resume", "reasoning"], setupActions: [],
      }],
      codexLocalObservation: async () => { throw new Error("private credential material"); },
    });
    try {
      const snapshot = await service.getSnapshot();
      expect(snapshot.accessSources.find((item) => item.id === "owner_openai_profile")?.localObservation?.state).toBe("unknown");
      expect(JSON.stringify(snapshot)).not.toContain("private credential material");
    } finally {
      service.close();
    }
  });

  it("carries the real owner-scoped Codex probe into V3 without promoting remote readiness", async () => {
    const executable = "/tmp/fixture-codex-bin";
    const runCommand = vi.fn(async (command: string, args: string[], options: { env?: Record<string, string> }) => {
      if (command !== executable) {
        return { stdout: args[0] === "--version" ? "claude 1.0.0\n" : "ok\n", stderr: "" };
      }
      expect(options.env?.HOME).toBe(homePath);
      return { stdout: args[0] === "--version"
        ? `codex-cli ${CODEX_VERIFIED_VERSION}\n`
        : "Logged in using ChatGPT\n", stderr: "" };
    });
    const launcher = createAgentLauncher({
      runCommand, cwd: homePath, runtimeHome: homePath, codexExecutable: executable,
      now: () => NOW.getTime(),
    });
    const service = createService({
      driverInventory: async () => [{
        id: "codex", displayName: "Codex", kind: "cli", installState: "installed",
        health: "unknown", capabilities: ["tools", "resume", "reasoning"], setupActions: [],
      }],
      codexLocalObservation: () => launcher.observeCodexLocalCredential({
        executable, runtimeHome: homePath, codexHome: process.env.CODEX_HOME,
        accessSourceId: "owner_openai_profile",
      }),
    });
    try {
      const snapshot = await service.getSnapshot();
      expect(snapshot.accessSources.find((item) => item.id === "owner_openai_profile")?.localObservation)
        .toMatchObject({ state: "present_unverified", checkedAt: NOW.toISOString() });
      expect(snapshot.accounts.find((item) => item.id === "owner_codex")?.state).toBe("unknown");
      expect(snapshot.instances.find((item) => item.driverId === "codex")?.readiness.state).toBe("unknown");
      const settings = await projectProviderSettings({
        canonical: snapshot, config: initialProviderSettingsConfiguration(snapshot),
        now: NOW, supportedActions: [],
      });
      expect(settings.accessSources.find((item) => item.id === "owner_openai_profile")?.localObservation?.state)
        .toBe("present_unverified");
      expect(settings.accounts.find((item) => item.id === "owner_codex")?.authState).toBe("unknown");
      expect(runCommand).toHaveBeenCalledWith(executable, ["login", "status"], expect.any(Object));
    } finally {
      service.close();
    }
  });

  it("requires an authoritative readiness reader even when funded credentials are configured", async () => {
    const service = new AiProviderService({ homePath, fundedCredentialProvider: fundedProvider() });
    const snapshot = await service.getSnapshot();
    expect(snapshot.accessSources.find((source) => source.id === "matrix_included"))
      .toMatchObject({ state: "unknown", eligibleModelIds: [] });
    expect(snapshot.active.providerInstanceId).toBeNull();
    service.close();
  });

  it("resolves ordinary Matrix Chat without waiting for unrelated native discovery", async () => {
    const held = Promise.withResolvers<AiProviderSnapshotV3["drivers"]>();
    const driverInventory = vi.fn(() => held.promise);
    const codexLocalObservation = vi.fn(async () => ({ accessSourceId: "owner_openai_profile", state: "absent" as const, checkedAt: null, staleAfter: null }));
    const getCatalog = vi.fn(async () => ({ providers: [], accessSources: [], failures: [] }));
    const codexNativeKeyReadiness = vi.fn(async () => null);
    const service = createService({ platformKey: "platform-test", driverInventory, codexLocalObservation,
      codexNativeKeyReadiness, nativeHarnessCatalogReader: { getCatalog } });
    const clock = vi.spyOn(Date, "now").mockReturnValue(NOW.getTime());
    const request = resolveManagedPiSelection({ instanceId: "matrix_pi_default", model: "claude-sonnet-5" }, "owner", { providers: service });
    try {
      const result = await Promise.race([request, new Promise<null>(resolve => setTimeout(() => resolve(null), 100))]);
      expect(result).not.toBeNull();
      expect(result).toMatchObject({ accessSourceId: "matrix_included",
        route: { api: "anthropic-messages", modelId: "claude-sonnet-5" } });
      expect(driverInventory).not.toHaveBeenCalled(); expect(codexLocalObservation).not.toHaveBeenCalled();
      expect(getCatalog).not.toHaveBeenCalled();
      expect(codexNativeKeyReadiness).not.toHaveBeenCalled();
    } finally { held.resolve([]); await request; service.close(); clock.mockRestore(); }
  });

  it("retains native OpenAI key observation in a complete Settings snapshot", async () => {
    const codexNativeKeyReadiness = vi.fn(async (): Promise<AiProviderReadiness> => ({
      state: "ready", checkedAt: NOW.toISOString(), staleAfter: null, action: "none", safeReason: null,
    }));
    const service = createService({ codexNativeKeyReadiness });
    try {
      const result = await service.getSnapshot();
      expect(codexNativeKeyReadiness).toHaveBeenCalledOnce();
      expect(result.accessSources.find(source => source.id === "owner_openai_profile"))
        .toMatchObject({ state: "ready", fundingKind: "owner_api_key", displayName: "OpenAI API key" });
    } finally { service.close(); }
  });

  it("routes a customer's Bedrock-ready Opus through Matrix Pi with the Bedrock protocol", async () => {
    const model = "claude-opus-5";
    const service = new AiProviderService({ homePath, fundedCredentialProvider: fundedProvider(), now: () => NOW,
      fundedReadinessReader: { read: async () => ({
        readiness: { state: "ready", checkedAt: NOW.toISOString(),
          staleAfter: new Date(NOW.getTime() + 30_000).toISOString(), action: "none", safeReason: null },
        allowedModelIds: [model], effectiveBedrockModelIds: [`anthropic/${model}`],
      }) },
    });
    const clock = vi.spyOn(Date, "now").mockReturnValue(NOW.getTime());
    try {
      const snapshot = AiProviderSnapshotV3Schema.parse(await service.getSnapshot());
      expect(snapshot.upstreamPreference).toBeUndefined();
      await expect(resolveManagedPiSelection({ instanceId: "matrix_pi_default", model }, "owner_customer", {
        providers: service,
      })).resolves.toMatchObject({ accessSourceId: "matrix_included", route: {
        api: "openai-completions", modelId: model, input: ["text"],
      } });
      expect(snapshot.models.find(entry => entry.id === model)?.dataPolicies).toContainEqual({
        accessSourceId: "matrix_included", route: "matrix_relay", disclosureKey: "matrix-aws-bedrock",
      });
    } finally { service.close(); clock.mockRestore(); }
  });

  describe("managed model visibility", () => {
    const bedrock = "bedrock/openai.gpt-oss-120b-1:0";
    const cloudflare = "@cf/openai/gpt-oss-120b";
    const sonnet = "claude-sonnet-5";
    type ModelId = typeof bedrock | typeof cloudflare | typeof sonnet;
    const discoverable: ModelId[] = [bedrock, cloudflare, sonnet];

    it.each<{
      catalog: string;
      developer?: NonNullable<AiProviderSnapshotV3["upstreamPreference"]>["selectedUpstream"];
      ready: ModelId[];
      bedrockReady: string[];
      visible: ModelId[];
    }>([
      { catalog: "customer Bedrock only", ready: [bedrock], bedrockReady: [bedrock], visible: [bedrock] },
      { catalog: "customer mixed", ready: [bedrock, cloudflare], bedrockReady: [bedrock], visible: discoverable },
      { catalog: "customer Cloudflare fallback", ready: [cloudflare], bedrockReady: [], visible: [cloudflare, sonnet] },
      { catalog: "developer Bedrock only", developer: "aws_bedrock",
        ready: [bedrock], bedrockReady: [bedrock], visible: discoverable },
      { catalog: "developer Cloudflare", developer: "cloudflare",
        ready: [cloudflare, sonnet], bedrockReady: [], visible: discoverable },
      { catalog: "developer Bedrock Sonnet", developer: "aws_bedrock",
        ready: [bedrock, sonnet], bedrockReady: [bedrock, `anthropic/${sonnet}`], visible: discoverable },
    ])("shows the $catalog models in Chat and Settings", async ({ developer, ready, bedrockReady, visible }) => {
      const checkedAt = NOW.toISOString();
      const staleAfter = new Date(NOW.getTime() + 30_000).toISOString();
      const service = new AiProviderService({ homePath, fundedCredentialProvider: fundedProvider(), now: () => NOW,
        fundedReadinessReader: { read: async () => ({
          readiness: { state: "ready", checkedAt, staleAfter, action: "none", safeReason: null },
          allowedModelIds: ready, discoverableModelIds: discoverable, effectiveBedrockModelIds: bedrockReady,
          ...(developer ? { upstreamPreference: { selectedUpstream: developer, effectiveUpstream: developer,
            effectiveBedrockModelIds: bedrockReady, revision: 1, updatedAt: checkedAt, validThrough: staleAfter } } : {}),
        }) },
      });
      try {
        const snapshot = await service.getSnapshot();
        const picker = managedPiChatInstances(snapshot, NOW.getTime())[0]!;
        const inventory = projectMatrixModelInventory(snapshot, {
          enabled: true, globalRevision: 1, runtimeRevision: 1, allowedModelIds: discoverable,
          monthlyBudgetMicrousd: 500_000, checkedAt, staleAfter,
        });
        const labels = {
          [bedrock]: developer ? "GPT-OSS 120B · Bedrock" : "GPT-OSS 120B",
          [cloudflare]: developer ? "GPT-OSS 120B · Cloudflare" : "GPT-OSS 120B",
          [sonnet]: developer
            ? `Claude Sonnet 5 · ${bedrockReady.includes(`anthropic/${sonnet}`) ? "Bedrock" : "Cloudflare"}`
            : "Claude Sonnet 5",
        };
        expect(picker.models).toHaveLength(visible.length);
        expect(picker.models).toEqual(expect.arrayContaining(visible.map(id => expect.objectContaining({
          id, displayName: labels[id], availability: ready.includes(id) ? "available" : "unavailable",
        }))));
        expect(inventory).toHaveLength(visible.length);
        expect(inventory).toEqual(expect.arrayContaining(visible.map(id => expect.objectContaining({
          id, displayName: labels[id],
        }))));
        expect(snapshot.models.find(model => model.id === sonnet)).toMatchObject({
          displayName: "Claude Sonnet 5",
          eligibleAccessSourceIds: expect.arrayContaining(["owner_anthropic_key", "owner_anthropic_profile"]),
        });
      } finally { service.close(); }
    });
  });

  it("fresh managed admission rejects a policy revoked after a ready selection", async () => {
    let allowedModelIds = ["claude-sonnet-5"];
    const read = vi.fn(async () => ({
      readiness: { state: allowedModelIds.length ? "ready" as const : "unavailable" as const,
        checkedAt: NOW.toISOString(), staleAfter: new Date(NOW.getTime() + 30_000).toISOString(),
        action: allowedModelIds.length ? "none" as const : "retry" as const, safeReason: null }, allowedModelIds,
    }));
    const service = new AiProviderService({ homePath, fundedCredentialProvider: fundedProvider(),
      fundedReadinessReader: { read }, now: () => NOW });
    const catalog = createChatProviderCatalogService({ aiProviderSource: service,
      codingProviders: { listProviders: async () => { throw new Error("unrelated discovery"); }, invalidate() {} },
      agentRuntimeSource: async () => { throw new Error("unrelated runtime"); },
      executableDriverKinds: ["matrix_pi"], now: () => NOW });
    const principal = { userId: "owner_policy", source: "jwt" as const };
    const selection = { instanceId: "matrix_pi_default", model: "claude-sonnet-5" };
    const clock = vi.spyOn(Date, "now").mockReturnValue(NOW.getTime());
    try {
      expect(validateChatProviderSelection({ catalog: await catalog.getCatalog(principal, selection), selection }).ok).toBe(true);
      await expect(resolveManagedPiSelection(selection, principal.userId, { providers: service }))
        .resolves.toMatchObject({ accessSourceId: "matrix_included", route: { modelId: selection.model } });
      allowedModelIds = [];
      expect(validateChatProviderSelection({ catalog: await catalog.getCatalog(principal, selection), selection }).ok).toBe(false);
      await expect(resolveManagedPiSelection(selection, principal.userId, { providers: service })).rejects.toThrow("model_unavailable");
      read.mockRejectedValueOnce(new Error("private readiness failure"));
      expect(validateChatProviderSelection({ catalog: await catalog.getCatalog(principal, selection), selection }).ok).toBe(false);
      read.mockRejectedValueOnce(new Error("private readiness failure"));
      await expect(resolveManagedPiSelection(selection, principal.userId, { providers: service })).rejects.toThrow();
      expect(read).toHaveBeenCalledTimes(6);
    } finally { service.close(); clock.mockRestore(); }
  });

  it("checks funded readiness without waiting for slow CLI inventory", async () => {
    const inventory = Promise.withResolvers<AiProviderSnapshotV3["drivers"]>();
    const driverInventory = vi.fn(() => inventory.promise);
    const read = vi.fn(async () => ({
      readiness: { state: "unavailable" as const, checkedAt: NOW.toISOString(), staleAfter: null, action: "retry" as const, safeReason: "timeout" as const },
      allowedModelIds: [],
    }));
    const service = new AiProviderService({
      homePath, fundedCredentialProvider: fundedProvider(), driverInventory,
      fundedReadinessReader: { read }, now: () => NOW,
    });
    const pending = service.getSnapshot();
    try {
      await vi.waitFor(() => expect(driverInventory).toHaveBeenCalledOnce());
      expect(read).toHaveBeenCalledOnce();
    } finally {
      inventory.resolve([]);
      const snapshot = await pending;
      expect(snapshot.accessSources.find((source) => source.id === "matrix_included"))
        .toMatchObject({ state: "unavailable", eligibleModelIds: [] });
      service.close();
    }
  });

  it("projects Matrix-funded readiness independently from disconnected owner accounts", async () => {
    const service = createService({ platformKey: "platform-secret" });
    const snapshot = await service.getSnapshot();

    expect(AiProviderSnapshotV3Schema.safeParse(snapshot).success).toBe(true);
    expect(snapshot.accessSources).toEqual(expect.arrayContaining([
      expect.objectContaining({
        id: "matrix_included",
        fundingKind: "matrix_included",
        state: "ready",
        eligibleModelIds: ["claude-sonnet-5"],
      }),
    ]));
    expect(snapshot.accounts).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: "owner_anthropic", state: "setup_required", authMethod: null }),
      expect.objectContaining({ id: "owner_openrouter", state: "setup_required", authMethod: null }),
    ]));
    expect(snapshot.drivers).toEqual(expect.arrayContaining([
      expect.objectContaining({
        id: "kernel",
        displayName: "Claude SDK",
        kind: "agent_sdk",
        health: "ready",
      }),
    ]));
    expect(snapshot.active).toEqual({
      providerInstanceId: "kernel_matrix_included",
      accessSourceId: "matrix_included",
      modelId: "claude-sonnet-5",
    });
    expect(JSON.stringify(snapshot)).not.toContain("platform-secret");
  });

  it("does not mark GLM ready when only the Sonnet funded route has been verified", async () => {
    const service = createService({ platformKey: "platform-secret" });
    try {
      const snapshot = await service.getSnapshot();
      expect(snapshot.accessSources.find((source) => source.id === "matrix_included"))
        .toMatchObject({ state: "ready", eligibleModelIds: ["claude-sonnet-5"] });
      expect(snapshot.accessSources.find((source) => source.id === "matrix_cloudflare"))
        .toMatchObject({ state: "unavailable", eligibleModelIds: [] });
    } finally {
      service.close();
    }
  });

  it("keeps Codex remote readiness unknown even if a local driver is reported healthy", async () => {
    const snapshot = await createService({
      driverInventory: async () => [{
        id: "codex",
        displayName: "Codex",
        kind: "cli",
        installState: "installed",
        health: "ready",
        capabilities: ["tools", "resume", "project_context"],
        setupActions: ["connect_account", "open_terminal"],
      }],
    }).getSnapshot();
    expect(snapshot.drivers.map((driver) => driver.id)).toEqual(["kernel", "codex"]);
    expect(snapshot.accessSources).toEqual(expect.arrayContaining([
      expect.objectContaining({
        id: "owner_openai_profile",
        vendor: "openai",
        state: "unknown",
      }),
    ]));
    expect(snapshot.accounts).toEqual(expect.arrayContaining([
      expect.objectContaining({
        id: "owner_codex",
        vendor: "openai",
        authMethod: "provider_profile",
        state: "unknown",
      }),
    ]));
    expect(snapshot.models).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: "provider-default", vendor: "openai" }),
    ]));
    expect(snapshot.instances).toEqual(expect.arrayContaining([
      expect.objectContaining({
        id: "codex_owner_openai_profile",
        driverId: "codex",
        vendor: "openai",
        accountId: "owner_codex",
        accessSourceId: "owner_openai_profile",
        defaultModelId: null,
      }),
    ]));
    expect(initialProviderSettingsConfiguration(snapshot).harnesses).toEqual([
      expect.objectContaining({
        id: "harness_codex",
        harness: "codex",
        displayName: "Codex",
        enabled: true,
        route: { kind: "fixed", providerId: "openai", modelId: "provider-default" },
      }),
    ]);
    expect(AiProviderSnapshotV3Schema.safeParse(snapshot).success).toBe(true);
  });

  it("does not label a legacy platform key as Matrix-funded access", async () => {
    const snapshot = await createService({
      platformKey: "legacy-platform-secret",
      fundedEnabled: false,
    }).getSnapshot();

    expect(snapshot.accessSources).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: "matrix_included", state: "disabled" }),
    ]));
    expect(snapshot.instances).not.toEqual(expect.arrayContaining([
      expect.objectContaining({ id: "kernel_matrix_included", readiness: { state: "ready" } }),
    ]));
    expect(snapshot.active).toEqual({
      providerInstanceId: null,
      accessSourceId: null,
      modelId: null,
    });
  });

  it("does not silently fall back to Matrix funding when an owner source is explicitly selected", async () => {
    await writeFile(
      join(homePath, "system/config.json"),
      JSON.stringify({ kernel: { anthropicApiKey: "owner-secret" } }),
    );
    const snapshot = await createService({ platformKey: "platform-secret" }).getSnapshot();

    expect(snapshot.accessSources).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: "owner_anthropic_key", state: "unknown" }),
      expect.objectContaining({ id: "matrix_included", state: "ready" }),
    ]));
    expect(snapshot.accounts).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: "owner_anthropic", authMethod: "api_key", state: "unknown" }),
    ]));
    expect(snapshot.active).toEqual({
      providerInstanceId: null,
      accessSourceId: null,
      modelId: null,
    });
    expect(JSON.stringify(snapshot)).not.toContain("owner-secret");
  });

  it("uses a verified owner source and retains an explicitly saved legacy model", async () => {
    await writeFile(
      join(homePath, "system/config.json"),
      JSON.stringify({ kernel: { anthropicApiKey: "owner-secret", model: "claude-sonnet-4-5" } }),
    );
    const healthProbe: AiProviderHealthProbe = async (sourceId) => sourceId === "owner_anthropic_key"
      ? {
          state: "ready",
          checkedAt: NOW.toISOString(),
          staleAfter: "2026-08-29T21:05:00.000Z",
          action: "none",
          safeReason: null,
        }
      : null;

    const snapshot = await createService({ platformKey: "platform-secret", healthProbe }).getSnapshot({ refresh: true });
    const ownerInstance = snapshot.instances.find((instance) => instance.id === "kernel_owner_anthropic_key");

    expect(ownerInstance).toMatchObject({
      readiness: { state: "ready" },
      defaultModelId: "claude-sonnet-4-5",
    });
    expect(ownerInstance?.modelIds).toEqual(expect.arrayContaining([
      "claude-opus-5",
      "claude-sonnet-5",
      "claude-haiku-4-5",
      "claude-sonnet-4-5",
    ]));
    expect(snapshot.active).toEqual({
      providerInstanceId: "kernel_owner_anthropic_key",
      accessSourceId: "owner_anthropic_key",
      modelId: "claude-sonnet-4-5",
    });
    expect(snapshot.models.find((model) => model.id === "claude-sonnet-5")?.dataPolicies)
      .toEqual(expect.arrayContaining([
        {
          accessSourceId: "matrix_included",
          route: "matrix_relay",
          disclosureKey: "matrix-cloudflare-anthropic",
        },
        {
          accessSourceId: "owner_anthropic_key",
          route: "owner_direct",
          disclosureKey: "owner-direct-anthropic",
        },
      ]));
  });

  it("makes Fable selectable through verified owner Anthropic access", async () => {
    await writeFile(
      join(homePath, "system/config.json"),
      JSON.stringify({ kernel: { anthropicApiKey: "owner-secret", model: "claude-fable-5" } }),
    );
    const healthProbe: AiProviderHealthProbe = async (sourceId) => sourceId === "owner_anthropic_key"
      ? {
          state: "ready",
          checkedAt: NOW.toISOString(),
          staleAfter: "2026-08-29T21:05:00.000Z",
          action: "none",
          safeReason: null,
        }
      : null;

    const snapshot = await createService({ healthProbe }).getSnapshot({ refresh: true });

    expect(snapshot.accessSources.find((source) => source.id === "owner_anthropic_key")?.eligibleModelIds)
      .toContain("claude-fable-5");
    expect(snapshot.models.find((model) => model.id === "claude-fable-5")).toMatchObject({
      eligibleAccessSourceIds: ["owner_anthropic_key", "owner_anthropic_profile"],
      dataPolicies: [{
        accessSourceId: "owner_anthropic_key",
        route: "owner_direct",
        disclosureKey: "owner-direct-anthropic",
      }, {
        accessSourceId: "owner_anthropic_profile",
        route: "owner_direct",
        disclosureKey: "owner-direct-anthropic",
      }],
    });
    expect(snapshot.active).toEqual({
      providerInstanceId: "kernel_owner_anthropic_key",
      accessSourceId: "owner_anthropic_key",
      modelId: "claude-fable-5",
    });
  });

  it("does not silently replace a saved Fable route when Matrix policy excludes it", async () => {
    await writeFile(
      join(homePath, "system/config.json"),
      JSON.stringify({ kernel: { model: "claude-fable-5" } }),
    );

    const snapshot = await createService({ platformKey: "platform-secret" }).getSnapshot();
    const matrixInstance = snapshot.instances.find((instance) => instance.id === "kernel_matrix_included");

    expect(snapshot.accessSources.find((source) => source.id === "matrix_included")?.eligibleModelIds)
      .not.toContain("claude-fable-5");
    expect(matrixInstance?.defaultModelId).toBeNull();
    expect(snapshot.active).toEqual({
      providerInstanceId: null,
      accessSourceId: null,
      modelId: null,
    });
  });

  it("enforces the readiness deadline when a probe ignores its abort signal", async () => {
    await writeFile(
      join(homePath, "system/config.json"),
      JSON.stringify({ kernel: { anthropicApiKey: "owner-secret" } }),
    );
    let probeSignal: AbortSignal | null = null;
    const service = createService({
      healthTimeoutMs: 5,
      healthProbe: async (sourceId, signal) => {
        if (sourceId !== "owner_anthropic_key") return null;
        probeSignal = signal;
        return await new Promise(() => {});
      },
    });

    const pending = service.getSnapshot({ refresh: true });
    const snapshot = await pending;

    expect(probeSignal?.aborted).toBe(true);
    expect(snapshot.accessSources).toEqual(expect.arrayContaining([
      expect.objectContaining({
        id: "owner_anthropic_key",
        state: "unavailable",
        safeReason: "timeout",
      }),
    ]));
    service.close();
  });

  it("projects disabled Matrix access and unavailable owner credential reads safely", async () => {
    await mkdir(join(homePath, "system/config.json"));
    const snapshot = await createService().getSnapshot();

    expect(snapshot.accessSources).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: "matrix_included", state: "disabled" }),
      expect.objectContaining({ id: "owner_anthropic_key", state: "unavailable" }),
    ]));
    expect(snapshot.active.modelId).toBeNull();
  });

  it("reuses bounded health results until refresh is requested", async () => {
    await writeFile(
      join(homePath, "system/config.json"),
      JSON.stringify({ kernel: { anthropicApiKey: "owner-secret" } }),
    );
    let calls = 0;
    const healthProbe: AiProviderHealthProbe = async () => {
      calls += 1;
      return {
        state: "stale",
        checkedAt: NOW.toISOString(),
        staleAfter: NOW.toISOString(),
        action: "retry",
        safeReason: "timeout",
      };
    };
    const service = createService({ healthProbe });

    expect((await service.getSnapshot()).instances.find((value) => value.id === "kernel_owner_anthropic_key")?.readiness.state).toBe("stale");
    await service.getSnapshot();
    expect(calls).toBe(1);
    await service.getSnapshot({ refresh: true });
    expect(calls).toBe(2);
    service.close();
  });
});
