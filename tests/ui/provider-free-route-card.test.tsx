// @vitest-environment jsdom
// QA (shell 3c74c669e7): an enabled free OpenCode route showed "Provider account · OpenCode account · Usage
// unavailable" with Change account, Check account again and Disconnect, as if it had an account to manage.
// Agreed with fid-settings: "Free models · no sign-in needed", no account actions, and "Turn off".
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ProviderSettingsSnapshot, ProviderUsage } from "@matrix-os/contracts";
import { AgentsProvidersView } from "../../packages/ui/src/agents-providers/AgentsProvidersView";

beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(new Date("2026-01-01T00:00:02Z")); });
afterEach(() => { cleanup(); vi.useRealTimers(); });

function snapshot({ providerId = "opencode", modelId = "opencode:big-pickle", observation = "not_required" } = {}): ProviderSettingsSnapshot {
  return {
    harnesses: [{ id: "harness_opencode", harness: "opencode", displayName: "OpenCode", installState: "installed", authState: "unknown", connectivity: "unknown",
      enabled: true, configuredEnabled: true, accessSourceId: "harness_opencode_src", accountIds: [], selectedAccountId: null, loginMethods: ["terminal"],
      route: { kind: "configurable", providerId, modelId } }],
    accounts: [], accessSources: [{ id: "harness_opencode_src", kind: "harness_profile", harness: "opencode", providerId, accountId: null,
      displayName: "OpenCode account", fundingKind: "owner_account", eligibleModelIds: [modelId],
      usage: { kind: "unavailable", authority: "unavailable", state: "unavailable", scope: "account", reason: "provider_does_not_report", asOf: null } satisfies ProviderUsage,
      // As the gateway reports a harness-profile source: readiness unknown, the free route observed as not_required.
      readiness: { state: "unknown", checkedAt: null, staleAfter: null, action: "retry", safeReason: "unknown" },
      localObservation: { state: observation, checkedAt: "2026-01-01T00:00:01Z", staleAfter: "2026-01-01T00:00:30Z" } }],
    modelProviders: [{ id: providerId, displayName: providerId === "opencode" ? "OpenCode" : "OpenAI", models: [{ id: modelId, displayName: "Model", enabled: true }] }],
    gatewayPolicy: null, configurationHarnessKinds: ["opencode"], supportedActions: ["set_harness_enabled", "start_login"], access: { mode: "writable" }, refreshedAt: "2026-01-01T00:00:01Z",
  } as unknown as ProviderSettingsSnapshot;
}
const capability = { harnessInstanceId: "harness_opencode", harness: "opencode", displayName: "OpenCode", installState: "installed", loginMethods: ["terminal"], apiKeyProviders: ["openai"], install: false, uninstall: false, logs: false };
const workflowClient = () => ({ capabilities: vi.fn().mockResolvedValue([capability]), start: vi.fn(), get: vi.fn(), cancel: vi.fn(), logs: vi.fn(), submitKey: vi.fn() });

function renderView(data: ProviderSettingsSnapshot, { guided, studioRoutes }: { guided: boolean; studioRoutes: boolean }) {
  const mutate = vi.fn().mockResolvedValue(true);
  render(<AgentsProvidersView studioRoutes={studioRoutes} snapshot={data} selectedHarnessId="harness_opencode" onSelectHarness={vi.fn()} onRefresh={vi.fn()}
    onMutate={mutate} onOpenTerminal={vi.fn()} onOpenBrowser={vi.fn()} onAddCredit={vi.fn()} workflowClient={guided ? workflowClient() as never : undefined} />);
  const row = screen.getByRole("button", { name: /^OpenCode/ });
  if (row.getAttribute("aria-expanded") !== "true") fireEvent.click(row);
  return mutate;
}

describe.each([
  { guided: true, studioRoutes: true }, { guided: true, studioRoutes: false },
  { guided: false, studioRoutes: true }, { guided: false, studioRoutes: false },
])("free OpenCode route connection card (guided %#)", (mode) => {
  it("says it is free, offers no account actions, and turns off without a dialog", async () => {
    const mutate = renderView(snapshot(), mode);
    // Guided mode also labels the whole workflow panel "OpenCode connection"; the card is the innermost region,
    // and the panel re-renders once capabilities load, so query it fresh.
    const connectionCard = () => screen.getAllByRole("region", { name: "OpenCode connection" }).at(-1)!;
    await waitFor(() => expect(within(connectionCard()).getByText("Free models · no sign-in needed")).toBeInTheDocument());
    const card = connectionCard();
    for (const text of ["Provider account", "OpenCode account", "Usage unavailable"]) expect(within(card).queryByText(text)).toBeNull();
    for (const name of ["Change account", "Check account again", "Disconnect"]) expect(screen.queryByRole("button", { name })).toBeNull();
    const turnOff = screen.getByRole("button", { name: "Turn off" });
    // A row action, styled like the others, not a bare text link (fid-settings on dev).
    expect(turnOff).toHaveClass("matrix-ap-button");
    fireEvent.click(turnOff);
    await waitFor(() => expect(mutate).toHaveBeenCalledExactlyOnceWith({ type: "set_harness_enabled", harnessInstanceId: "harness_opencode", enabled: false }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

it("keeps account wording and Disconnect for a signed-in (credentialed) OpenCode route", async () => {
  renderView(snapshot({ providerId: "openai", modelId: "openai:gpt", observation: "present_unverified" }), { guided: true, studioRoutes: true });
  // Once the guided panel has its capabilities (it re-renders), the account card and Disconnect remain.
  await waitFor(() => expect(within(screen.getAllByRole("region", { name: "OpenCode connection" }).at(-1)!).getByText("Usage unavailable")).toBeInTheDocument());
  expect(screen.getByRole("button", { name: "Disconnect" })).toBeInTheDocument();
  expect(screen.queryByText("Free models · no sign-in needed")).toBeNull();
  expect(screen.queryByRole("button", { name: "Turn off" })).toBeNull();
});
