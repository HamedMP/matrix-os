// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { AgentSection } from "../../shell/src/components/settings/sections/AgentSection";
import AgentsProvidersAdapter from "../../desktop/src/renderer/src/features/settings/AgentsProvidersAdapter";
import { useConnection } from "../../desktop/src/renderer/src/stores/connection";
import { createApiClient } from "../../desktop/src/renderer/src/lib/api";
import { snapshot } from "../ui/provider-managed-credit-fixture";

const state = vi.hoisted(() => ({ snapshot: null as ReturnType<typeof snapshot> | null }));
vi.mock("@matrix-os/ui", async (importOriginal) => ({
  ...await importOriginal<typeof import("@matrix-os/ui")>(),
  useProviderSettingsController: () => ({
    snapshot: state.snapshot, selectedHarnessId: null, snapshotFromCache: true, busy: false,
    onSelectHarness: vi.fn(), refresh: vi.fn(), mutate: vi.fn(), capabilityRefreshRevision: 0,
  }),
}));
vi.mock("../../shell/src/components/settings/sections/WebChatDefaults", () => ({ default: () => null }));
vi.mock("../../desktop/src/renderer/src/features/settings/DesktopChatDefaults", () => ({ default: () => null }));

afterEach(() => {
  cleanup();
  useConnection.setState(useConnection.getInitialState(), true);
  vi.unstubAllGlobals();
});

it.each(["Web", "Electron"])("%s restores keyboard focus after closing Accounts", async host => {
  state.snapshot = snapshot();
  const response = async () => Response.json({ error: "unavailable" }, { status: 503 });
  vi.stubGlobal("fetch", response);
  const api = createApiClient({ baseUrl: "https://fixture.invalid", fetchFn: response, getRuntimeSlot: () => "primary" });
  useConnection.setState({ status: "signed-in", handle: "fixture", userId: "owner", runtimeSlot: "primary",
    authGeneration: 1, platformHost: "https://fixture.invalid", api });
  const accounts = <h2>Account pool</h2>;
  render(host === "Web" ? <AgentSection studioRoutes studioAccounts={accounts} />
    : <AgentsProvidersAdapter studioRoutes studioAccounts={accounts} />);
  const add = await screen.findByRole("button", { name: "Add account" });
  add.focus();
  if (add.hasAttribute("aria-haspopup")) {
    fireEvent.keyDown(add, { key: "Enter" });
    fireEvent.keyDown(await screen.findByRole("menuitem", { name: "Manage accounts and fallback" }), { key: "Enter" });
  } else {
    fireEvent.click(add, { detail: 0 });
  }
  const back = await screen.findByRole("button", { name: "Back to agents and providers" });
  expect(document.activeElement).toBe(back);
  if (host === "Web") fireEvent.keyDown(back, { key: "Escape" });
  else fireEvent.click(back, { detail: 0 });
  await waitFor(() => expect(document.activeElement).toBe(add));
  expect(screen.queryByRole("heading", { name: "Account pool" })).toBeNull();
});
