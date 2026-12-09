import { describe, expect, it } from "vitest";
import type { ProviderHarnessInstance, ProviderAccessSource } from "@matrix-os/contracts";
import { providerEnablementBlockReason } from "../../packages/ui/src/agents-providers/provider-enablement";

const agent = (patch: Partial<ProviderHarnessInstance> = {}) => ({ id: "hermes", harness: "hermes", enabled: false,
  installState: "installed", accessSourceId: null,
  route: { kind: "configurable", providerId: "anthropic", modelId: "claude-fable-5" }, ...patch }) as ProviderHarnessInstance;
const ownerSource = { id: "owner_key", kind: "provider_account", providerId: "anthropic", accountId: "owner",
  fundingKind: "owner_api_key" } as ProviderAccessSource;
describe("provider enablement prerequisites", () => {
  it("explains the current Hermes source:null rejection before advertising an actionable toggle", () => {
    expect(providerEnablementBlockReason(agent(), [])).toBe("Connect an account before enabling this agent.");
  });
  it("allows a configured owner route without inventing verified auth", () => {
    expect(providerEnablementBlockReason(agent({ accessSourceId: ownerSource.id }), [ownerSource])).toBeNull();
  });
  it("never blocks the owner's explicit Off even when runtime or source disappeared", () => {
    expect(providerEnablementBlockReason(agent({ enabled: true, installState: "missing" }), [])).toBeNull();
  });
  it("keeps installed fixed native harness enablement independent from login", () => {
    expect(providerEnablementBlockReason(agent({ harness: "codex", route: { kind: "fixed", providerId: "openai", modelId: "native" } }), [])).toBeNull();
  });
  it("requires installation before enabling and forbids Matrix relay credentials on Hermes", () => {
    expect(providerEnablementBlockReason(agent({ installState: "missing" }), [])).toBe("Install this agent before enabling it.");
    const relay = { ...ownerSource, id: "matrix", kind: "matrix_gateway", accountId: null, fundingKind: "matrix_included" } as ProviderAccessSource;
    expect(providerEnablementBlockReason(agent({ accessSourceId: relay.id }), [relay])).toBe("Connect an account before enabling this agent.");
  });
  // A free OpenCode route (fb89990cf3) can be switched on without a fresh observation or a sign-in.
  it("lets a free OpenCode route be enabled however old its observation", () => {
    const keyless = { id: "harness_opencode_opencode", kind: "harness_profile", harness: "opencode", providerId: "opencode",
      accountId: null, fundingKind: "owner_account", eligibleModelIds: ["opencode:big-pickle"],
      readiness: { state: "unknown", checkedAt: null, staleAfter: null, action: "retry", safeReason: "unknown" },
      localObservation: { state: "not_required", checkedAt: "2026-12-09T17:00:00.000Z", staleAfter: "2026-12-09T17:00:05.000Z" } } as ProviderAccessSource;
    const opencode = agent({ id: "harness_opencode", harness: "opencode", accessSourceId: keyless.id,
      route: { kind: "configurable", providerId: "opencode", modelId: "opencode:big-pickle" } });
    expect(providerEnablementBlockReason(opencode, [keyless], new Date("2026-12-09T18:00:00.000Z"))).toBeNull();
  });
});

// fid-chat on QA (5a15ef516c): a saved-off free OpenCode route showed no way to switch it on, because the
// "Connect saved connection" gate (hasConfiguredConnection) wanted a sign-in or a fresh credential.
describe("free OpenCode route as a configured connection", () => {
  it("counts a keyless OpenCode route as connectable however old its observation, and nothing else", async () => {
    const { hasConfiguredConnection } = await import("../../packages/ui/src/agents-providers/harness-connection");
    const keyless = { id: "harness_opencode_opencode", kind: "harness_profile", harness: "opencode", providerId: "opencode",
      accountId: null, fundingKind: "owner_account", eligibleModelIds: ["opencode:big-pickle"],
      readiness: { state: "unknown", checkedAt: null, staleAfter: null, action: "retry", safeReason: "unknown" },
      localObservation: { state: "not_required", checkedAt: "2026-12-09T17:00:00.000Z", staleAfter: "2026-12-09T17:00:05.000Z" } } as ProviderAccessSource;
    const opencode = agent({ id: "harness_opencode", harness: "opencode", authState: "unknown", accessSourceId: keyless.id,
      route: { kind: "configurable", providerId: "opencode", modelId: "opencode:big-pickle" } });
    expect(hasConfiguredConnection({ ...opencode, configuredEnabled: true, enabled: true }, keyless)).toBe(true);
    // A model the free catalog doesn't list, or a credentialed provider, still needs a real connection.
    expect(hasConfiguredConnection({ ...opencode, configuredEnabled: true, enabled: true, route: { kind: "configurable", providerId: "opencode", modelId: "opencode:paid" } }, keyless)).toBe(false);
    expect(hasConfiguredConnection({ ...opencode, configuredEnabled: true, enabled: true }, { ...keyless, localObservation: { ...keyless.localObservation!, state: "absent" } })).toBe(false);
  });
});
