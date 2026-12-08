// @vitest-environment jsdom

import React from "react";
import "@testing-library/jest-dom/vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../shell/src/components/terminal/TerminalApp.js", () => ({
  TerminalApp: ({ initialSessionId }: { initialSessionId?: string }) => <div data-testid="terminal-app">{initialSessionId}</div>,
}));
vi.mock("../../shell/src/components/mobile/MobileShell.js", () => ({ MobileShell: () => <div data-testid="classic-mobile-shell" /> }));
let mockFlag: boolean | null = true;
vi.mock("../../shell/src/components/mobile/studio/use-web-mobile-studio-flag.js", () => ({ useWebMobileStudioFlag: () => mockFlag }));

import { MobileShellSwitch } from "../../shell/src/components/mobile/studio/MobileShellSwitch.js";
import { useMobileShellStore } from "../../shell/src/stores/mobile-shell-store.js";

const NOW = Date.now();

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function routes(overrides: Record<string, () => Response> = {}) {
  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    for (const [prefix, respond] of Object.entries(overrides)) if (url.includes(prefix)) return respond();
    if (url.endsWith("/api/auth/computers")) {
      return json({ items: [{ handle: "alice", runtimeSlot: "primary", label: "Main Computer", availability: "available", kind: "customer", gatewayPath: "/vm/alice", capabilities: [] }], hasMore: false, limit: 20, selectedSlot: "primary" });
    }
    if (url.includes("/api/terminal/workspaces")) {
      return json({ workspaces: [{ id: "tws_1", projectId: "matrix-os", tabs: [
        { id: "tt_1", name: "fix-ci", status: "running", revision: 1, agent: { providerId: "claude" } },
        { id: "tt_2", name: "dev server", status: "idle", revision: 1 },
      ] }] });
    }
    if (url.includes("/api/agents/inbox")) {
      return json({ nextCursor: null, items: [{
        id: "inb_1", source: "agents", kind: "approval", state: "needs_you", title: "Approve 3 file changes",
        actor: { name: "ux-pass", harness: "codex" }, createdAt: NOW - 60_000, revision: 1,
        approval: { approvalId: "apr_1", revision: 4, actionDigest: "a".repeat(64), sessionGeneration: 2, actionSummary: "Edit 3 files", options: ["allow_once", "deny"], expiresAt: NOW + 120_000 },
      }] });
    }
    if (url.includes("/decision")) return json({ outcome: "applied", decisionId: "dec_1", body: JSON.parse(String(init?.body)) });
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

describe("Web Mobile Studio (spec 2794 A6)", () => {
  beforeEach(() => {
    mockFlag = true;
    useMobileShellStore.setState({ tab: "studio", selection: "all", filter: "all", openSession: null, openItem: null, classic: false });
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("keeps the classic launcher when the flags are off or still loading", () => {
    mockFlag = false;
    renderSwitch();
    expect(screen.getByTestId("classic-mobile-shell")).toBeInTheDocument();
    cleanup();
    mockFlag = null;
    renderSwitch();
    expect(screen.getByTestId("classic-mobile-shell")).toBeInTheDocument();
  });

  it("shows Studio with real computers and sessions and the inbox badge", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(routes());
    renderSwitch();
    await screen.findByText("fix-ci · claude");
    expect(screen.getByTestId("web-studio-subtitle")).toHaveTextContent("1 running");
    expect(screen.getByRole("tab", { name: "Inbox, 1 need you" })).toBeInTheDocument();
  });

  it("opens a session of this computer in the terminal, and says when it only knows this computer", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(routes({ "/api/auth/computers": () => json({}, 500) }));
    renderSwitch();
    expect(await screen.findByText("This computer only")).toBeInTheDocument();
    fireEvent.click(await screen.findByText("fix-ci · claude"));
    expect(screen.getByTestId("terminal-app")).toHaveTextContent("tws_1:tt_1");
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(screen.queryByTestId("terminal-app")).toBeNull();
  });

  it("approves from the Inbox with the bound decision", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(routes());
    renderSwitch();
    fireEvent.click(await screen.findByRole("tab", { name: "Inbox, 1 need you" }));
    fireEvent.click(await screen.findByRole("button", { name: "Review" }));
    expect(screen.getByTestId("web-approval-card")).toBeInTheDocument();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Approve" })); });
    await waitFor(() => expect(fetchMock.mock.calls.some(([url]) => String(url).includes("/api/agents/approvals/apr_1/decision"))).toBe(true));
    const call = fetchMock.mock.calls.find(([url]) => String(url).includes("/decision"))!;
    expect(JSON.parse(String(call[1]?.body))).toMatchObject({ revision: 4, decision: "allow_once", actionDigest: "a".repeat(64), sessionGeneration: 2 });
    expect(await screen.findByText("Approved. The agent continues.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Undo" })).toBeInTheDocument();
  });

  it("never claims all caught up when the inbox cannot be read", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(routes({ "/api/agents/inbox": () => json({}, 500) }));
    renderSwitch();
    fireEvent.click(await screen.findByRole("tab", { name: "Inbox" }));
    expect(await screen.findByTestId("web-inbox-cant-confirm")).toBeInTheDocument();
    expect(screen.queryByTestId("web-inbox-caught-up")).toBeNull();
  });

  it("switches to the classic launcher from More", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(routes());
    renderSwitch();
    fireEvent.click(screen.getByRole("tab", { name: "More" }));
    fireEvent.click(screen.getByText("Classic launcher"));
    expect(screen.getByTestId("classic-mobile-shell")).toBeInTheDocument();
  });
});

import { WebPushPrePrompt } from "../../shell/src/components/mobile/web-push/WebPushPrePrompt.js";
import { WebPushSettingsRow } from "../../shell/src/components/mobile/web-push/WebPushSettingsRow.js";

describe("Web Push opt-in (83.10, 83.11)", () => {
  const original = { Notification: (window as { Notification?: unknown }).Notification, sw: (navigator as { serviceWorker?: unknown }).serviceWorker };
  function browser(permission: NotificationPermission, request: NotificationPermission = "granted") {
    const NotificationMock = Object.assign(vi.fn(), { permission, requestPermission: vi.fn(async () => request) });
    Object.defineProperty(window, "Notification", { value: NotificationMock, configurable: true, writable: true });
    Object.defineProperty(navigator, "serviceWorker", { value: {}, configurable: true });
    return NotificationMock;
  }
  afterEach(() => {
    cleanup();
    window.localStorage.clear();
    Object.defineProperty(window, "Notification", { value: original.Notification, configurable: true, writable: true });
    Object.defineProperty(navigator, "serviceWorker", { value: original.sw, configurable: true });
  });

  it("explains first, asks the browser only after Allow, and confirms with a first notification", async () => {
    const notification = browser("default");
    render(<WebPushPrePrompt agentStarted needsYouNow={false} />);
    expect(notification.requestPermission).not.toHaveBeenCalled();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Allow notifications" })); });
    expect(notification.requestPermission).toHaveBeenCalledTimes(1);
    expect(notification).toHaveBeenCalledWith("Matrix", { body: "Notifications are on for this browser." });
  });

  it("Not now does not re-ask for 14 days", () => {
    browser("default");
    render(<WebPushPrePrompt agentStarted needsYouNow />);
    fireEvent.click(screen.getByRole("button", { name: "Not now" }));
    cleanup();
    render(<WebPushPrePrompt agentStarted needsYouNow />);
    expect(screen.queryByTestId("web-push-preprompt")).toBeNull();
  });

  it("a blocked browser gets help in Settings, not a toggle", () => {
    browser("denied");
    render(<WebPushSettingsRow />);
    expect(screen.getByTestId("web-push-settings-row")).toHaveTextContent("Allow notifications for app.matrix-os.com");
    expect(screen.queryByRole("button", { name: "Turn on" })).toBeNull();
  });
});
