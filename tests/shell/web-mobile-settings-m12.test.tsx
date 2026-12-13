// @vitest-environment jsdom

import React from "react";
import "@testing-library/jest-dom/vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../shell/src/components/terminal/TerminalApp.js", () => ({ TerminalApp: () => <div data-testid="terminal-app" /> }));
vi.mock("../../shell/src/components/mobile/MobileShell.js", () => ({ MobileShell: () => <div data-testid="classic-mobile-shell" /> }));
vi.mock("../../shell/src/components/mobile/studio/use-web-mobile-studio-flag.js", () => ({ useWebMobileStudioFlag: () => true, useWebMobileStoreFlag: () => true }));
vi.mock("../../shell/src/lib/shell-profile.js", () => ({ useShellProfile: () => ({ name: "Hamed Example", email: "hamed@example.com", canSignOut: true }) }));
vi.mock("../../shell/src/hooks/useMatrixBillingAccess.js", () => ({ useMatrixBillingAccess: () => ({ entitlement: { planSlug: "matrix_free" } }) }));
vi.mock("../../shell/src/lib/shell-account.js", () => ({
  useShellAccount: () => ({ email: "hamed@example.com", signInMethods: "Apple, Google", devices: { count: 2, detail: "This device, Chrome on Mac" } }),
}));
const mockSignOut = vi.fn(async () => undefined);
vi.mock("../../shell/src/lib/use-shell-sign-out.js", () => ({ useShellSignOut: () => ({ signingOut: false, error: null, signOut: mockSignOut }) }));
const mockChange = vi.fn(async () => undefined);
vi.mock("../../shell/src/hooks/use-appearance-mode.js", () => ({ useAppearanceMode: () => ({ value: { mode: "dark" }, resolvedMode: "dark", loaded: true, loadError: false, busy: false, error: null, change: mockChange }) }));
// A V3 snapshot complete enough for the desktop's status rule (@matrix-os/ui/provider-harness-status).
const unreported = { kind: "unavailable", authority: "unavailable", state: "unavailable", scope: "account", reason: "provider_does_not_report", asOf: null };
const mockSnapshot = {
  accounts: [{ id: "acc_1", displayName: "ChatGPT Pro", accessSourceId: "src_1", providerId: "openai", authState: "authenticated" }],
  accessSources: [
    { id: "src_1", kind: "harness_profile", harness: "codex", providerId: "openai", accountId: "acc_1", displayName: "Pro", fundingKind: "owner_account", eligibleModelIds: ["gpt-5"],
      usage: { kind: "subscription_allowance", authority: "provider_allowance", state: "current", scope: "account", usedBasisPoints: 1_800, resetsAt: "2026-12-11T09:00:00.000Z", asOf: "2026-12-09T12:00:00.000Z" },
      readiness: { state: "ready", checkedAt: "2026-12-09T12:00:00.000Z", staleAfter: "2099-01-01T00:00:00.000Z", action: "none", safeReason: "ready" } },
    { id: "src_oc", kind: "harness_profile", harness: "opencode", providerId: "opencode", accountId: null, displayName: "OpenCode account", fundingKind: "owner_account", eligibleModelIds: ["opencode:big-pickle"], usage: unreported,
      readiness: { state: "unknown", checkedAt: null, staleAfter: null, action: "retry", safeReason: "unknown" },
      localObservation: { state: "not_required", checkedAt: "2026-12-09T12:00:00.000Z", staleAfter: "2099-01-01T00:00:00.000Z" } },
  ],
  modelProviders: [
    { id: "openai", displayName: "OpenAI", models: [{ id: "gpt-5", displayName: "GPT-5", enabled: true }] },
    { id: "opencode", displayName: "OpenCode", models: [{ id: "opencode:big-pickle", displayName: "Big Pickle", enabled: true }] },
  ],
  gatewayPolicy: null, configurationHarnessKinds: ["codex", "pi", "opencode"], access: { mode: "writable" }, supportedActions: ["start_login", "set_harness_enabled"], refreshedAt: "2026-12-09T12:00:00.000Z",
  harnesses: [
    { id: "h_codex", harness: "codex", displayName: "Codex", installState: "installed", authState: "authenticated", connectivity: "connected", enabled: true, configuredEnabled: true, selectedAccountId: "acc_1", accountIds: ["acc_1"], accessSourceId: "src_1", loginMethods: ["browser"], route: { kind: "configurable", providerId: "openai", modelId: "gpt-5" } },
    { id: "h_pi", harness: "pi", displayName: "Pi", installState: "installed", authState: "unauthenticated", connectivity: "unknown", enabled: true, configuredEnabled: true, selectedAccountId: null, accountIds: [], accessSourceId: null, loginMethods: ["browser"], route: { kind: "configurable", providerId: "openai", modelId: "gpt-5" } },
    // Free OpenCode: authState stays unknown, yet desktop reads it Ready (QA c12cf3d727 showed mobile '0 ready' here).
    { id: "h_oc", harness: "opencode", displayName: "OpenCode", installState: "installed", authState: "unknown", connectivity: "unknown", enabled: true, configuredEnabled: true, selectedAccountId: null, accountIds: [], accessSourceId: "src_oc", loginMethods: ["terminal"], route: { kind: "configurable", providerId: "opencode", modelId: "opencode:big-pickle" } },
  ],
};
vi.mock("../../shell/src/lib/provider-settings-transport.js", () => ({ createProviderSettingsTransport: () => ({ getSnapshot: async () => mockSnapshot }) }));
vi.mock("../../shell/src/lib/shell-auth-identity.js", () => ({ useShellAuthIdentity: () => ({ isLoaded: true, userId: "user_1", sessionId: "sess_1", getToken: async () => "token" }) }));
vi.mock("../../shell/src/components/Settings.js", () => ({
  Settings: ({ open, defaultSection, onOpenChange }: { open: boolean; defaultSection?: string; onOpenChange: (open: boolean) => void }) => (
    open ? <div role="dialog" aria-label="Settings" data-section={defaultSection}><button type="button" onClick={() => onOpenChange(false)}>Close settings</button></div> : null
  ),
}));

import { MobileShellSwitch } from "../../shell/src/components/mobile/studio/MobileShellSwitch.js";
import { useMobileShellStore } from "../../shell/src/stores/mobile-shell-store.js";

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function routes() {
  return vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("/api/auth/computers")) {
      return json({ items: [{ handle: "alice", runtimeSlot: "primary", label: "Main Computer", availability: "available", kind: "customer", gatewayPath: "/vm/alice", capabilities: [] }], hasMore: false, limit: 20, selectedSlot: "primary" });
    }
    if (url.includes("/api/terminal/workspaces")) return json({ workspaces: [] });
    return json({}, 404);
  });
}

function renderMore() {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MobileShellSwitch launchAppPath={null} sharedTerminalScopeId={null} onOpenCommandPalette={() => undefined} cacheScope={undefined as never} />
    </QueryClientProvider>,
  );
}

async function openSettings() {
  renderMore();
  fireEvent.click(await screen.findByRole("button", { name: /^Settings/ }));
  return screen.findByRole("heading", { name: "Settings" });
}

describe("Web Mobile More and Settings (M12.1 3233:10181, M12.2 3233:10423)", () => {
  beforeEach(() => {
    useMobileShellStore.setState({ tab: "more", selection: "all", filter: "all", openSession: null, openItem: null, classic: false, classicLaunch: null, sharedWithMe: null });
    vi.spyOn(globalThis, "fetch").mockImplementation(routes());
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("groups More as Figma M12.1: Team and Browser runs, then Apps, then You, each row with an icon and a chevron", async () => {
    renderMore();
    await screen.findByRole("heading", { name: "More" });
    // Matrix Store and Browser runs appear once the home computer is known.
    expect(await screen.findByRole("button", { name: /^Matrix Store/ })).toBeInTheDocument();
    expect(screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent)).toEqual(["Apps", "You"]);
    const rows = screen.getAllByRole("button").filter((b) => b.dataset.moreRow);
    expect(rows.map((b) => b.dataset.moreRow)).toEqual(["shared", "browser", "store", "files", "apps", "chats", "settings"]);
    for (const row of rows) expect(row.querySelectorAll("svg")).toHaveLength(2);
    expect(screen.queryByRole("button", { name: /^(Terminal|Academy)/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /^Team/ }));
    expect(await screen.findByRole("heading", { name: "Shared with me" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    fireEvent.click(await screen.findByRole("button", { name: /^Browser runs/ }));
    expect(await screen.findByRole("heading", { name: "Browser runs" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    fireEvent.click(await screen.findByRole("button", { name: /^Files/ }));
    expect(useMobileShellStore.getState()).toMatchObject({ classic: true, classicLaunch: "__file-browser__" });
  });

  it("shows the profile and the Settings rows in Figma order with known values", async () => {
    await openSettings();
    const profile = screen.getByRole("button", { name: /^Hamed Example/ });
    expect(profile).toHaveTextContent("HE");
    expect(profile).toHaveTextContent("hamed@example.com");
    const rows = screen.getAllByRole("button").filter((b) => b.dataset.settingsRow);
    expect(rows.map((b) => b.dataset.settingsRow)).toEqual(["computers", "providers", "rabbits", "notifications", "appearance", "identity", "billing", "account"]);
    expect(within(rows[0]!).getByText("1")).toBeInTheDocument();
    expect(within(rows[4]!).getByText("Dark")).toBeInTheDocument();
    // M12.2 (QA c12cf3d727 scored 'no row icons or chevrons; Billing has no value'): an icon tile and a chevron on
    // every row, the plan on Billing and on the profile card, as Native.
    for (const row of rows) expect(row.querySelectorAll("svg")).toHaveLength(2);
    expect(within(rows[6]!).getByText("Free")).toBeInTheDocument();
    expect(profile).toHaveTextContent("hamed@example.com · Free plan");
    expect(profile.querySelector("svg")).not.toBeNull();
  });

  it("opens the shared Settings at the matching section, and returns to Settings home on close", async () => {
    await openSettings();
    fireEvent.click(screen.getByRole("button", { name: /^Billing/ }));
    expect(screen.getByRole("dialog", { name: "Settings" })).toHaveAttribute("data-section", "billing");
    fireEvent.click(screen.getByRole("button", { name: "Close settings" }));
    expect(screen.queryByRole("dialog", { name: "Settings" })).toBeNull();
  });

  it("Computers lists each computer and adds one with its code; Rabbits opens the Rabbits tab", async () => {
    await openSettings();
    fireEvent.click(screen.getByRole("button", { name: /^Computers/ }));
    expect(await screen.findByRole("heading", { name: "Computers" })).toBeInTheDocument();
    expect(screen.getByText("Main computer")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /^Add a computer/ }));
    expect(await screen.findByRole("textbox")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    fireEvent.click(await screen.findByRole("button", { name: /^Rabbits and approvals/ }));
    expect(useMobileShellStore.getState().tab).toBe("rabbits");
  });
});

describe("Web Mobile Computers and Appearance (M12.4 3233:10646, M12.7 3233:10999)", () => {
  beforeEach(() => {
    vi.stubGlobal("matchMedia", vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })));
    useMobileShellStore.setState({ tab: "more", selection: "all", filter: "all", openSession: null, openItem: null, classic: false, classicLaunch: null });
    vi.spyOn(globalThis, "fetch").mockImplementation(routes());
    mockChange.mockClear();
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    window.localStorage.clear();
  });

  it("lists each computer with its kind, status word and the count, like Native", async () => {
    await openSettings();
    fireEvent.click(screen.getByRole("button", { name: /^Computers/ }));
    expect(await screen.findByText("1 computer")).toBeInTheDocument();
    const row = screen.getByRole("listitem");
    expect(row).toHaveTextContent("Main computer");
    expect(row).toHaveTextContent("Matrix cloud");
    expect(row).toHaveTextContent("Online");
    expect(screen.getByRole("button", { name: "Add a computer" })).toBeInTheDocument();
    // M12.4 (QA c12cf3d727: 'blank grey circles, no chevrons, no header +'): a kind icon and a chevron on the row,
    // + in the header opens Add a computer, and a row opens Studio on that computer.
    expect(row.querySelectorAll("svg")).toHaveLength(2);
    fireEvent.click(screen.getByRole("button", { name: "Add computer" }));
    expect(await screen.findByRole("textbox")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    fireEvent.click(within(await screen.findByRole("listitem")).getByRole("button", { name: /^Main computer/ }));
    expect(useMobileShellStore.getState()).toMatchObject({ tab: "studio", selection: "alice:primary" });
  });

  it("chooses System, Light or Dark and remembers reduced motion when Appearance is reopened", async () => {
    await openSettings();
    fireEvent.click(screen.getByRole("button", { name: /^Appearance/ }));
    const theme = await screen.findByRole("radiogroup", { name: "Theme" });
    expect(within(theme).getAllByRole("radio").map((r) => [r.textContent, r.getAttribute("aria-checked")])).toEqual([["System", "false"], ["Light", "false"], ["Dark", "true"]]);
    fireEvent.click(within(theme).getByRole("radio", { name: "Light" }));
    expect(mockChange).toHaveBeenCalledWith({ mode: "light" });
    const motion = screen.getByRole("switch", { name: "Reduce motion" });
    expect(motion).toHaveAttribute("aria-checked", "false");
    fireEvent.click(motion);
    expect(motion).toHaveAttribute("aria-checked", "true");
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    fireEvent.click(await screen.findByRole("button", { name: /^Appearance/ }));
    expect(screen.getByRole("switch", { name: "Reduce motion" })).toHaveAttribute("aria-checked", "true");
  });
});

describe("Web Mobile Agents and providers (M12.5 3233:10782)", () => {
  beforeEach(() => {
    useMobileShellStore.setState({ tab: "more", selection: "all", filter: "all", openSession: null, openItem: null, classic: false, classicLaunch: null });
    vi.spyOn(globalThis, "fetch").mockImplementation(routes());
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("lists each harness with its account and what pays, and Sign in opens the provider settings", async () => {
    await openSettings();
    // The desktop's rule: Codex and the free OpenCode route are ready (QA c12cf3d727 showed '0 ready').
    expect(await screen.findByText("2 ready")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /^Agents and providers/ }));
    const codex = await screen.findByRole("listitem", { name: "Codex" });
    expect(codex).toHaveTextContent("ChatGPT Pro · Ready");
    expect(codex).toHaveTextContent("Paid through Pro");
    expect(screen.getByRole("listitem", { name: "OpenCode" })).toHaveTextContent("Ready");
    const pi = screen.getByRole("listitem", { name: "Pi" });
    expect(pi).toHaveTextContent("Not connected");
    fireEvent.click(within(pi).getByRole("button", { name: "Sign in" }));
    expect(screen.getByRole("dialog", { name: "Settings" })).toHaveAttribute("data-section", "agents-providers");
  });

  it("shows every account's usage the way the desktop Accounts page does", async () => {
    await openSettings();
    fireEvent.click(screen.getByRole("button", { name: /^Agents and providers/ }));
    const usage = await screen.findByRole("region", { name: "Usage" });
    const row = within(usage).getByRole("listitem", { name: "ChatGPT Pro" });
    expect(row).toHaveTextContent("Codex");
    expect(row).toHaveTextContent("82% left");
    expect(row).toHaveTextContent("Resets Dec 11, 2026");
    const meter = within(row).getByRole("meter", { name: "ChatGPT Pro used" });
    expect(meter).toHaveAttribute("aria-valuenow", "18");
    expect(meter.firstElementChild).toHaveStyle({ width: "18%" });
  });
});

describe("Web Mobile Account) (M12.10 3233:11519)", () => {
  beforeEach(() => {
    useMobileShellStore.setState({ tab: "more", selection: "all", filter: "all", openSession: null, openItem: null, classic: false, classicLaunch: null });
    vi.spyOn(globalThis, "fetch").mockImplementation(routes());
    mockSignOut.mockClear();
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("shows the email, sign-in methods and devices card, and signs out of this device", async () => {
    await openSettings();
    fireEvent.click(screen.getByRole("button", { name: /^Account/ }));
    expect(await screen.findByRole("heading", { name: "Account" })).toBeInTheDocument();
    const card = screen.getByRole("list", { name: "Account" });
    expect(within(card).getByText("Email").closest("li")).toHaveTextContent("hamed@example.com");
    expect(within(card).getByText("Apple, Google")).toBeInTheDocument();
    expect(within(card).getByText("This device, Chrome on Mac")).toBeInTheDocument();
    expect(within(card).getByText("2")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Sign out of this device" }));
    expect(mockSignOut).toHaveBeenCalled();
  });

  it("M12.10: Export everything and Delete account open the platform page Web Desktop uses, as separate actions", async () => {
    await openSettings();
    fireEvent.click(screen.getByRole("button", { name: /^Account/ }));
    const exportLink = await screen.findByRole("link", { name: /Export everything/ });
    expect(exportLink).toHaveTextContent("Backed-up files and account records");
    const deleteLink = screen.getByRole("link", { name: "Delete account" });
    for (const link of [exportLink, deleteLink]) {
      expect(link).toHaveAttribute("href", "https://app.matrix-os.com/account/delete");
      expect(link).toHaveAttribute("target", "_blank");
      expect(link).toHaveAttribute("rel", "noreferrer");
    }
  });
});
