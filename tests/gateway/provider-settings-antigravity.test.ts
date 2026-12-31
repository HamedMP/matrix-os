import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ProviderSettingsSnapshotSchema, type AiProviderSnapshotV3 } from "@matrix-os/contracts";
import type { AntigravityProbeResult } from "../../packages/gateway/src/coding-agents/antigravity-cli.js";
import { projectAntigravityNativeCatalog } from "../../packages/gateway/src/ai-providers/antigravity-native-catalog.js";
import { createProviderDriverInventoryReader } from "../../packages/gateway/src/ai-providers/provider-driver-inventory.js";
import { ProviderSettingsStore } from "../../packages/gateway/src/ai-providers/provider-settings-store.js";
import { PROVIDER_SETTINGS_NOW as NOW, providerSettingsCanonicalFixture } from "./provider-settings-test-support.js";

const homes: string[] = [];
afterEach(async () => { for (const home of homes.splice(0)) await rm(home, { recursive: true, force: true }); });

function ready(...ids: string[]): AntigravityProbeResult {
  const models = (ids.length ? ids : ["gemini-4-neon-high", "claude-opus-5-5-low"])
    .map((id) => ({ id: `antigravity:${id}`, displayName: id }));
  return { state: "ready", models, defaultModelId: models[0]!.id,
    checkedAt: NOW.toISOString(), staleAfter: new Date(+NOW + 60_000).toISOString() };
}

/** Real producer pieces: the inventory driver and the native catalog from one probe verdict. */
async function canonicalFor(result: AntigravityProbeResult): Promise<AiProviderSnapshotV3> {
  const canonical = providerSettingsCanonicalFixture();
  const drivers = await createProviderDriverInventoryReader({
    detectAgentInstallations: async () => ({ agents: [] }),
    runtimeSource: async () => ({ runtime: { selected: "hermes", transition: null, options: [] }, providers: [],
      messaging: { runtime: "hermes", provider: "anthropic", model: "claude-sonnet-5", configured: true } }),
    antigravityProbe: async () => result,
  })(AbortSignal.timeout(1_000));
  canonical.drivers.push(...drivers);
  canonical.nativeHarnessCatalog = projectAntigravityNativeCatalog(result);
  return canonical;
}

async function harnessStore() {
  const homePath = await mkdtemp(join(tmpdir(), "agy-settings-")); homes.push(homePath);
  const state: { canonical: AiProviderSnapshotV3 } = { canonical: await canonicalFor({ state: "missing" }) };
  const store = new ProviderSettingsStore({ homePath, now: () => NOW,
    providerSnapshotReader: { getSnapshot: async () => state.canonical },
    runtimeCoordinator: { supportedActions: ["set_harness_enabled"], supportedHarnessKinds: ["claude", "codex", "antigravity"],
      isRecoveryReady: () => true, reconcilePending: async () => undefined,
      applyConfiguration: async () => undefined, rollbackConfiguration: async () => undefined } });
  return { store, async probe(result: AntigravityProbeResult) { state.canonical = await canonicalFor(result); } };
}

const row = (snapshot: { harnesses: Array<{ harness: string }> }) => snapshot.harnesses.find((item) => item.harness === "antigravity");

describe("Antigravity in Agents & providers", () => {
  it("adds an enabled fixed Antigravity row paid through the Antigravity account once agy is signed in", async () => {
    const { store, probe } = await harnessStore();
    await probe(ready());
    const snapshot = await store.getSnapshot({ refresh: true });
    expect(ProviderSettingsSnapshotSchema.parse(snapshot).harnessCatalog).toHaveLength(4);
    expect(row(snapshot)).toMatchObject({
      id: "harness_antigravity", displayName: "Antigravity", enabled: true, installState: "installed",
      authState: "authenticated", connectivity: "online", accountIds: [], selectedAccountId: null,
      accessSourceId: "harness_antigravity", routeAvailability: "available",
      route: { kind: "fixed", providerId: "antigravity", modelId: "antigravity:gemini-4-neon-high" },
    });
    expect(snapshot.accessSources.find((source) => source.id === "harness_antigravity")).toMatchObject({
      kind: "harness_profile", harness: "antigravity", fundingKind: "owner_account", accountId: null,
      displayName: "Antigravity account", readiness: { state: "ready" },
    });
    expect(snapshot.modelProviders.find((provider) => provider.id === "antigravity")?.models.map((model) => model.id))
      .toEqual(["antigravity:gemini-4-neon-high", "antigravity:claude-opus-5-5-low"]);
    expect(snapshot.accounts).toEqual([expect.objectContaining({ id: "owner_anthropic" })]);
  });

  it.each([
    ["missing", { state: "missing" } as const],
    ["signed out", { state: "signed_out" } as const],
    ["unavailable", { state: "unavailable", reason: "timeout" } as const],
  ])("creates no row while agy is %s, never borrowing another provider's route", async (_label, result) => {
    const { store, probe } = await harnessStore();
    await probe(result);
    const snapshot = await store.getSnapshot({ refresh: true });
    expect(row(snapshot)).toBeUndefined();
    await probe(ready());
    expect(row(await store.getSnapshot({ refresh: true }))).toMatchObject({ enabled: true, route: { providerId: "antigravity" } });
  });

  it.each([
    ["signs out", { state: "signed_out" } as const, { authState: "unauthenticated", installState: "installed" }],
    ["fails its probe", { state: "unavailable", reason: "error" } as const, { authState: "unknown", installState: "installed", connectivity: "offline" }],
    ["is uninstalled", { state: "missing" } as const, { installState: "missing" }],
  ])("fails a saved row closed and keeps its route when agy %s", async (_label, result, expected) => {
    const { store, probe } = await harnessStore();
    await probe(ready());
    await store.getSnapshot({ refresh: true });
    await probe(result);
    const snapshot = ProviderSettingsSnapshotSchema.parse(await store.getSnapshot({ refresh: true }));
    expect(row(snapshot)).toMatchObject({ enabled: false, accessSourceId: null, routeAvailability: "catalog_unavailable",
      configuredEnabled: true, route: { kind: "fixed", modelId: "antigravity:gemini-4-neon-high" }, ...expected });
  });

  it("rebinds the fixed route when its model leaves the live agy catalog", async () => {
    const { store, probe } = await harnessStore();
    await probe(ready());
    await store.getSnapshot({ refresh: true });
    await probe(ready("gemini-5-pro"));
    expect(row(await store.getSnapshot({ refresh: true }))).toMatchObject({
      enabled: true, authState: "authenticated", route: { kind: "fixed", modelId: "antigravity:gemini-5-pro" } });
  });

  it("persists the owner's Off switch and turns it back on", async () => {
    const { store, probe } = await harnessStore();
    await probe(ready());
    const snapshot = await store.getSnapshot({ refresh: true });
    const off = await store.mutate({ type: "set_harness_enabled", harnessInstanceId: "harness_antigravity", enabled: false,
      expectedRevision: snapshot.revision, idempotencyKey: "agy-off" });
    expect(row(off.snapshot)).toMatchObject({ enabled: false, configuredEnabled: false });
    await probe(ready("gemini-5-pro"));
    const later = await store.getSnapshot({ refresh: true });
    expect(row(later)).toMatchObject({ enabled: false, configuredEnabled: false, route: { modelId: "antigravity:gemini-5-pro" } });
    const on = await store.mutate({ type: "set_harness_enabled", harnessInstanceId: "harness_antigravity", enabled: true,
      expectedRevision: later.revision, idempotencyKey: "agy-on" });
    expect(row(on.snapshot)).toMatchObject({ enabled: true, configuredEnabled: true });
  });

  it("refuses a configurable route write to Antigravity", async () => {
    const { store, probe } = await harnessStore();
    await probe(ready());
    const snapshot = await store.getSnapshot({ refresh: true });
    await expect(store.mutate({ type: "set_route", harnessInstanceId: "harness_antigravity", expectedRevision: snapshot.revision,
      idempotencyKey: "agy-route", accessSourceId: "harness_antigravity", accountId: null,
      route: { kind: "configurable", providerId: "antigravity", modelId: "antigravity:claude-opus-5-5-low" } }))
      .rejects.toMatchObject({ code: expect.stringMatching(/^(invalid_route|runtime_unavailable)$/) });
    expect(row(await store.getSnapshot())).toMatchObject({ route: { kind: "fixed", modelId: "antigravity:gemini-4-neon-high" } });
  });
});
