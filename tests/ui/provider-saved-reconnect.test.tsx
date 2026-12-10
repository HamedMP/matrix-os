// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ProviderSettingsSnapshot, ProviderUsage } from "@matrix-os/contracts";
import { AgentsProvidersView } from "../../packages/ui/src/agents-providers/AgentsProvidersView";
beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(new Date("2026-01-01T00:00:02Z")); });
afterEach(() => { cleanup(); vi.useRealTimers(); });
function fixture(): ProviderSettingsSnapshot {
  return {
    harnesses: [{ id: "hermes", harness: "hermes", displayName: "Hermes", installState: "installed", authState: "unknown", connectivity: "unknown", enabled: false, configuredEnabled: false, accessSourceId: "native", accountIds: [], selectedAccountId: null, loginMethods: ["terminal"], route: { kind: "configurable", providerId: "openai-codex", modelId: "openai-codex:test" } }],
    accounts: [], accessSources: [{ id: "native", kind: "harness_profile", harness: "hermes", providerId: "openai-codex", accountId: null, displayName: "Native subscription", fundingKind: "owner_subscription", eligibleModelIds: ["openai-codex:test"], usage: { kind: "unavailable", authority: "unavailable", state: "unavailable", scope: "account", reason: "provider_does_not_report", asOf: null } satisfies ProviderUsage, readiness: { state: "unknown" }, localObservation: { state: "present_unverified", checkedAt: "2026-01-01T00:00:00Z", staleAfter: "2026-01-01T00:00:05Z" } }],
    modelProviders: [{ id: "openai-codex", displayName: "ChatGPT", models: [{ id: "openai-codex:test", displayName: "Test", enabled: true }] }], gatewayPolicy: null, configurationHarnessKinds: ["hermes"], supportedActions: ["set_harness_enabled"], access: { mode: "writable" }, refreshedAt: "2026-01-01T00:00:08Z",
  } as unknown as ProviderSettingsSnapshot;
}
it("disables guided saved reconnect when the required scoped refresh is unavailable", async () => {
  const mutate = vi.fn().mockResolvedValue(true), refresh = vi.fn().mockResolvedValue(fixture());
  const client = { capabilities: vi.fn().mockResolvedValue([{ harnessInstanceId: "hermes", harness: "hermes", displayName: "Hermes", installState: "installed", loginMethods: ["existing_codex"], apiKeyProviders: [], install: false, uninstall: false, logs: false }]), start: vi.fn(), get: vi.fn(), cancel: vi.fn(), logs: vi.fn(), submitKey: vi.fn() };
  const props = { snapshot: fixture(), selectedHarnessId: "hermes", onSelectHarness: vi.fn(), onRefresh: vi.fn(), onMutate: mutate, onOpenTerminal: vi.fn(), onOpenBrowser: vi.fn(), onAddCredit: vi.fn(), workflowClient: client as never };
  const view = render(<AgentsProvidersView {...props} />);
  const row = screen.getByRole("button", { name: /^Hermes/ });
  if (row.getAttribute("aria-expanded") !== "true") fireEvent.click(row);
  const connect = await screen.findByRole("button", { name: "Connect saved connection" });
  expect(connect).toBeDisabled(); fireEvent.click(connect);
  expect(mutate).not.toHaveBeenCalled(); expect(client.start).not.toHaveBeenCalled();
  view.rerender(<AgentsProvidersView {...props} onRefreshForConnection={refresh} />);
  await waitFor(() => expect(screen.getByRole("button", { name: "Connect saved connection" })).toBeEnabled());
  view.rerender(<AgentsProvidersView {...props} />);
  expect(screen.getByRole("button", { name: "Connect saved connection" })).toBeDisabled();
  expect(refresh).not.toHaveBeenCalled();
});
it.each(["unchanged", "route", "source", "account", "readonly", "credential", "capability", "configured_source", "expired", "future"])("reconnects a saved Off connection only after fresh exact validation (%s)", async change => {
  const initial = fixture(); const fresh = fixture();
  if (change === "route") fresh.harnesses[0]!.route.modelId = "other";
  if (change === "configured_source") fresh.harnesses[0]!.configuredAccessSourceId = "other";
  if (change === "source") fresh.harnesses[0]!.accessSourceId = "other";
  if (change === "account") fresh.harnesses[0]!.selectedAccountId = "other";
  if (change === "readonly") fresh.access.mode = "read_only";
  if (change === "credential") fresh.accessSources[0]!.localObservation!.state = "absent";
  if (change === "expired") fresh.accessSources[0]!.localObservation!.staleAfter = "2026-01-01T00:00:01Z";
  if (change === "future") fresh.accessSources[0]!.localObservation!.checkedAt = "2026-01-01T00:00:03Z";
  if (change === "capability") fresh.supportedActions = [];
  const mutate = vi.fn().mockResolvedValue(true); const refresh = vi.fn().mockResolvedValue(fresh);
  let resolveCapabilities!: () => void;
  const capabilities = new Promise<unknown[]>(resolve => { resolveCapabilities = () => resolve([{ harnessInstanceId: "hermes", harness: "hermes", displayName: "Hermes", installState: "installed", loginMethods: ["existing_codex"], apiKeyProviders: [], install: false, uninstall: false, logs: false }]); });
  const client = { capabilities: vi.fn(() => capabilities), start: vi.fn(), get: vi.fn(), cancel: vi.fn(), logs: vi.fn(), submitKey: vi.fn() };
  render(<AgentsProvidersView snapshot={initial} selectedHarnessId="hermes" onSelectHarness={vi.fn()} onRefresh={vi.fn()} onRefreshForConnection={refresh} onMutate={mutate} onOpenTerminal={vi.fn()} onOpenBrowser={vi.fn()} onAddCredit={vi.fn()} workflowClient={client as never} />);
  const row = screen.getByRole("button", { name: /^Hermes/ });
  if (row.getAttribute("aria-expanded") !== "true") fireEvent.click(row);
  expect(screen.queryByRole("button", { name: "Connect saved connection" })).not.toBeInTheDocument();
  expect(refresh).not.toHaveBeenCalled();
  expect(mutate).not.toHaveBeenCalled();
  await act(async () => { resolveCapabilities(); });
  const connect = await screen.findByRole("button", { name: "Connect saved connection" });
  await waitFor(() => expect(connect).toBeEnabled());
  fireEvent.click(connect);
  await waitFor(() => expect(refresh).toHaveBeenCalledOnce());
  await waitFor(() => expect(connect).toBeEnabled());
  if (change === "unchanged") expect(mutate).toHaveBeenCalledExactlyOnceWith({ type: "set_harness_enabled", harnessInstanceId: "hermes", enabled: true });
  else expect(mutate).not.toHaveBeenCalled();
  expect(client.start).not.toHaveBeenCalled();
});

it.each([false, true])("accepts callback churn but rejects a new workflow scope during saved reconnect (scope changed: %s)", async changeScope => {
  const snapshot = fixture(); const mutate = vi.fn().mockResolvedValue(true);
  let resolve!: (fresh: ProviderSettingsSnapshot) => void;
  const pending = new Promise<ProviderSettingsSnapshot>(done => { resolve = done; });
  const refresh = vi.fn(() => pending);
  const client = { capabilities: vi.fn().mockResolvedValue([{ harnessInstanceId: "hermes", harness: "hermes", displayName: "Hermes", installState: "installed", loginMethods: ["existing_codex"], apiKeyProviders: [], install: false, uninstall: false, logs: false }]), start: vi.fn(), get: vi.fn(), cancel: vi.fn(), logs: vi.fn(), submitKey: vi.fn() };
  const props = { snapshot, selectedHarnessId: "hermes", onSelectHarness: vi.fn(), onRefresh: vi.fn(), onMutate: mutate, onOpenTerminal: vi.fn(), onOpenBrowser: vi.fn(), onAddCredit: vi.fn() };
  const view = render(<AgentsProvidersView {...props} onRefreshForConnection={refresh} workflowClient={client as never} />);
  const row = screen.getByRole("button", { name: /^Hermes/ });
  if (row.getAttribute("aria-expanded") !== "true") fireEvent.click(row);
  const connect = await screen.findByRole("button", { name: "Connect saved connection" });
  await waitFor(() => expect(connect).toBeEnabled());
  fireEvent.click(connect);
  await waitFor(() => expect(refresh).toHaveBeenCalledOnce());
  // Web parent renders recreate this closure while the same runtime request is pending.
  view.rerender(<AgentsProvidersView {...props} onRefreshForConnection={changeScope ? refresh : () => pending} workflowClient={(changeScope ? { ...client } : client) as never} />);
  await act(async () => { resolve(fixture()); });
  const currentRow = screen.getByRole("button", { name: /^Hermes/ });
  if (currentRow.getAttribute("aria-expanded") !== "true") fireEvent.click(currentRow);
  await waitFor(() => expect(screen.getByRole("button", { name: "Connect saved connection" })).toBeEnabled());
  if (changeScope) expect(mutate).not.toHaveBeenCalled();
  else expect(mutate).toHaveBeenCalledExactlyOnceWith({ type: "set_harness_enabled", harnessInstanceId: "hermes", enabled: true });
  expect(client.start).not.toHaveBeenCalled();
});

// fid-chat on QA: a saved-off free OpenCode route (fb89990cf3) offered no way to switch it on. Guided Settings
// now shows the saved-connection action and enables it after a fresh read, with no sign-in.
// studioRoutes: the Studio row editor Settings renders (fid-settings), as well as the classic view.
it.each([false, true])("switches on a saved-off free OpenCode route with no sign-in (Studio rows: %s)", async (studioRoutes) => {
  const opencode = (): ProviderSettingsSnapshot => ({
    harnesses: [{ id: "harness_opencode", harness: "opencode", displayName: "OpenCode", installState: "installed", authState: "unknown", connectivity: "unknown",
      enabled: false, configuredEnabled: false, accessSourceId: "harness_opencode_opencode", accountIds: [], selectedAccountId: null, loginMethods: ["terminal"],
      route: { kind: "configurable", providerId: "opencode", modelId: "opencode:big-pickle" } }],
    accounts: [], accessSources: [{ id: "harness_opencode_opencode", kind: "harness_profile", harness: "opencode", providerId: "opencode", accountId: null,
      displayName: "OpenCode account", fundingKind: "owner_account", eligibleModelIds: ["opencode:big-pickle"],
      usage: { kind: "unavailable", authority: "unavailable", state: "unavailable", scope: "account", reason: "provider_does_not_report", asOf: null } satisfies ProviderUsage,
      readiness: { state: "unknown", checkedAt: null, staleAfter: null, action: "retry", safeReason: "unknown" },
      // Older than its 5 s window: a free route doesn't need it fresh.
      localObservation: { state: "not_required", checkedAt: "2025-12-31T23:00:00Z", staleAfter: "2025-12-31T23:00:05Z" } }],
    modelProviders: [{ id: "opencode", displayName: "OpenCode", models: [{ id: "opencode:big-pickle", displayName: "Big Pickle", enabled: true }] }],
    gatewayPolicy: null, configurationHarnessKinds: ["opencode"], supportedActions: ["set_harness_enabled"], access: { mode: "writable" }, refreshedAt: "2026-01-01T00:00:01Z",
  } as unknown as ProviderSettingsSnapshot);
  const mutate = vi.fn().mockResolvedValue(true); const refresh = vi.fn().mockResolvedValue(opencode());
  const client = { capabilities: vi.fn().mockResolvedValue([{ harnessInstanceId: "harness_opencode", harness: "opencode", displayName: "OpenCode", installState: "installed", loginMethods: [], apiKeyProviders: ["openai"], install: false, uninstall: false, logs: false }]), start: vi.fn(), get: vi.fn(), cancel: vi.fn(), logs: vi.fn(), submitKey: vi.fn() };
  render(<AgentsProvidersView studioRoutes={studioRoutes} snapshot={opencode()} selectedHarnessId="harness_opencode" onSelectHarness={vi.fn()} onRefresh={vi.fn()} onRefreshForConnection={refresh} onMutate={mutate} onOpenTerminal={vi.fn()} onOpenBrowser={vi.fn()} onAddCredit={vi.fn()} workflowClient={client as never} />);
  const row = screen.getByRole("button", { name: /^OpenCode/ });
  if (row.getAttribute("aria-expanded") !== "true") fireEvent.click(row);
  // Nothing to connect for a free route: the action says what it does (orchestrator 'Turn on').
  const connect = await screen.findByRole("button", { name: "Turn on" });
  expect(screen.queryByRole("button", { name: "Connect saved connection" })).toBeNull();
  await waitFor(() => expect(connect).toBeEnabled());
  fireEvent.click(connect);
  await waitFor(() => expect(mutate).toHaveBeenCalledExactlyOnceWith({ type: "set_harness_enabled", harnessInstanceId: "harness_opencode", enabled: true }));
  expect(client.start).not.toHaveBeenCalled();
});

// #14d on QA Laptop: since ENG-787 a turned-off OpenCode isn't discovered, so its free source and catalog aren't
// listed and the saved route points at nothing. The owner's journey (free route saved, turned off, turned back on)
// must still offer Turn on, which enables and lets the gateway discover; the connection chooser appears only if
// that fails. Faults caught: the chooser shown instead of Turn on, and Turn on failing its own fresh-read check.
function undiscoveredFreeOpenCode(): ProviderSettingsSnapshot {
  return {
    harnesses: [{ id: "harness_opencode", harness: "opencode", displayName: "OpenCode", installState: "installed", authState: "unknown", connectivity: "unknown",
      enabled: false, configuredEnabled: false, accessSourceId: null, configuredAccessSourceId: "harness_opencode_opencode", accountIds: [], selectedAccountId: null,
      loginMethods: ["terminal"], route: { kind: "configurable", providerId: "opencode", modelId: "opencode:big-pickle" } }],
    accounts: [], accessSources: [], modelProviders: [],
    gatewayPolicy: null, configurationHarnessKinds: ["opencode"], supportedActions: ["set_harness_enabled", "set_route"], access: { mode: "writable" }, refreshedAt: "2026-01-01T00:00:01Z",
  } as unknown as ProviderSettingsSnapshot;
}

function renderUndiscovered({ studioRoutes, guided, mutateResult = true, capabilitiesFail = false, capabilitiesPending = false }: { studioRoutes: boolean; guided: boolean; mutateResult?: boolean; capabilitiesFail?: boolean; capabilitiesPending?: boolean }) {
  const mutate = vi.fn().mockResolvedValue(mutateResult); const refresh = vi.fn().mockResolvedValue(undiscoveredFreeOpenCode());
  const client = { capabilities: capabilitiesPending ? vi.fn(() => new Promise(() => undefined)) : capabilitiesFail ? vi.fn().mockRejectedValue(new Error("unavailable")) : vi.fn().mockResolvedValue([{ harnessInstanceId: "harness_opencode", harness: "opencode", displayName: "OpenCode", installState: "installed", loginMethods: [], apiKeyProviders: ["openai"], install: false, uninstall: false, logs: false }]), start: vi.fn(), get: vi.fn(), cancel: vi.fn(), logs: vi.fn(), submitKey: vi.fn() };
  render(<AgentsProvidersView studioRoutes={studioRoutes} snapshot={undiscoveredFreeOpenCode()} selectedHarnessId="harness_opencode" onSelectHarness={vi.fn()} onRefresh={vi.fn()}
    onRefreshForConnection={refresh} onMutate={mutate} onOpenTerminal={vi.fn()} onOpenBrowser={vi.fn()} onAddCredit={vi.fn()} {...(guided || capabilitiesFail || capabilitiesPending ? { workflowClient: client as never } : {})} />);
  const row = screen.getByRole("button", { name: /^OpenCode/ });
  if (row.getAttribute("aria-expanded") !== "true") fireEvent.click(row);
  return { mutate, client };
}

it.each([
  { studioRoutes: false, guided: false }, { studioRoutes: true, guided: false },
  { studioRoutes: false, guided: true }, { studioRoutes: true, guided: true },
])("turns on a saved-off free OpenCode route whose source isn't listed while it's off (%o)", async (mode) => {
  const { mutate, client } = renderUndiscovered(mode);
  // Guided: the panel becomes the workflow panel once the capabilities load; click its Turn on, not the interim one.
  if (mode.guided) await act(async () => { await client.capabilities.mock.results[0]?.value; });
  const turnOn = await screen.findByRole("button", { name: "Turn on" });
  expect(screen.queryByRole("button", { name: "Connect saved connection" })).toBeNull();
  expect(screen.queryByText(/Saved connection unavailable/)).toBeNull();
  await waitFor(() => expect(turnOn).toBeEnabled());
  fireEvent.click(turnOn);
  await waitFor(() => expect(mutate).toHaveBeenCalledExactlyOnceWith({ type: "set_harness_enabled", harnessInstanceId: "harness_opencode", enabled: true }));
  expect(client.start).not.toHaveBeenCalled();
  expect(screen.queryByText("Changes were not saved. Refresh and try again.")).toBeNull();
});

it("shows the free card while off, and the connection choices only after Turn on fails", async () => {
  renderUndiscovered({ studioRoutes: true, guided: false, mutateResult: false });
  expect(await screen.findByText("Free models · no sign-in needed")).toBeInTheDocument();
  expect(screen.queryByText(/Own account/)).toBeNull();
  const turnOn = await screen.findByRole("button", { name: "Turn on" });
  await waitFor(() => expect(turnOn).toBeEnabled());
  await act(async () => { fireEvent.click(turnOn); });
  await waitFor(() => expect(screen.getByText("Changes were not saved. Refresh and try again.")).toBeInTheDocument());
  expect(screen.getByText(/Own account/)).toBeInTheDocument();
});

// #14d on d2252d91a2 (Electron, QA Laptop): Electron passes a workflow client, and the Laptop's capabilities read
// failed, so the permission stayed unknown and Turn on was hidden behind it. Turn on only sends set_harness_enabled,
// which needs no workflow; only an explicit forbidden hides it.
it.each([{ capabilitiesFail: true }, { capabilitiesPending: true }])("offers Turn on when the workflow capabilities can't be read (%o)", async (failure) => {
  const { mutate } = renderUndiscovered({ studioRoutes: true, guided: false, ...failure });
  expect(await screen.findByText("Free models · no sign-in needed")).toBeInTheDocument();
  const turnOn = await screen.findByRole("button", { name: "Turn on" });
  await waitFor(() => expect(turnOn).toBeEnabled());
  fireEvent.click(turnOn);
  await waitFor(() => expect(mutate).toHaveBeenCalledExactlyOnceWith({ type: "set_harness_enabled", harnessInstanceId: "harness_opencode", enabled: true }));
});
