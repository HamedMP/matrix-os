// @vitest-environment jsdom

import React from "react";
import "@testing-library/jest-dom/vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../shell/src/components/terminal/TerminalApp.js", () => ({
  TerminalApp: ({ initialSessionId, persistence, layoutId, ownership }: { initialSessionId?: string; persistence?: string; layoutId?: string; ownership?: string }) => (
    <div data-testid="terminal-app" data-persistence={persistence ?? "durable"} data-layout-id={layoutId} data-ownership={ownership}>{initialSessionId}</div>
  ),
}));
vi.mock("../../shell/src/components/mobile/MobileShell.js", () => ({ MobileShell: () => <div data-testid="classic-mobile-shell" /> }));
let mockFlag: boolean | null = true;
vi.mock("../../shell/src/components/mobile/studio/use-web-mobile-studio-flag.js", () => ({ useWebMobileStudioFlag: () => mockFlag, useWebMobileStoreFlag: () => true }));

import { MobileShellSwitch } from "../../shell/src/components/mobile/studio/MobileShellSwitch.js";
import { useMobileShellStore } from "../../shell/src/stores/mobile-shell-store.js";

const NOW = Date.now();
const APPROVAL_ID = "11111111-1111-4111-8111-111111111111";
function wireApproval(over: Record<string, unknown> = {}) {
  return {
    id: APPROVAL_ID, nodeId: "n", workspaceId: "tws_1", tabId: "tt_1", harness: "codex", requestId: "r",
    sessionGeneration: "2", actionSummary: "Edit 3 files", actionDigest: "a".repeat(64),
    options: [{ decision: "allow_once", label: "Approve" }, { decision: "deny", label: "Deny" }],
    state: "pending", decision: null, decidedVia: null, decisionId: null, revision: 4,
    holdUntil: new Date(NOW + 120_000).toISOString(), expiresAt: new Date(NOW + 120_000).toISOString(), createdAt: new Date(NOW).toISOString(), decidedAt: null, appliedAt: null,
    ...over,
  };
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function routes(overrides: Record<string, () => Response> = {}) {
  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    for (const [prefix, respond] of Object.entries(overrides)) if (url.includes(prefix)) return respond();
    if (url.includes("/api/auth/computers")) {
      return json({ items: [{ handle: "alice", runtimeSlot: "primary", label: "Main Computer", availability: "available", kind: "customer", gatewayPath: "/vm/alice", capabilities: [] }], hasMore: false, limit: 20, selectedSlot: "primary" });
    }
    if (url.includes("/api/terminal/workspaces")) {
      return json({ workspaces: [{ id: "tws_1", projectId: "matrix-os", tabs: [
        { id: "tt_1", name: "fix-ci", status: "running", revision: 1, agent: { providerId: "claude" } },
        { id: "tt_2", name: "dev server", status: "idle", revision: 1 },
      ] }] });
    }
    if (url.includes("/api/agents/inbox?limit=100")) {
      return json({ nextCursor: null, counts: {}, items: [{
        id: "22222222-2222-4222-8222-222222222222", source: "approval", sourceRef: "x", kind: "approval", state: "open", revision: 1,
        title: "Approve 3 file changes", preview: null, harness: "codex", computerId: null,
        target: { kind: "approval", approvalId: APPROVAL_ID, workspaceId: "tws_1", tabId: "tt_1" },
        actions: [], suggestedReplies: [], readAt: null, readDevice: null, snoozedUntil: null,
        createdAt: new Date(NOW - 60_000).toISOString(), updatedAt: new Date(NOW).toISOString(), seq: 1,
      }] });
    }
    if (url.includes("/decision")) {
      const body = JSON.parse(String(init?.body));
      return json({ approval: wireApproval({ state: "decided", decision: body.decision, decisionId: body.clientRequestId, revision: 5 }), replayed: false });
    }
    if (url.includes(`/api/agents/approvals/${APPROVAL_ID}`)) return json({ approval: wireApproval() });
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

  it("keeps the computer strip and filter chips full height above a long session list (QA phone receipt c12cf3d727)", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(routes());
    renderSwitch();
    await screen.findByText("fix-ci · claude");
    // jsdom has no layout: in a browser, a horizontally scrolling row inside the scrolling flex column shrinks to a sliver unless it opts out.
    expect(screen.getByTestId("web-computer-strip")).toHaveClass("shrink-0");
    expect(screen.getByTestId("web-filter-chips")).toHaveClass("shrink-0");
  });

  it("shows a checking status until the first computer summary finishes", async () => {
    const fetchDefault = routes();
    let finishSummary!: (response: Response) => void;
    const summary = new Promise<Response>((resolve) => { finishSummary = resolve; });
    vi.spyOn(globalThis, "fetch").mockImplementation((input, init) =>
      String(input).includes("/api/terminal/workspaces") ? summary : fetchDefault(input, init),
    );
    renderSwitch();
    expect(await screen.findByRole("button", { name: "All computers, Checking…" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Main computer, Checking…" })).toBeInTheDocument();
    finishSummary(json({ workspaces: [] }));
    expect(await screen.findByRole("button", { name: "All computers, Online, Nothing running" })).toBeInTheDocument();
  });

  it("reports unavailable computers when all summary requests have failed", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(routes({ "/api/terminal/workspaces": () => json({}, 404) }));
    renderSwitch();
    expect(await screen.findByRole("alert", {}, { timeout: 3_000 })).toHaveTextContent("Couldn't load Main computer");
    // M2.12: the failed computer offers Retry in place.
    const reads = vi.mocked(globalThis.fetch).mock.calls.length;
    fireEvent.click(within(screen.getByRole("alert")).getByRole("button", { name: "Retry" }));
    await vi.waitFor(() => expect(vi.mocked(globalThis.fetch).mock.calls.length).toBeGreaterThan(reads));
    expect(screen.getByRole("button", { name: "All computers, Offline, Can't reach computers" })).toBeInTheDocument();
    expect(screen.getByTestId("web-studio-subtitle")).toHaveTextContent("Can't reach computers");
  });

  it("opens a session of this computer in the terminal, and says when it only knows this computer", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(routes({ "/api/auth/computers": () => json({}, 404) }));
    renderSwitch();
    expect(await screen.findByText("This computer only")).toBeInTheDocument();
    fireEvent.click(await screen.findByText("fix-ci · claude"));
    expect(screen.getByTestId("terminal-app")).toHaveTextContent("tws_1:tt_1");
    // The phone view keeps its own layout (never the user's, Greptile #4134) and is durable:
    // ephemeral terminals delete their tabs on close, which would end the session (Codex run 2 P0).
    expect(screen.getByTestId("terminal-app").getAttribute("data-layout-id")).toMatch(/^term-layout_[0-9a-f]{32}$/);
    expect(screen.getByTestId("terminal-app")).toHaveAttribute("data-persistence", "durable");
    // M3.1: "‹ Studio" back, the session's name and agent, and the computer it runs on.
    expect(screen.getByRole("heading", { name: "fix-ci · claude" })).toBeInTheDocument();
    expect(screen.getByTestId("web-session-subtitle").textContent).not.toBe("");
    fireEvent.click(screen.getByRole("button", { name: "Back to Studio" }));
    expect(screen.queryByTestId("terminal-app")).toBeNull();
  });

  it("approves from the Inbox with the bound decision", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(routes());
    renderSwitch();
    fireEvent.click(await screen.findByRole("tab", { name: "Inbox, 1 need you" }));
    fireEvent.click(await screen.findByRole("button", { name: "Review" }));
    expect(screen.getByTestId("web-approval-card")).toBeInTheDocument();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Approve" })); });
    await waitFor(() => expect(fetchMock.mock.calls.some(([url]) => String(url).includes(`/api/agents/approvals/${APPROVAL_ID}/decision`))).toBe(true));
    const call = fetchMock.mock.calls.find(([url]) => String(url).includes("/decision"))!;
    expect(JSON.parse(String(call[1]?.body))).toMatchObject({ revision: 4, decision: "allow_once", actionDigest: "a".repeat(64), sessionGeneration: "2", device: "phone browser" });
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

  it("opens the app launcher from More → My apps", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(routes());
    renderSwitch();
    fireEvent.click(screen.getByRole("tab", { name: "More" }));
    fireEvent.click(screen.getByRole("button", { name: /^My apps/ }));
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

  it("explains first, asks the browser only after Allow, and never claims delivery it does not have (Codex P2)", async () => {
    const notification = browser("default");
    render(<WebPushPrePrompt agentStarted needsYouNow={false} />);
    expect(notification.requestPermission).not.toHaveBeenCalled();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Allow notifications" })); });
    expect(notification.requestPermission).toHaveBeenCalledTimes(1);
    // Permission is not delivery: no "notifications are on" notification until a subscription exists.
    expect(notification).not.toHaveBeenCalled();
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

describe("Web Mobile Rabbits, Brain and Store (C5, D4)", () => {
  beforeEach(() => {
    mockFlag = true;
    useMobileShellStore.setState({ tab: "studio", selection: "all", filter: "all", openSession: null, openItem: null, classic: false });
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  const rabbit = { rabbitId: "rb_1", handle: "pixel", name: "Pixel", career: "Designer", status: { state: "needs_you", asOf: "2026-12-08T02:00:00.000Z" }, home: { computerId: null, label: "Main Computer" }, today: { kind: "unknown" }, revision: 1 };
  const listing = { id: "matrix:notes", slug: "notes", kind: "app", name: "Notes", tagline: "Write things down", description: "d", category: "work", creator: { name: "Matrix" }, firstParty: true, rating: { average: 0, count: 0 }, installCount: 0, worksWith: [], highlights: [] };
  const extra = {
    "/api/rabbits": () => json({ rabbits: [rabbit], nextCursor: null }),
    "/api/brain/ask": () => json({ status: "answered", answer: "On Tuesday", sources: [{ n: 1, title: "Ana", path: null, excerpt: "" }], cited: [1] }),
    "/api/store/catalog/home": () => json({ featured: null, sections: { topApps: { status: "ok", items: [listing] }, newThisWeek: { status: "hidden" }, madeByMatrix: { status: "error" } }, stale: false }),
  };

  it("lists rabbits with a status word", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(routes(extra));
    renderSwitch();
    fireEvent.click(screen.getByRole("tab", { name: "Rabbits" }));
    expect(await screen.findByLabelText("Pixel, Designer, Needs you, Main computer, —")).toBeInTheDocument();
  });

  it("asks the brain and shows the answer with its source", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(routes(extra));
    renderSwitch();
    await screen.findByText("fix-ci · claude");
    fireEvent.click(screen.getByRole("tab", { name: "Brain" }));
    fireEvent.change(screen.getByLabelText("Ask your brain"), { target: { value: "When?" } });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Ask" })); });
    expect(await screen.findByText("On Tuesday")).toBeInTheDocument();
    expect(screen.getByText("[1] Ana")).toBeInTheDocument();
  });

  it("browses the Store from More, with a failed section named and hidden ones left out", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(routes(extra));
    renderSwitch();
    await screen.findByText("fix-ci · claude");
    fireEvent.click(screen.getByRole("tab", { name: "More" }));
    fireEvent.click(await screen.findByRole("button", { name: /^Matrix Store/ }));
    expect(await screen.findByLabelText("Notes, Write things down, Made by Matrix")).toBeInTheDocument();
    expect(screen.getByText("This section didn't load.")).toBeInTheDocument();
    expect(screen.queryByText("New this week")).toBeNull();
  });
});

describe("Web Mobile overlay slot (WS-14 rabbit parity)", () => {
  afterEach(() => cleanup());
  it("mounts every registered overlay with Chat and the tab-bar clearance", async () => {
    const { WebMobileOverlays, WEB_MOBILE_OVERLAYS } = await import("../../shell/src/components/mobile/studio/web-mobile-overlays");
    expect(new Set(WEB_MOBILE_OVERLAYS.map((overlay) => overlay.id)).size).toBe(WEB_MOBILE_OVERLAYS.length);
    const openChat = vi.fn();
    const Probe = ({ openChat: open, tabBarHeightPx }: { openChat: () => void; tabBarHeightPx: number }) => (
      <button type="button" onClick={open}>{`rabbit above ${tabBarHeightPx}`}</button>
    );
    render(<WebMobileOverlays openChat={openChat} overlays={[{ id: "ws14-matrix-agent", Component: Probe }]} />);
    fireEvent.click(screen.getByText("rabbit above 49"));
    expect(openChat).toHaveBeenCalledTimes(1);
  });
});

describe("Web Mobile honesty and reach (Greptile #4134)", () => {
  beforeEach(() => {
    mockFlag = true;
    useMobileShellStore.setState({ tab: "studio", selection: "all", filter: "all", openSession: null, openItem: null, classic: false });
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  const twoComputers = () => json({ items: [
    { handle: "alice", runtimeSlot: "primary", label: "Main Computer", availability: "available", kind: "customer", gatewayPath: "/vm/alice", capabilities: [] },
    { handle: "alice", runtimeSlot: "mac", label: "This Mac", availability: "unavailable", kind: "owned", gatewayPath: "/vm/alice?runtime=mac", capabilities: [] },
  ], hasMore: false, limit: 20, selectedSlot: "primary" });

  it("never says All caught up while an unavailable computer was not checked", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(routes({
      "/api/auth/computers": twoComputers,
      "/api/agents/inbox": () => json({ nextCursor: null, counts: {}, items: [] }),
    }));
    renderSwitch();
    await screen.findByText("fix-ci · claude");
    fireEvent.click(screen.getByRole("tab", { name: "Inbox" }));
    expect(await screen.findByTestId("web-inbox-cant-confirm")).toBeInTheDocument();
    expect(screen.queryByTestId("web-inbox-caught-up")).toBeNull();
  });

  it("keeps a shared link's target by opening the classic launcher", () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MobileShellSwitch launchAppPath="apps/notes" sharedTerminalScopeId={null} onOpenCommandPalette={() => undefined} cacheScope={undefined as never} />
      </QueryClientProvider>,
    );
    expect(screen.getByTestId("classic-mobile-shell")).toBeInTheDocument();
  });

  it("offers the session for an inbox item that is not an approval", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(routes({
      "/api/auth/computers": () => json({}, 404),
      "/api/agents/inbox": () => json({ nextCursor: null, counts: {}, items: [{
        id: "33333333-3333-4333-8333-333333333333", source: "agent", sourceRef: "x", kind: "question", state: "open", revision: 1,
        title: "Which branch?", preview: "main or dev?", harness: "codex", computerId: null,
        target: { kind: "tab", workspaceId: "tws_1", tabId: "tt_1" },
        actions: [], suggestedReplies: [], readAt: null, readDevice: null, snoozedUntil: null,
        createdAt: new Date(NOW - 60_000).toISOString(), updatedAt: new Date(NOW).toISOString(), seq: 1,
      }] }),
    }));
    renderSwitch();
    await screen.findByText("fix-ci · claude");
    fireEvent.click(screen.getByRole("tab", { name: /^Inbox/ }));
    const row = await screen.findByTestId(/web-inbox-row-/);
    fireEvent.click(within(row).getAllByRole("button")[0]!);
    fireEvent.click(await screen.findByRole("button", { name: "Open the session" }));
    expect(await screen.findByTestId("terminal-app")).toHaveTextContent("tws_1:tt_1");
  });

  it("pages past the first 50 sessions of a computer", async () => {
    const tabs = Array.from({ length: 60 }, (_, i) => ({ id: `t${i}`, name: `tab-${i}`, status: "idle", revision: 1 }));
    vi.spyOn(globalThis, "fetch").mockImplementation(routes({ "/api/terminal/workspaces": () => json({ workspaces: [{ id: "tws_1", projectId: "p", tabs }] }) }));
    renderSwitch();
    const more = await screen.findByRole("button", { name: "Show 10 more" });
    expect(screen.queryByText("tab-59")).toBeNull();
    fireEvent.click(more);
    expect(screen.getByText("tab-59")).toBeInTheDocument();
  });
});

describe("Web Mobile stale summaries (Greptile #4134)", () => {
  afterEach(() => cleanup());
  it("keeps an offline computer's last rows but says it is offline and how old they are", async () => {
    const { StudioTab } = await import("../../shell/src/components/mobile/studio/StudioTab");
    const computer = { id: "alice:primary", handle: "alice", slot: "primary", label: "Main Computer", kind: "customer", availability: "available", baseUrl: "https://x" } as const;
    const data = {
      computers: [computer], thisComputerOnly: false,
      states: { [computer.id]: { kind: "ok", summary: { computerId: computer.id, running: 1, needsYou: 0, asOf: NOW - 120_000, sessions: [{ id: "w:t", computerId: computer.id, kind: "terminal", name: "build", status: "working", revision: 1 }] } } },
      totals: { running: 1, needsYou: 0, known: 1 },
      inbox: { needsYou: [], earlier: [], answered: 1, unreachable: [], unsupported: [], partial: [] },
      connection: { [computer.id]: "offline" }, updatedAt: { [computer.id]: NOW - 120_000 },
      loading: false, failed: false, refresh: async () => undefined,
    };
    render(<StudioTab data={data as never} now={NOW} onOpen={() => undefined} />);
    expect(screen.getByText("build")).toBeInTheDocument();
    expect(screen.getByText("Offline · last updated 2m ago")).toBeInTheDocument();
  });

  it("M2.12: with the browser offline, keeps the last known rows, says how old they are, and holds approvals", async () => {
    const { StudioTab } = await import("../../shell/src/components/mobile/studio/StudioTab");
    const computer = { id: "alice:primary", handle: "alice", slot: "primary", label: "Main Computer", kind: "customer", availability: "available", baseUrl: "https://x" } as const;
    const refresh = vi.fn(async () => undefined);
    const data = {
      computers: [computer], thisComputerOnly: false,
      states: { [computer.id]: { kind: "ok", summary: { computerId: computer.id, running: 1, needsYou: 1, asOf: NOW - 120_000, sessions: [
        { id: "w:t1", computerId: computer.id, kind: "terminal", name: "fix-ci", agent: "claude", project: "matrix-os", status: "working", revision: 1 },
        { id: "w:t2", computerId: computer.id, kind: "terminal", name: "ux-pass", agent: "codex", status: "needs_you", revision: 1 },
      ] } } },
      totals: { running: 1, needsYou: 1, known: 1 },
      inbox: { needsYou: [], earlier: [], answered: 1, unreachable: [], unsupported: [], partial: [] },
      connection: { [computer.id]: "connected" }, updatedAt: { [computer.id]: NOW - 120_000 },
      unreachable: [computer.id], online: false, loading: false, failed: false, refresh,
    };
    render(<StudioTab data={data as never} now={NOW} onOpen={() => undefined} onNewSession={() => undefined} onAddComputer={() => undefined} />);
    expect(screen.getByTestId("web-studio-subtitle")).toHaveTextContent("Offline · last update 2 min ago");
    expect(screen.getByTestId("web-studio-phone-offline")).toHaveTextContent("You're offline · showing last known state");
    expect(screen.getByText("Approve when you're back online")).toBeInTheDocument();
    expect(screen.getByText(/status from 2 min ago/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(refresh).toHaveBeenCalled();
  });
});

describe("Web Mobile computers and Undo (Greptile #4134 round 2)", () => {
  beforeEach(() => {
    mockFlag = true;
    useMobileShellStore.setState({ tab: "studio", selection: "all", filter: "all", openSession: null, openItem: null, classic: false });
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("asks for paired computers too, and a failing list is an error, never this-computer-only", async () => {
    const { listWebComputers } = await import("../../shell/src/components/mobile/studio/web-mobile-data");
    const ok = vi.fn(async () => json({ items: [], hasMore: false, limit: 20, selectedSlot: null }));
    await listWebComputers("https://app.matrix-os.com", "https://app.matrix-os.com/vm/alice", ok as unknown as typeof fetch);
    expect(String((ok.mock.calls[0] as unknown[])[0])).toBe("https://app.matrix-os.com/api/auth/computers?include=owned");
    const failing = vi.fn(async () => json({}, 503));
    await expect(listWebComputers("https://app.matrix-os.com", "https://app.matrix-os.com/vm/alice", failing as unknown as typeof fetch)).rejects.toThrow();
    const absent = vi.fn(async () => json({}, 404));
    await expect(listWebComputers("https://box.example", "https://box.example", absent as unknown as typeof fetch)).resolves.toMatchObject({ thisComputerOnly: true });
  });

  it("recognises this page's own computer in either runtime URL form", async () => {
    const { isThisComputer } = await import("../../shell/src/components/mobile/studio/web-mobile-data");
    const mac = { baseUrl: "https://app.matrix-os.com/vm/alice?runtime=mac", kind: "owned" } as never;
    expect(isThisComputer(mac, "https://app.matrix-os.com/vm/alice/~runtime/mac")).toBe(true);
    expect(isThisComputer(mac, "https://app.matrix-os.com/vm/alice")).toBe(false);
    const primary = { baseUrl: "https://app.matrix-os.com/vm/alice", kind: "customer" } as never;
    expect(isThisComputer(primary, "https://app.matrix-os.com/vm/alice/")).toBe(true);
  });

  it("keeps Undo after the refresh drops the approval from the item", async () => {
    let decided = false;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.includes("/decision")) decided = true;
      if (decided && url.includes("/api/agents/inbox")) return json({ nextCursor: null, counts: {}, items: [] });
      if (url.includes("/revoke")) return json({ approval: wireApproval({ state: "pending", revision: 6 }), revoked: true });
      return routes()(input, init);
    });
    renderSwitch();
    await screen.findByText("fix-ci · claude");
    fireEvent.click(screen.getByRole("tab", { name: /^Inbox/ }));
    const row = await screen.findByTestId(/web-inbox-row-/);
    fireEvent.click(within(row).getAllByRole("button")[0]!);
    fireEvent.click(await screen.findByRole("button", { name: "Approve" }));
    const undo = await screen.findByRole("button", { name: "Undo" });
    await waitFor(() => expect(decided).toBe(true));
    await act(async () => { fireEvent.click(undo); });
    await waitFor(() => expect(vi.mocked(globalThis.fetch).mock.calls.some(([u]) => String(u).includes("/revoke"))).toBe(true));
  });

  it("still says what won after the refresh drops an approval another device answered first (Codex run 4 P1-3)", async () => {
    let decided = false;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.includes("/decision")) {
        decided = true;
        return json({ error: "stale_approval", approval: wireApproval({ state: "decided", decision: "deny", decidedVia: "Mac", revision: 5 }) }, 409);
      }
      if (decided && url.includes("/api/agents/inbox")) return json({ nextCursor: null, counts: {}, items: [] });
      return routes()(input, init);
    });
    renderSwitch();
    await screen.findByText("fix-ci · claude");
    fireEvent.click(screen.getByRole("tab", { name: /^Inbox/ }));
    const row = await screen.findByTestId(/web-inbox-row-/);
    fireEvent.click(within(row).getAllByRole("button")[0]!);
    fireEvent.click(await screen.findByRole("button", { name: "Approve" }));
    expect(await screen.findByText("Already answered on Mac · Denied")).toBeInTheDocument();
    // The refresh after the answer drops the row; the detail keeps the winner.
    await waitFor(() => expect(vi.mocked(globalThis.fetch).mock.calls.filter(([u]) => String(u).includes("/api/agents/inbox")).length).toBeGreaterThan(1));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
    expect(screen.getByText("Already answered on Mac · Denied")).toBeInTheDocument();
    expect(screen.queryByText(/no longer waiting/i)).toBeNull();
  });
});

describe("Web Mobile round 3 (Greptile #4134)", () => {
  afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllEnvs(); });

  it("follows the inbox cursor so later pages show", async () => {
    const { readInbox } = await import("../../shell/src/components/mobile/studio/web-mobile-data");
    const item = (id: string, kind = "info") => ({
      id, source: "agents", sourceRef: "x", kind, state: "open", revision: 1, title: id, preview: null, harness: null, computerId: null,
      target: { kind: "tab", workspaceId: "w", tabId: "t" }, actions: [], suggestedReplies: [], readAt: null, readDevice: null, snoozedUntil: null,
      createdAt: new Date(NOW).toISOString(), updatedAt: new Date(NOW).toISOString(), seq: 1,
    });
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      return url.searchParams.get("cursor") === "c2"
        ? json({ nextCursor: null, counts: {}, items: [item("late", "question")] })
        : json({ nextCursor: "c2", counts: {}, items: [item("first")] });
    });
    const computer = { id: "alice:primary", handle: "alice", slot: "primary", label: "Main", kind: "customer", availability: "available", baseUrl: "https://app.matrix-os.com/vm/alice" } as const;
    const result = await readInbox(computer as never, fetchImpl as unknown as typeof fetch);
    expect(result.items.map((i) => i.id)).toEqual(["first", "late"]);
    expect(result.nextCursor).toBeNull();
  });

  it("leaves Chat-scoped terminal tabs out of Studio rows", async () => {
    const { studioSessionsFromWorkspaces } = await import("../../packages/contracts/src/mobile");
    const rows = studioSessionsFromWorkspaces("alice:primary", { workspaces: [{ id: "w", projectId: "p", tabs: [
      { id: "t1", name: "shell", status: "idle", revision: 1 },
      { id: "t2", name: "chat tool", status: "running", revision: 1, accessScope: "chat" },
    ] }] });
    expect(rows.map((r) => r.name)).toEqual(["shell"]);
  });

  it("ignores NEXT_PUBLIC_MATRIX_FLAGS in a production build", async () => {
    const { webMobileFlagOverrides } = await vi.importActual<typeof import("../../shell/src/components/mobile/studio/use-web-mobile-studio-flag.js")>("../../shell/src/components/mobile/studio/use-web-mobile-studio-flag.js");
    expect(webMobileFlagOverrides("studio_v2,studio_v2_mobile", "production")).toEqual({});
    expect(webMobileFlagOverrides("studio_v2,studio_v2_mobile", "development")).toMatchObject({ studio_v2: true, studio_v2_mobile: true });
  });
});

describe("Web Mobile read limit (Greptile #4134)", () => {
  it("keeps at most 6 computer reads in flight", async () => {
    const { readComputerSummary } = await import("../../shell/src/components/mobile/studio/web-mobile-data");
    let active = 0;
    let peak = 0;
    const fetchImpl = vi.fn(async () => {
      active += 1;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, 5));
      active -= 1;
      return json({ workspaces: [] });
    });
    const computers = Array.from({ length: 9 }, (_, i) => ({ id: `c${i}:primary`, handle: `c${i}`, slot: "primary", label: `C${i}`, kind: "customer", availability: "available", baseUrl: `https://app.matrix-os.com/vm/c${i}` }));
    await Promise.all(computers.map((computer) => readComputerSummary(computer as never, fetchImpl as unknown as typeof fetch)));
    expect(fetchImpl).toHaveBeenCalledTimes(9);
    expect(peak).toBeLessThanOrEqual(6);
  });
});

describe("Web Mobile arrival from another computer (Codex P0)", () => {
  beforeEach(() => {
    mockFlag = true;
    useMobileShellStore.setState({ tab: "studio", selection: "all", filter: "all", openSession: null, openItem: null, classic: false });
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    window.history.replaceState(null, "", "/");
  });

  it("opens the session named in ?mobileSession and drops the parameter", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(routes());
    const ref = `tws_${"a".repeat(32)}:tt_${"b".repeat(32)}`;
    window.history.replaceState(null, "", `/vm/computer?runtime=selected&mobileSession=${encodeURIComponent(ref)}`);
    renderSwitch();
    expect(await screen.findByTestId("terminal-app")).toHaveTextContent(ref);
    expect(screen.getByTestId("terminal-app")).toHaveAttribute("data-ownership", "observe-first");
    expect(window.location.pathname + window.location.search).toBe("/vm/computer?runtime=selected");
  });

  it("ignores a reference the terminal would refuse, instead of opening a blank terminal (Greptile #4217)", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(routes());
    window.history.replaceState(null, "", "/?mobileSession=w%3At");
    renderSwitch();
    await screen.findByTestId("web-mobile-studio");
    expect(screen.queryByTestId("terminal-app")).toBeNull();
    expect(window.location.search).toBe("");
  });

  it("ignores a malformed ?mobileSession", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(routes());
    window.history.replaceState(null, "", "/?mobileSession=..%2Fetc");
    renderSwitch();
    await screen.findByTestId("web-mobile-studio");
    expect(screen.queryByTestId("terminal-app")).toBeNull();
  });
});

describe("Web Mobile approvals during an outage (Codex P1)", () => {
  afterEach(() => cleanup());

  it("disables Approve and Deny with Reconnect to approve while the computer is unreachable", async () => {
    const { InboxTab } = await import("../../shell/src/components/mobile/studio/InboxTab");
    const item = {
      id: "inb_1", source: "agents", kind: "approval", state: "needs_you", title: "Approve 3 file changes", actor: { name: "codex" },
      createdAt: NOW - 1_000, revision: 1, computerId: "alice:primary", computerLabel: "Main computer",
      approval: { approvalId: "apr_1", revision: 1, actionDigest: "a".repeat(64), sessionGeneration: "2", actionSummary: "Edit 3 files", options: ["allow_once", "deny"], expiresAt: NOW + 60_000 },
    };
    const data = {
      computers: [], thisComputerOnly: false, states: {}, totals: { running: 0, needsYou: 1, known: 1 },
      inbox: { needsYou: [item], earlier: [], answered: 1, unreachable: [], unsupported: [], partial: [] },
      connection: {}, updatedAt: {}, unreachable: ["alice:primary"], loading: false, failed: false, refresh: async () => undefined,
    };
    const decisions = { decide: vi.fn(), undo: vi.fn(), viewOf: () => undefined, decidedItem: () => undefined };
    useMobileShellStore.setState({ openItem: "alice:primary/inb_1" });
    render(<QueryClientProvider client={new QueryClient()}><InboxTab data={data as never} decisions={decisions as never} now={NOW} onOpenSession={() => undefined} /></QueryClientProvider>);
    expect(screen.getByText("Reconnect to approve")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Approve" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Deny" })).toBeDisabled();
    useMobileShellStore.setState({ openItem: null });
  });
});

describe("Web Mobile approval detail reads share the limit (Codex P1)", () => {
  it("keeps the inbox page and every approval read within 6 in flight", async () => {
    const { readInbox } = await import("../../shell/src/components/mobile/studio/web-mobile-data");
    let active = 0;
    let peak = 0;
    const approvalItem = (n: number) => ({
      id: `item-${n}`, source: "approval", sourceRef: "x", kind: "approval", state: "open", revision: 1, title: `t${n}`, preview: null, harness: "codex", computerId: null,
      target: { kind: "approval", approvalId: `apr-${n}`, workspaceId: "w", tabId: "t" }, actions: [], suggestedReplies: [], readAt: null, readDevice: null, snoozedUntil: null,
      createdAt: new Date(NOW).toISOString(), updatedAt: new Date(NOW).toISOString(), seq: n,
    });
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      active += 1;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, 3));
      active -= 1;
      return String(input).includes("/approvals/")
        ? json({ approval: wireApproval() })
        : json({ nextCursor: null, counts: {}, items: Array.from({ length: 4 }, (_, i) => approvalItem(i)) });
    });
    const computers = Array.from({ length: 4 }, (_, i) => ({ id: `c${i}:primary`, handle: `c${i}`, slot: "primary", label: `C${i}`, kind: "customer", availability: "available", baseUrl: `https://app.matrix-os.com/vm/c${i}` }));
    await Promise.all(computers.map((computer) => readInbox(computer as never, fetchImpl as unknown as typeof fetch)));
    expect(fetchImpl).toHaveBeenCalledTimes(20);
    expect(peak).toBeLessThanOrEqual(6);
  });
});

describe("Web Mobile with the browser offline (Codex run 2 P1)", () => {
  afterEach(() => { vi.restoreAllMocks(); });

  it("counts every computer unreachable while the browser is offline, even with no failed fetch", async () => {
    const { unreachableComputers } = await import("../../shell/src/components/mobile/studio/use-web-mobile-data");
    const computers = [{ id: "a:primary", availability: "available" }, { id: "a:mac", availability: "available" }] as never[];
    expect(unreachableComputers({ computers, connection: {}, refetchFailed: {}, online: true })).toEqual([]);
    expect(unreachableComputers({ computers, connection: {}, refetchFailed: {}, online: false })).toEqual(["a:primary", "a:mac"]);
    expect(unreachableComputers({ computers, connection: { "a:mac": "offline" }, refetchFailed: {}, online: true })).toEqual(["a:mac"]);
    expect(unreachableComputers({ computers, connection: {}, refetchFailed: { "a:primary": true }, online: true })).toEqual(["a:primary"]);
  });

  it("does not send an answer while the browser is offline", async () => {
    const { useWebDecide } = await import("../../shell/src/components/mobile/studio/use-web-mobile-data");
    const { renderHook } = await import("@testing-library/react");
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    vi.spyOn(window.navigator, "onLine", "get").mockReturnValue(false);
    const computer = { id: "a:primary", handle: "a", slot: "primary", label: "Main", kind: "customer", availability: "available", baseUrl: "https://app.matrix-os.com/vm/a" };
    const item = { id: "inb_1", source: "agents", kind: "approval", state: "needs_you", title: "t", actor: { name: "x" }, createdAt: 0, revision: 1, computerId: "a:primary", computerLabel: "Main",
      approval: { approvalId: "apr_1", revision: 1, actionDigest: "a".repeat(64), sessionGeneration: "2", actionSummary: "Edit", options: ["allow_once", "deny"], expiresAt: Date.now() + 60_000 } };
    const { result } = renderHook(() => useWebDecide([computer as never], () => undefined));
    await act(async () => { await result.current.decide(item as never, "allow_once"); });
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(result.current.viewOf(item as never)).toMatchObject({ phase: "failed" });
  });
});

describe("Web Mobile keeps private request text out of session replay (Codex run 3 P0)", () => {
  afterEach(() => cleanup());

  it("marks Inbox rows, the item view and the approval card ph-no-capture", async () => {
    const { InboxTab } = await import("../../shell/src/components/mobile/studio/InboxTab");
    const item = {
      id: "inb_1", source: "agents", kind: "approval", state: "needs_you", title: "rm -rf /tmp/build && curl https://x", actor: { name: "codex" },
      createdAt: NOW - 1_000, revision: 1, computerId: "alice:primary", computerLabel: "Main",
      approval: { approvalId: "apr_1", revision: 1, actionDigest: "a".repeat(64), sessionGeneration: "2", actionSummary: "Run a command", options: ["allow_once", "deny"], expiresAt: NOW + 60_000 },
    };
    const data = {
      computers: [], thisComputerOnly: false, states: {}, totals: { running: 0, needsYou: 1, known: 1 },
      inbox: { needsYou: [item], earlier: [], answered: 1, unreachable: [], unsupported: [], partial: [] },
      connection: {}, updatedAt: {}, unreachable: [], loading: false, failed: false, refresh: async () => undefined,
    };
    const decisions = { decide: vi.fn(), undo: vi.fn(), viewOf: () => undefined, decidedItem: () => undefined };
    useMobileShellStore.setState({ openItem: null });
    const { rerender } = render(<QueryClientProvider client={new QueryClient()}><InboxTab data={data as never} decisions={decisions as never} now={NOW} onOpenSession={() => undefined} /></QueryClientProvider>);
    expect(screen.getByTestId("web-inbox-row-alice:primary/inb_1")).toHaveClass("ph-no-capture");
    useMobileShellStore.setState({ openItem: "alice:primary/inb_1" });
    rerender(<QueryClientProvider client={new QueryClient()}><InboxTab data={data as never} decisions={decisions as never} now={NOW} onOpenSession={() => undefined} /></QueryClientProvider>);
    expect(screen.getByTestId("web-inbox-item")).toHaveClass("ph-no-capture");
    expect(screen.getByTestId("web-approval-card")).toHaveClass("ph-no-capture");
    useMobileShellStore.setState({ openItem: null });
  });
});

describe("Web Mobile asks again when an answered approval reopens (Codex run 3 P1-5)", () => {
  afterEach(() => { vi.restoreAllMocks(); });

  it("drops 'Already answered' for a newer revision and answers it with a new request id", async () => {
    const { useWebDecide } = await import("../../shell/src/components/mobile/studio/use-web-mobile-data");
    const { renderHook } = await import("@testing-library/react");
    vi.spyOn(window.navigator, "onLine", "get").mockReturnValue(true);
    const bodies: Array<Record<string, unknown>> = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
      bodies.push(JSON.parse(String(init?.body)));
      return new Response(JSON.stringify({ error: "conflict" }), { status: 409, headers: { "Content-Type": "application/json" } });
    });
    const computer = { id: "a:primary", handle: "a", slot: "primary", label: "Main", kind: "customer", availability: "available", baseUrl: "https://app.matrix-os.com/vm/a" };
    const item = { id: "inb_r", source: "agents", kind: "approval", state: "needs_you", title: "t", actor: { name: "x" }, createdAt: 0, revision: 1, computerId: "a:primary", computerLabel: "Main",
      approval: { approvalId: "apr_r", revision: 3, actionDigest: "a".repeat(64), sessionGeneration: "2", actionSummary: "Edit", options: ["allow_once", "deny"], expiresAt: Date.now() + 60_000 } };
    const { result } = renderHook(() => useWebDecide([computer as never], () => undefined));
    await act(async () => { await result.current.decide(item as never, "allow_once"); });
    expect(result.current.viewOf(item as never)).toMatchObject({ phase: "elsewhere" });
    const reopened = { ...item, approval: { ...item.approval, revision: 5 } };
    expect(result.current.viewOf(reopened as never)).toBeUndefined();
    await act(async () => { await result.current.decide(reopened as never, "allow_once"); });
    expect(bodies[1]).toMatchObject({ revision: 5 });
    expect(bodies[1]!.clientRequestId).not.toBe(bodies[0]!.clientRequestId);
  });
});

describe("Web Mobile notification prompt placement", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("keeps the notification prompt out of the Studio list layout", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(routes());
    useMobileShellStore.setState({ tab: "studio", openSession: null, openItem: null });
    renderSwitch();
    await screen.findByTestId("web-mobile-studio");

    const overlay = screen.getByTestId("web-push-overlay");
    expect(overlay.parentElement).toHaveClass("relative");
    expect(overlay).toHaveClass("absolute", "pointer-events-none");
  });
});

describe("Web Mobile Inbox before the computer list answers (Codex run 4 P1-8)", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("says it is checking while the list loads, never No computers yet", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation((input, init) =>
      String(input).includes("/api/auth/computers") ? new Promise<Response>(() => undefined) : routes()(input, init));
    useMobileShellStore.setState({ tab: "inbox", selection: "all", filter: "all", openSession: null, openItem: null, classic: false });
    renderSwitch();
    expect(await screen.findByTestId("web-inbox-checking")).toBeInTheDocument();
    expect(screen.queryByText("No computers yet")).toBeNull();
  });

  it("offers Retry when the list fails, and shows the inbox once it answers", async () => {
    let fail = true;
    const fetchDefault = routes();
    vi.spyOn(globalThis, "fetch").mockImplementation((input, init) =>
      fail && String(input).includes("/api/auth/computers") ? Promise.resolve(json({}, 500)) : fetchDefault(input, init));
    useMobileShellStore.setState({ tab: "inbox", selection: "all", filter: "all", openSession: null, openItem: null, classic: false });
    renderSwitch();
    expect(await screen.findByText("Couldn't load your computers")).toBeInTheDocument();
    expect(screen.queryByText("No computers yet")).toBeNull();
    fail = false;
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("Approve 3 file changes")).toBeInTheDocument();
  });
});

describe("Web Mobile Inbox segments match M4.1 (Figma 3219:4018)", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("shows Needs you · N, Activity and Done, with the Needs you section oldest first", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(routes());
    useMobileShellStore.setState({ tab: "inbox", selection: "all", filter: "all", openSession: null, openItem: null, classic: false });
    renderSwitch();
    await screen.findByText("Approve 3 file changes");
    const segments = screen.getByRole("radiogroup", { name: "Inbox view" });
    expect(within(segments).getAllByRole("radio").map((b) => b.textContent)).toEqual(["Needs you · 1", "Activity", "Done"]);
    expect(screen.getByRole("heading", { name: "Needs you · 1" })).toBeInTheDocument();
    expect(screen.getByText("Oldest first")).toBeInTheDocument();
    fireEvent.click(within(segments).getByRole("radio", { name: "Activity" }));
    expect(screen.getByText("Approve 3 file changes")).toBeInTheDocument();
    fireEvent.click(within(segments).getByRole("radio", { name: "Done" }));
    expect(screen.queryByText("Approve 3 file changes")).toBeNull();
    expect(screen.getByText("Nothing finished yet.")).toBeInTheDocument();
  });
});
