// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ProviderAccessSource, ProviderHarnessInstance, ProviderSettingsSnapshot } from "@matrix-os/contracts";
import { ConnectionChoices } from "../../packages/ui/src/agents-providers/ConnectionChoices";

function fixture(kind: "pi" | "opencode") {
  const now = Date.now();
  const harness: ProviderHarnessInstance = {
    id: kind, harness: kind, displayName: kind, accentColor: null, enabled: false,
    version: "1", installState: "installed", authState: "unknown", connectivity: "unknown",
    loginMethods: [], recommendedLoginMethod: null, accountIds: [], selectedAccountId: null,
    accessSourceId: null, configuredAccessSourceId: `native_${kind}`, route: { kind: "configurable", providerId: "anthropic", modelId: "claude-fable-5" },
    activeChatCount: 0,
  };
  const source: ProviderAccessSource = {
    id: `native_${kind}`, kind: "harness_profile", harness: kind, fundingKind: "owner_account",
    providerId: "anthropic", accountId: null, displayName: `${kind} account`, eligibleModelIds: ["claude-fable-5"],
    readiness: { state: "unknown", checkedAt: new Date(now).toISOString(), staleAfter: new Date(now + 60_000).toISOString(), action: "open_terminal", safeReason: null },
    localObservation: { state: "present_unverified", checkedAt: new Date(now).toISOString(), staleAfter: new Date(now + 60_000).toISOString() },
    usage: { kind: "unavailable", authority: "unavailable", state: "not_applicable", scope: "access_source", reason: "provider_does_not_report", asOf: null },
  };
  const snapshot: ProviderSettingsSnapshot = {
    contractVersion: 1, projectionOf: { contract: "AiProviderSnapshotV3", contractVersion: 3, revision: 1 },
    revision: 1, refreshedAt: new Date(now).toISOString(), access: { mode: "writable" },
    configurationHarnessKinds: [kind], harnessCatalog: [], harnesses: [harness], accounts: [], accessSources: [source],
    modelProviders: [{ id: "anthropic", displayName: "Anthropic", models: [{ id: "claude-fable-5", displayName: "Claude Fable 5", enabled: true }] }],
    gatewayPolicy: null, supportedActions: ["set_route", "set_harness_enabled"], atomicConnectSupported: true,
  };
  return { harness, source, snapshot };
}

function mount(kind: "pi" | "opencode", alter?: (source: ProviderAccessSource) => void,
  refresh?: () => Promise<ProviderSettingsSnapshot | null>, selected = false) {
  const value = fixture(kind);
  alter?.(value.source);
  if (selected) { value.harness.accessSourceId = value.source.id; value.harness.enabled = true; }
  const onMutate = vi.fn().mockResolvedValue(true);
  // The actual disabled Chat catalog deliberately has no setup actions.
  const onConnectSettings = vi.fn().mockResolvedValue(false);
  render(<ConnectionChoices {...value} gatewaySource={null} gatewaySelected={false}
    canSetRoute disabled={false} onMutate={onMutate} onConnectSettings={onConnectSettings}
    {...{ onRefreshForConnection: refresh }} />);
  return { ...value, onMutate, onConnectSettings };
}

afterEach(() => { cleanup(); vi.useRealTimers(); });

describe("native own-account connection", () => {
  it.each(["pi", "opencode"] as const)("atomically connects disabled %s through its exact fresh observed native profile", async (kind) => {
    const { onMutate, onConnectSettings, source } = mount(kind);
    fireEvent.click(screen.getByRole("button", { name: /Own account/ }));
    await waitFor(() => expect(onMutate).toHaveBeenCalledWith({ type: "set_route", harnessInstanceId: kind,
      route: { kind: "configurable", providerId: "anthropic", modelId: "claude-fable-5" },
      accessSourceId: source.id, accountId: null, enableHarness: true }));
    expect(onConnectSettings).not.toHaveBeenCalled();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it.each([
    ["expired", (s: ProviderAccessSource) => { s.localObservation!.staleAfter = new Date(Date.now() - 1).toISOString(); }],
    ["missing", (s: ProviderAccessSource) => { delete s.localObservation; }],
    ["wrong harness", (s: ProviderAccessSource) => { s.harness = "opencode"; }],
    ["wrong account", (s: ProviderAccessSource) => { s.accountId = "other_account"; }],
    ["missing model", (s: ProviderAccessSource) => { s.eligibleModelIds = []; }],
    ["denied", (s: ProviderAccessSource) => { s.readiness.state = "auth_required"; }],
    ["future observation", (s: ProviderAccessSource) => { s.localObservation!.checkedAt = new Date(Date.now() + 30_000).toISOString(); }],
    ["absent profile", (s: ProviderAccessSource) => { s.localObservation!.state = "absent"; }],
  ] as const)("does not activate %s native evidence", async (_name, alter) => {
    const { onMutate, onConnectSettings } = mount("pi", alter);
    fireEvent.click(screen.getByRole("button", { name: /Own account/ }));
    await waitFor(() => expect(screen.getByRole("alert")).toBeVisible());
    expect(onConnectSettings).not.toHaveBeenCalled();
    expect(onMutate).not.toHaveBeenCalled();
  });

  it("expires a mounted native connection option without activating stale evidence", async () => {
    vi.useFakeTimers();
    const { onMutate, onConnectSettings } = mount("pi", (source) => {
      source.localObservation!.staleAfter = new Date(Date.now() + 50).toISOString();
    });
    await act(async () => { await vi.advanceTimersByTimeAsync(51); });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: /Own account/ })); });
    expect(onConnectSettings).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toBeVisible();
    expect(onMutate).not.toHaveBeenCalled();
  });

  it.each(["pi", "opencode"] as const)("refreshes stale %s evidence once before the exact atomic connection", async (kind) => {
    const fresh = fixture(kind).snapshot;
    const refresh = vi.fn().mockResolvedValue(fresh);
    const { onMutate, onConnectSettings } = mount(kind, (s) => {
      s.localObservation!.staleAfter = new Date(Date.now() - 1).toISOString();
    }, refresh);
    fireEvent.click(screen.getByRole("button", { name: /Own account/ }));
    await waitFor(() => expect(onMutate).toHaveBeenCalledWith(expect.objectContaining({
      type: "set_route", harnessInstanceId: kind, accessSourceId: `native_${kind}`, enableHarness: true,
    })));
    expect(refresh).toHaveBeenCalledOnce();
    expect(onConnectSettings).not.toHaveBeenCalled();
  });

  it.each(["absent", "wrong harness", "wrong account", "wrong model", "changed source", "expired", "future", "denied", "read only", "no atomic connect", "unavailable"])("denies %s after the refresh without setup or mutation", async (negative) => {
    const fresh = fixture("pi").snapshot;
    const source = fresh.accessSources[0]!;
    if (negative === "absent") source.localObservation!.state = "absent";
    if (negative === "wrong harness") source.harness = "opencode";
    if (negative === "wrong account") source.accountId = "other";
    if (negative === "wrong model") source.eligibleModelIds = [];
    if (negative === "changed source") source.id = "other_source";
    if (negative === "expired") source.localObservation!.staleAfter = new Date(Date.now() - 1).toISOString();
    if (negative === "future") source.localObservation!.checkedAt = new Date(Date.now() + 30_000).toISOString();
    if (negative === "denied") source.readiness.state = "auth_required";
    if (negative === "read only") fresh.access.mode = "read_only";
    if (negative === "no atomic connect") fresh.atomicConnectSupported = false;
    const refresh = vi.fn().mockResolvedValue(negative === "unavailable" ? null : fresh);
    const { onMutate, onConnectSettings } = mount("pi", (s) => {
      s.localObservation!.staleAfter = new Date(Date.now() - 1).toISOString();
    }, refresh);
    fireEvent.click(screen.getByRole("button", { name: /Own account/ }));
    await waitFor(() => expect(refresh).toHaveBeenCalledOnce());
    await waitFor(() => expect(screen.getByRole("alert")).toBeVisible());
    expect(onMutate).not.toHaveBeenCalled();
    expect(onConnectSettings).not.toHaveBeenCalled();
  });

  it("keeps the saved own-account selection visible after observation expiry", () => {
    mount("opencode", (s) => { s.localObservation!.staleAfter = new Date(Date.now() - 1).toISOString(); }, undefined, true);
    expect(screen.getByRole("button", { name: /Own account/ })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText("Selected")).toBeVisible();
  });

  it("does not apply a refreshed connection after its component unmounts", async () => {
    let resolve!: (value: ProviderSettingsSnapshot) => void;
    const refresh = vi.fn(() => new Promise<ProviderSettingsSnapshot>((done) => { resolve = done; }));
    const { onMutate } = mount("pi", (s) => { s.localObservation!.staleAfter = new Date(Date.now() - 1).toISOString(); }, refresh);
    fireEvent.click(screen.getByRole("button", { name: /Own account/ }));
    await waitFor(() => expect(refresh).toHaveBeenCalledOnce());
    cleanup();
    await act(async () => { resolve(fixture("pi").snapshot); });
    expect(onMutate).not.toHaveBeenCalled();
  });
});

// WS-15 562623de74 (#24e): Pi can use the owner's Anthropic API key saved on this computer. A fresh local
// 'present_unverified' observation is permission to try, not readiness: Own account offers it as 'Saved key on this
// computer · not checked yet' and saves through the one atomic set_route (enableHarness, exact source + account).
// Faults: Pi has no way to enable on a saved key; the hint shown as Ready; a stale observation still offered.
describe("Pi on a locally saved owner key", () => {
  function piOwnerKey(staleAfterMs = 60_000) {
    const { harness, snapshot } = fixture("pi");
    const now = Date.now();
    const key: ProviderAccessSource = {
      id: "owner_anthropic_key", kind: "provider_account", fundingKind: "owner_api_key", providerId: "anthropic",
      accountId: "owner_anthropic", displayName: "Anthropic API key", eligibleModelIds: ["claude-fable-5"],
      readiness: { state: "unknown", checkedAt: null, staleAfter: null, action: "retry", safeReason: "unknown" },
      localObservation: { state: "present_unverified", checkedAt: new Date(now - 1_000).toISOString(), staleAfter: new Date(now + staleAfterMs).toISOString() },
      usage: { kind: "unavailable", authority: "unavailable", state: "not_applicable", scope: "access_source", reason: "provider_does_not_report", asOf: null },
    } as ProviderAccessSource;
    // WS-15: the disabled V3 Pi instance has no saved source yet (configured null, not a legacy undefined binding).
    const pi = { ...harness, configuredAccessSourceId: null, accessSourceId: null } as ProviderHarnessInstance;
    return { harness: pi, snapshot: { ...snapshot, harnesses: [pi], accessSources: [key] } };
  }

  it("enables Pi on the saved key through one atomic set_route, without claiming Ready", async () => {
    const value = piOwnerKey();
    const onMutate = vi.fn().mockResolvedValue(true);
    render(<ConnectionChoices {...value} gatewaySource={null} gatewaySelected={false} canSetRoute disabled={false} onMutate={onMutate} />);
    const own = screen.getByRole("button", { name: /Own account/ });
    expect(own).toHaveTextContent("Saved key on this computer · not checked yet");
    expect(screen.queryByText(/Ready/)).toBeNull();
    fireEvent.click(own);
    await waitFor(() => expect(onMutate).toHaveBeenCalledWith({
      type: "set_route", harnessInstanceId: "pi", route: { kind: "configurable", providerId: "anthropic", modelId: "claude-fable-5" },
      accessSourceId: "owner_anthropic_key", accountId: "owner_anthropic", enableHarness: true,
    }));
  });

  // WS-15 (QA's saved Fable route): the reviewed key offers Sonnet only. Own account then asks for the model
  // explicitly and recovers both a null source and a saved one. Fault: a saved route to an unoffered model blocks Pi.
  it.each([null, "owner_anthropic_key"])("recovers a %s source onto an explicitly chosen offered model", async (configured) => {
    const value = piOwnerKey();
    value.snapshot.modelProviders = [{ id: "anthropic", displayName: "Anthropic", models: [
      { id: "claude-fable-5", displayName: "Claude Fable 5", enabled: true }, { id: "claude-sonnet-5", displayName: "Claude Sonnet 5", enabled: true }] }];
    value.snapshot.accessSources[0]!.eligibleModelIds = ["claude-sonnet-5"];
    // qa-env #24e snapshots: after key-revoke both null; after key-install the saved key + its account are set.
    value.harness.configuredAccessSourceId = configured;
    value.harness.accessSourceId = configured;
    value.harness.selectedAccountId = configured ? "owner_anthropic" : null;
    value.harness.route = { kind: "configurable", providerId: "anthropic", modelId: "claude-fable-5" };
    const onMutate = vi.fn().mockResolvedValue(true);
    render(<ConnectionChoices {...value} gatewaySource={null} gatewaySelected={false} canSetRoute disabled={false} onMutate={onMutate} />);
    expect(screen.getByRole("combobox", { name: "Model for Own account" })).toHaveTextContent("Claude Sonnet 5");
    fireEvent.click(screen.getByRole("button", { name: /Own account/ }));
    await waitFor(() => expect(onMutate).toHaveBeenCalledWith(expect.objectContaining({
      type: "set_route", route: { kind: "configurable", providerId: "anthropic", modelId: "claude-sonnet-5" },
      accessSourceId: "owner_anthropic_key", accountId: "owner_anthropic", enableHarness: true,
    })));
  });

  it("does not offer a saved key whose observation went stale", () => {
    const value = piOwnerKey(-1);
    render(<ConnectionChoices {...value} gatewaySource={null} gatewaySelected={false} canSetRoute disabled={false} onMutate={vi.fn()} />);
    expect(screen.getByRole("button", { name: /Own account/ })).toBeDisabled();
  });
});
