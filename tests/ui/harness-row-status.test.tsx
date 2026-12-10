// @vitest-environment jsdom
// ws17: Web Mobile and Native Mobile showed "Agents and providers · 0 ready" and OpenCode "Status unknown" while
// desktop showed OpenCode Ready, because mobile read harness.authState alone. One pure rule now gives every surface a
// harness's status and readiness (CLAUDE.md: share one runnable-route predicate). Faults caught: a free OpenCode
// route (authState unknown) not counted ready; a turned-off harness counted ready; the desktop row diverging from
// the shared rule.
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ProviderSettingsSnapshot, ProviderUsage } from "@matrix-os/contracts";
import { harnessRowStatus, harnessRowStatusFromSnapshot, settledHarnessStatus } from "@matrix-os/ui/provider-harness-status";
import { AgentsProvidersView } from "../../packages/ui/src/agents-providers/AgentsProvidersView";

const NOW = Date.parse("2026-01-01T00:00:02Z");
beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(new Date(NOW)); });
afterEach(() => { cleanup(); vi.useRealTimers(); });

function freeOpenCode(enabled = true): ProviderSettingsSnapshot {
  return {
    harnesses: [{ id: "harness_opencode", harness: "opencode", displayName: "OpenCode", installState: "installed", authState: "unknown", connectivity: "unknown",
      enabled, configuredEnabled: enabled, accessSourceId: "harness_opencode_src", accountIds: [], selectedAccountId: null, loginMethods: ["terminal"],
      route: { kind: "configurable", providerId: "opencode", modelId: "opencode:big-pickle" } }],
    accounts: [], accessSources: [{ id: "harness_opencode_src", kind: "harness_profile", harness: "opencode", providerId: "opencode", accountId: null,
      displayName: "OpenCode account", fundingKind: "owner_account", eligibleModelIds: ["opencode:big-pickle"],
      usage: { kind: "unavailable", authority: "unavailable", state: "unavailable", scope: "account", reason: "provider_does_not_report", asOf: null } satisfies ProviderUsage,
      readiness: { state: "unknown", checkedAt: null, staleAfter: null, action: "retry", safeReason: "unknown" },
      localObservation: { state: "not_required", checkedAt: "2026-01-01T00:00:01Z", staleAfter: "2026-01-01T00:00:30Z" } }],
    modelProviders: [{ id: "opencode", displayName: "OpenCode", models: [{ id: "opencode:big-pickle", displayName: "Big Pickle", enabled: true }] }],
    gatewayPolicy: null, configurationHarnessKinds: ["opencode"], supportedActions: ["set_harness_enabled"], access: { mode: "writable" }, refreshedAt: "2026-01-01T00:00:01Z",
  } as unknown as ProviderSettingsSnapshot;
}

describe("harnessRowStatus", () => {
  it("counts a free OpenCode route ready even though its authState is unknown", () => {
    const data = freeOpenCode();
    expect(harnessRowStatusFromSnapshot(data.harnesses[0]!, data, NOW)).toMatchObject({ status: "Ready", ready: true });
  });

  it("does not count a turned-off harness ready", () => {
    const data = freeOpenCode(false);
    expect(harnessRowStatusFromSnapshot(data.harnesses[0]!, data, NOW)).toMatchObject({ status: "Disabled", ready: false });
  });

  // ENG-787 skips OpenCode discovery while the owner has it off, so its free source isn't listed and the saved route
  // points at a missing source. Off must still read Disabled (Turn on is the next step), not Route unavailable.
  it("reads Disabled for a turned-off harness whose saved source isn't listed while it's off", () => {
    const data = freeOpenCode(false);
    const off = { ...data, accessSources: [],
      harnesses: [{ ...data.harnesses[0]!, accessSourceId: null, configuredAccessSourceId: "harness_opencode_src" }] } as unknown as ProviderSettingsSnapshot;
    expect(harnessRowStatusFromSnapshot(off.harnesses[0]!, off, NOW)).toMatchObject({ status: "Disabled", ready: false });
  });

  // Lead #14d on 1bd5da8848 (QA Laptop): the owner-disabled OpenCode row read 'Not signed in · opencode:big-pickle
  // opencode · Route unavailable · Disabled'. While off, discovery is skipped by design, so the saved route is shown
  // by its label, free routes say so, and Disabled stands alone. Faults: a raw model id; two problems for one state.
  it("presents an owner-disabled free route by its label, free, with only Disabled", () => {
    const data = freeOpenCode(false);
    const off = { ...data, accessSources: [], modelProviders: [],
      harnesses: [{ ...data.harnesses[0]!, accessSourceId: null, configuredAccessSourceId: "harness_opencode_opencode" }] } as unknown as ProviderSettingsSnapshot;
    const row = harnessRowStatusFromSnapshot(off.harnesses[0]!, off, NOW);
    expect(row).toMatchObject({ status: "Disabled", model: "Big Pickle", modelProvider: "OpenCode", loginHere: "Free · no sign-in needed" });
    expect(row.unavailable).toBeFalsy();
  });

  it("without Studio routes gives the legacy row status, which is never a Studio 'Ready'", () => {
    const data = freeOpenCode();
    const row = harnessRowStatus(data.harnesses[0]!, { sources: data.accessSources, accounts: data.accounts }, NOW);
    expect(row.status).toBe("Configured");
    expect(row.ready).toBe(false);
  });

  // fid-settings (179638d5f5): on a loaded snapshot a row still checking its installation settles from local discovery,
  // else to Not installed, so no surface waits on a spinner (mobile would otherwise show Checking installation forever).
  it("settles a row still checking its installation from discovery, else as Not installed", () => {
    const data = freeOpenCode();
    const checking = { ...data, harnesses: [{ ...data.harnesses[0]!, installState: "unknown" }] } as unknown as ProviderSettingsSnapshot;
    expect(harnessRowStatusFromSnapshot(checking.harnesses[0]!, checking, NOW)).toMatchObject({ status: "Not installed", ready: false });
    const discovery = (state: string) => ({ ...checking, harnessDiscovery: { state: "ready", harnesses: [{ id: "opencode", binary: { state } }] } }) as unknown as ProviderSettingsSnapshot;
    expect(harnessRowStatusFromSnapshot(checking.harnesses[0]!, discovery("found"), NOW).status).toBe("Installed");
    expect(harnessRowStatusFromSnapshot(checking.harnesses[0]!, discovery("blocked"), NOW).status).toBe("Not used");
    expect(settledHarnessStatus("Ready", "opencode", discovery("found"))).toBe("Ready");
  });

  it("is what the desktop Studio row shows", () => {
    for (const enabled of [true, false]) {
      cleanup();
      const data = freeOpenCode(enabled);
      render(<AgentsProvidersView studioRoutes snapshot={data} selectedHarnessId={null} onSelectHarness={vi.fn()} onRefresh={vi.fn()}
        onMutate={vi.fn()} onOpenTerminal={vi.fn()} onOpenBrowser={vi.fn()} onAddCredit={vi.fn()} />);
      const shared = harnessRowStatusFromSnapshot(data.harnesses[0]!, data, NOW).status;
      const row = screen.getAllByRole("row").find((candidate) => candidate.textContent?.startsWith("OpenCode"));
      expect(row).toHaveTextContent(shared);
    }
  });
});
