import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { ProviderSettingsMutationSchema, type ProviderSettingsSnapshot } from "@matrix-os/contracts";
import { applyProviderConfigurationMutation } from "../../packages/gateway/src/ai-providers/provider-settings-mutations.js";
import type { ProviderSettingsConfiguration } from "../../packages/gateway/src/ai-providers/provider-settings-persistence.js";
import {
  providerSettingsCanonicalFixture,
  providerSettingsFundingSummaryFixture,
} from "./provider-settings-test-support.js";
import { ProviderSettingsStore } from "../../packages/gateway/src/ai-providers/provider-settings-store.js";
import { createProviderGenericHarnessCoordinator } from "../../packages/gateway/src/ai-providers/provider-generic-harness-coordinator.js";
import { createCodingHarnessCredentialResolver } from "../../packages/gateway/src/coding-agents/harness-credentials.js";

describe("connect and enable an installed agent", () => {
  it("enables Pi on a locally saved Anthropic key without claiming provider readiness", async () => {
    const homePath = await mkdtemp(join(tmpdir(), "provider-connect-pi-owner-"));
    try {
      const canonical = providerSettingsCanonicalFixture();
      canonical.drivers.push({ ...canonical.drivers[1]!, id: "pi", displayName: "Pi" });
      const key = canonical.accessSources.find(source => source.id === "owner_anthropic_profile")!;
      Object.assign(key, { id: "owner_anthropic_key", fundingKind: "owner_api_key", state: "unknown",
        checkedAt: null, staleAfter: null, action: "retry", safeReason: "unknown", credentialGeneration: "66c97608-8c68-4f4a-9ea1-a3342d0447c0" });
      Object.assign(canonical.accounts[0]!, { authMethod: "api_key", state: "unknown", checkedAt: null,
        staleAfter: null, action: "retry", safeReason: "unknown" });
      canonical.instances.find(instance => instance.id === "kernel_owner")!.accessSourceId = key.id;
      for (const model of canonical.models) {
        model.eligibleAccessSourceIds = model.eligibleAccessSourceIds.map(id => id === "owner_anthropic_profile" ? key.id : id);
        for (const policy of model.dataPolicies) if (policy.accessSourceId === "owner_anthropic_profile") policy.accessSourceId = key.id;
      }
      const coordinator = createProviderGenericHarnessCoordinator({ homePath, enabledCodingHarnesses: ["pi"],
        runtimeController: { update: async () => { throw new Error("Pi must not change messaging runtime"); } },
        runtimeSource: async () => { throw new Error("Pi does not use messaging runtime"); } });
      const store = new ProviderSettingsStore({ homePath, runtimeCoordinator: coordinator,
        providerSnapshotReader: { getSnapshot: async () => structuredClone(canonical) }, now: () => new Date(canonical.refreshedAt) });
      const initial = await store.getSnapshot();
      const pi = initial.harnesses.find(row => row.harness === "pi")!;
      const { snapshot: before } = await store.mutate({ type: "set_harness_enabled", expectedRevision: initial.revision,
        idempotencyKey: "disable_pi_owner", harnessInstanceId: pi.id, enabled: false });
      expect(before.harnesses.find(row => row.id === pi.id)?.configuredEnabled).toBe(false);
      expect(before.accessSources.find(source => source.id === key.id)).toMatchObject({
        readiness: { state: "unknown" }, localObservation: { state: "present_unverified" }, accountId: "owner_anthropic",
      });
      const result = await store.mutate({ type: "set_route", expectedRevision: before.revision, idempotencyKey: "connect_pi_owner",
        harnessInstanceId: pi.id, route: { kind: "configurable", providerId: "anthropic", modelId: "claude-sonnet-5" },
        accessSourceId: key.id, accountId: "owner_anthropic", enableHarness: true });
      expect(result.snapshot.harnesses.find(row => row.id === pi.id)).toMatchObject({
        enabled: true, configuredEnabled: true, selectedAccountId: "owner_anthropic", accessSourceId: key.id, authState: "unknown",
      });
      const readKey = vi.fn(async () => ({ env: { ANTHROPIC_API_KEY: "synthetic-owner-key" } }));
      const resolveCredential = createCodingHarnessCredentialResolver({ harness: "pi", homePath, settings: store,
        resolveCredentialLaunch: readKey, now: () => new Date(canonical.refreshedAt) });
      await expect(resolveCredential()).resolves.toEqual({ env: { ANTHROPIC_API_KEY: "synthetic-owner-key" } });
      expect(readKey).toHaveBeenCalledWith(homePath, expect.anything(), key.id, undefined, { requestClass: "interactive" });

      delete key.credentialGeneration;
      const withdrawn = await store.getSnapshot();
      expect(withdrawn.harnesses.find(row => row.id === pi.id)).toMatchObject({ enabled: false, accessSourceId: null });
      await expect(resolveCredential()).rejects.toThrow("Selected coding harness access is unavailable");
      expect(readKey).toHaveBeenCalledOnce();
    } finally { await rm(homePath, { recursive: true, force: true }); }
  });

  it.each(["pi", "opencode"] as const)("persists and replays a single %s connect through the real coordinator", async (kind) => {
    const homePath = await mkdtemp(join(tmpdir(), "provider-connect-"));
    try {
      const canonical = providerSettingsCanonicalFixture();
      canonical.drivers.push({ ...canonical.drivers[1]!, id: kind });
      const coordinator = createProviderGenericHarnessCoordinator({
        homePath, enabledCodingHarnesses: [kind],
        runtimeController: { update: async () => { throw new Error("Coding agents must not change messaging runtime"); } },
        runtimeSource: async () => { throw new Error("Coding agents do not use messaging runtime"); },
      });
      const store = new ProviderSettingsStore({ homePath,
        providerSnapshotReader: { getSnapshot: async () => structuredClone(canonical) },
        runtimeCoordinator: coordinator,
        fundingSummaryReader: {
          getFundingSummary: async () => providerSettingsFundingSummaryFixture(),
        },
        now: () => new Date(canonical.refreshedAt), idGenerator: () => "added",
      });
      const before = await store.getSnapshot();
      const agent = before.harnesses.find((harness) => harness.harness === kind)!;
      expect(agent.enabled).toBe(false);
      const mutation = { type: "set_route" as const, expectedRevision: before.revision,
        idempotencyKey: "connect_once", harnessInstanceId: agent.id,
        route: { kind: "configurable" as const, providerId: "anthropic", modelId: "claude-sonnet-5" },
        accessSourceId: "matrix_included", accountId: null, enableHarness: true };
      const result = await store.mutate(mutation);
      expect(result.snapshot.harnesses.find((harness) => harness.id === agent.id)).toMatchObject({
        enabled: true, accessSourceId: "matrix_included", route: mutation.route,
      });
      expect((await store.mutate(mutation)).snapshot.revision).toBe(result.snapshot.revision);
      expect((await store.getSnapshot()).harnesses.find((harness) => harness.id === agent.id)?.enabled).toBe(true);
    } finally {
      await rm(homePath, { recursive: true, force: true });
    }
  });
  it.each(["pi", "opencode"] as const)("connects %s atomically, with explicit enable consent", (kind) => {
    const canonical = providerSettingsCanonicalFixture();
    canonical.drivers.push({ ...canonical.drivers[1]!, id: kind });
    const original = { schemaVersion: 1, revision: 0, accountProfiles: [], gatewayPolicy: null, receipts: [],
      harnesses: [{ id: "agent", driverId: kind, harness: kind, displayName: kind, accentColor: null,
        enabled: false, selectedAccountId: null, accessSourceId: null,
        route: { kind: "configurable", providerId: "anthropic", modelId: "old-model" } }],
    } as ProviderSettingsConfiguration;
    const snapshot = { accessSources: [{ id: "matrix_included", kind: "matrix_gateway", fundingKind: "matrix_included",
      providerId: "anthropic", accountId: null, eligibleModelIds: ["claude-sonnet-5"] }], accounts: [],
      gatewayPolicy: { allowedModelIds: ["claude-sonnet-5"] } } as unknown as ProviderSettingsSnapshot;
    const input = { type: "set_route", expectedRevision: 0, idempotencyKey: "connect_agent",
      harnessInstanceId: "agent", route: { kind: "configurable", providerId: "anthropic", modelId: "claude-sonnet-5" },
      accessSourceId: "matrix_included", accountId: null, enableHarness: true };
    const mutation = ProviderSettingsMutationSchema.parse(input);
    const config = structuredClone(original);
    applyProviderConfigurationMutation({ mutation, config, canonical, snapshot, id: () => "unused" });
    expect(config.harnesses[0]).toMatchObject({ enabled: true, accessSourceId: "matrix_included", route: input.route });

    const preserved = structuredClone(original);
    applyProviderConfigurationMutation({ mutation: ProviderSettingsMutationSchema.parse({ ...input, enableHarness: undefined }),
      config: preserved, canonical, snapshot, id: () => "unused" });
    expect(preserved.harnesses[0]!.enabled).toBe(false);

    for (const invalid of ["missing_install", "invalid_model"] as const) {
      const unchanged = structuredClone(original);
      const runtime = structuredClone(canonical);
      if (invalid === "missing_install") runtime.drivers.find((driver) => driver.id === kind)!.installState = "missing";
      const request = ProviderSettingsMutationSchema.parse({ ...input,
        route: { ...input.route, modelId: invalid === "invalid_model" ? "not-allowed" : input.route.modelId } });
      expect(() => applyProviderConfigurationMutation({ mutation: request, config: unchanged, canonical: runtime, snapshot, id: () => "unused" })).toThrow();
      expect(unchanged).toEqual(original);
    }
  });
});
