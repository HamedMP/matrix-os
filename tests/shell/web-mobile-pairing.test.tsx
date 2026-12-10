// @vitest-environment jsdom

import React from "react";
import "@testing-library/jest-dom/vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../shell/src/components/terminal/TerminalApp.js", () => ({ TerminalApp: () => <div data-testid="terminal-app" /> }));
vi.mock("../../shell/src/components/mobile/MobileShell.js", () => ({ MobileShell: () => <div data-testid="classic-mobile-shell" /> }));
vi.mock("../../shell/src/components/mobile/studio/use-web-mobile-studio-flag.js", () => ({ useWebMobileStudioFlag: () => true, useWebMobileStoreFlag: () => false }));
vi.mock("../../shell/src/lib/shell-profile.js", () => ({ useShellProfile: () => ({ name: null, email: null, canSignOut: false }) }));
vi.mock("../../shell/src/lib/shell-account.js", () => ({ useShellAccount: () => null }));
vi.mock("../../shell/src/hooks/useMatrixBillingAccess.js", () => ({ useMatrixBillingAccess: () => ({ entitlement: null }) }));
vi.mock("../../shell/src/hooks/use-appearance-mode.js", () => ({ useAppearanceMode: () => ({ value: { mode: "light" }, resolvedMode: "light", loaded: true, loadError: false, busy: false, error: null, change: async () => undefined }) }));
let mockOwnerToken: string | null = "clerk-owner";
vi.mock("../../shell/src/lib/shell-auth-identity.js", () => ({
  useShellAuthIdentity: () => ({ isLoaded: true, userId: "owner", sessionId: "sess", getToken: async () => mockOwnerToken }),
}));

import { MobileShellSwitch } from "../../shell/src/components/mobile/studio/MobileShellSwitch.js";
import { useMobileShellStore } from "../../shell/src/stores/mobile-shell-store.js";

const LOOKUP = {
  userCode: "K7M4-P9Q2", hostname: "old-thinkpad", os: "Ubuntu 24.04", arch: "x86_64", cpus: 4, ramGb: 8, diskFreeGb: 142,
  nonRoot: true, footprint: "lightweight", transport: "tailscale", endpointHint: "100.88.14.9", fingerprint: "SHA256:9f8a…4c21",
  requesterPrefix: "82.114.22.0/24", requestedAt: "2026-12-08T19:00:00.000Z", expiresAt: "2026-12-08T19:15:00.000Z",
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function routes(overrides: Record<string, () => Response> = {}) {
  return vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    for (const [path, respond] of Object.entries(overrides)) if (url.includes(path)) return respond();
    if (url.includes("/api/auth/computers")) {
      return json({ items: [{ handle: "alice", runtimeSlot: "primary", label: "Main Computer", availability: "available", kind: "customer", gatewayPath: "/vm/alice", capabilities: [] }], hasMore: false, limit: 20, selectedSlot: "primary" });
    }
    if (url.includes("/api/terminal/workspaces")) return json({ workspaces: [] });
    if (url.includes("/api/auth/compute-enrollments/lookup")) return json(LOOKUP);
    if (url.includes("/api/auth/compute-enrollments/approve")) return json({ ok: true });
    if (url.includes("/api/auth/compute-enrollments/deny")) return json({ ok: true });
    return json({}, 404);
  });
}

function renderSwitch() {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MobileShellSwitch launchAppPath={null} sharedTerminalScopeId={null} onOpenCommandPalette={() => undefined} cacheScope={undefined as never} />
    </QueryClientProvider>,
  );
}

async function openPairing() {
  renderSwitch();
  // M12: More › Settings › Computers › Add a computer.
  fireEvent.click(await screen.findByRole("button", { name: /^Settings/ }));
  fireEvent.click(await screen.findByRole("button", { name: /^Computers/ }));
  fireEvent.click(await screen.findByRole("button", { name: /^Add a computer/ }));
  return screen.getByRole("textbox", { name: "Pairing code" });
}

const bodyOf = (fetchMock: ReturnType<typeof routes>, path: string) =>
  JSON.parse(String(fetchMock.mock.calls.find(([url]) => String(url).includes(path))?.[1]?.body ?? "null"));

describe("Web Mobile M19 Pair a computer (spec 2798)", () => {
  beforeEach(() => {
    useMobileShellStore.setState({ tab: "more", selection: "all", filter: "all", openSession: null, openItem: null, classic: false, classicLaunch: null });
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("enters the code, reviews the computer and approves it (M19.1 → M19.2)", async () => {
    const fetchMock = routes();
    vi.spyOn(globalThis, "fetch").mockImplementation(fetchMock);
    const code = await openPairing();
    fireEvent.change(code, { target: { value: "k7m4p9q2" } });
    expect(code).toHaveValue("K7M4-P9Q2");
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(await screen.findByText("Pair old-thinkpad?")).toBeInTheDocument();
    expect(screen.getByText("Ubuntu 24.04 · x86_64 · non-root")).toBeInTheDocument();
    expect(screen.getByText("SHA256:9f8a…4c21")).toBeInTheDocument();
    expect(bodyOf(fetchMock, "/compute-enrollments/lookup")).toEqual({ userCode: "K7M4P9Q2" });
    fireEvent.click(screen.getByRole("button", { name: "Approve" }));
    expect(await screen.findByText("old-thinkpad is approved")).toBeInTheDocument();
    expect(bodyOf(fetchMock, "/compute-enrollments/approve")).toEqual({ userCode: "K7M4P9Q2" });
    const approve = fetchMock.mock.calls.find(([url]) => String(url).includes("/approve"));
    expect(approve?.[1]?.signal).toBeInstanceOf(AbortSignal);
    // Spec 2798 §5.2: an explicit Clerk owner bearer, not only the page's session (WS-15).
    for (const path of ["/compute-enrollments/lookup", "/compute-enrollments/approve"]) {
      const call = fetchMock.mock.calls.find(([url]) => String(url).includes(path));
      expect((call?.[1]?.headers as Record<string, string>).Authorization).toBe("Bearer clerk-owner");
    }
  });

  it("asks to sign in instead of sending a code without the owner's account", async () => {
    mockOwnerToken = null;
    const fetchMock = routes();
    vi.spyOn(globalThis, "fetch").mockImplementation(fetchMock);
    fireEvent.change(await openPairing(), { target: { value: "K7M4P9Q2" } });
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Pairing needs your Matrix account. Sign in and try again.");
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes("/compute-enrollments/"))).toBe(false);
    mockOwnerToken = "clerk-owner";
  });

  it("Deny refuses the computer and says so", async () => {
    const fetchMock = routes();
    vi.spyOn(globalThis, "fetch").mockImplementation(fetchMock);
    fireEvent.change(await openPairing(), { target: { value: "K7M4-P9Q2" } });
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    fireEvent.click(await screen.findByRole("button", { name: "Deny" }));
    expect(await screen.findByText("old-thinkpad was not paired")).toBeInTheDocument();
    expect(bodyOf(fetchMock, "/compute-enrollments/deny")).toEqual({ userCode: "K7M4P9Q2" });
  });

  it("keeps Continue off until the code is 8 letters or digits", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(routes());
    const code = await openPairing();
    fireEvent.change(code, { target: { value: "K7M4-P9" } });
    expect(screen.getByRole("button", { name: "Continue" })).toBeDisabled();
  });

  it("says when a code is unknown or expired and offers nothing to approve", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(routes({ "/compute-enrollments/lookup": () => json({ error: "not_found /srv/x" }, 404) }));
    fireEvent.change(await openPairing(), { target: { value: "K7M4P9Q2" } });
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't find that code. Check it on the computer and try again.");
    expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
  });

  it("an approval that fails keeps the review open to try again", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(routes({ "/compute-enrollments/approve": () => json({ error: "db down" }, 503) }));
    fireEvent.change(await openPairing(), { target: { value: "K7M4P9Q2" } });
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    fireEvent.click(await screen.findByRole("button", { name: "Approve" }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("Couldn't approve. Try again."));
    expect(screen.getByRole("button", { name: "Approve" })).toBeEnabled();
  });

  it("a managed-network request needs the unchecked consent before Approve, and sends networkMode with it", async () => {
    const fetchMock = routes({ "/compute-enrollments/lookup": () => json({ ...LOOKUP, networkMode: "matrix_headscale" }) });
    vi.spyOn(globalThis, "fetch").mockImplementation(fetchMock);
    fireEvent.change(await openPairing(), { target: { value: "k7m4p9q2" } });
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    const consent = await screen.findByRole("checkbox", { name: "Connect this computer to your Matrix network so it can reach your other computers." });
    expect(consent).not.toBeChecked();
    expect(screen.getByRole("button", { name: "Approve" })).toBeDisabled();
    fireEvent.click(consent);
    fireEvent.click(screen.getByRole("button", { name: "Approve" }));
    expect(await screen.findByText("old-thinkpad is approved")).toBeInTheDocument();
    expect(bodyOf(fetchMock, "/compute-enrollments/approve")).toEqual({ userCode: "K7M4P9Q2", networkMode: "matrix_headscale" });
  });

  it("an ordinary request shows no consent; a 409 network_mode_mismatch keeps the review open", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(routes({ "/compute-enrollments/approve": () => json({ error: "network_mode_mismatch" }, 409) }));
    fireEvent.change(await openPairing(), { target: { value: "k7m4p9q2" } });
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    await screen.findByText("Pair old-thinkpad?");
    expect(screen.queryByRole("checkbox")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Approve" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("This request changed on the computer. Check the code again.");
    expect(screen.getByText("Pair old-thinkpad?")).toBeInTheDocument();
  });

  it("an optional Matrix network offer approves unticked as own Tailscale (WS-15 c147f79c6d)", async () => {
    const fetchMock = routes({ "/compute-enrollments/lookup": () => json({ ...LOOKUP, networkMode: "matrix_headscale", networkModeRequired: false }) });
    vi.spyOn(globalThis, "fetch").mockImplementation(fetchMock);
    fireEvent.change(await openPairing(), { target: { value: "k7m4p9q2" } });
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(await screen.findByRole("checkbox")).not.toBeChecked();
    expect(screen.getByText("Leave this off to keep it on your own Tailscale.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Approve" }));
    expect(await screen.findByText("old-thinkpad is approved")).toBeInTheDocument();
    expect(bodyOf(fetchMock, "/compute-enrollments/approve")).toEqual({ userCode: "K7M4P9Q2" });
  });
});
