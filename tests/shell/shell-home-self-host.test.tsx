// @vitest-environment jsdom

import React from "react";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getRunningUserMachineByHandle, insertUserMachine } from "../../packages/platform/src/db.js";
import { readExplicitVmWebSocketRoute } from "../../packages/platform/src/session-routing-identity.js";
import { createTestPlatformDb, destroyTestPlatformDb } from "../platform/platform-db-test-helper.js";

const clerk = vi.hoisted(() => ({
  useAuth: vi.fn(() => {
    throw new Error("Clerk useAuth should not run in self-host mode");
  }),
  useClerk: vi.fn().mockReturnValue({ user: null, session: null }),
  useUser: vi.fn(() => ({ user: null })),
}));

const canonical = vi.hoisted(() => ({ useCanonicalChatState: vi.fn((_options?: { navigationScope?: string }) => ({ newChat: vi.fn() })) }));

const commands = vi.hoisted(() => ({
  register: vi.fn(),
  unregister: vi.fn(),
}));

vi.mock("@clerk/nextjs", () => clerk);
vi.mock("@/hooks/useMobileViewport", () => ({ useMobileViewport: () => false }));
vi.mock("@/hooks/useTheme", () => ({ useTheme: vi.fn() }));
vi.mock("@/hooks/useDesktopConfig", () => ({ useDesktopConfig: vi.fn() }));
vi.mock("@/hooks/useCanonicalChatState", () => ({
  useCanonicalChatState: canonical.useCanonicalChatState,
}));
vi.mock("@/hooks/useGlobalShortcuts", () => ({ useGlobalShortcuts: vi.fn() }));
vi.mock("@/stores/commands", () => ({
  useCommandStore: (selector: (state: typeof commands) => unknown) => selector(commands),
}));
vi.mock("@/lib/posthog-client", () => ({ capturePostHogEvent: vi.fn(), getShellFeatureFlagSource: () => undefined }));
vi.mock("@matrix-os/observability/events", () => ({
  MATRIX_TELEMETRY_EVENTS: { SHELL_LOADED: "shell_loaded" },
}));
vi.mock("@/components/Desktop", () => ({
  Desktop: ({ launchAppPath }: { launchAppPath: string | null }) => (
    <div data-testid="desktop" data-launch={launchAppPath ?? ""}>desktop</div>
  ),
}));
vi.mock("@/components/mobile/MobileShell", () => ({ MobileShell: () => null }));
vi.mock("@/components/CommandPalette", () => ({ CommandPalette: () => null }));
vi.mock("@/components/voice/ShellTalkHost", () => ({ ShellTalkHost: () => null }));
vi.mock("@/components/ApprovalDialog", () => ({ ApprovalDialog: () => null }));

import * as NotificationContracts from "../../packages/contracts/src/notifications.js";
import { ShellHome } from "@/components/ShellHome";
import { startWebNotificationClient } from "@/lib/web-notification-client";

describe("ShellHome self-host mode", () => {
  beforeEach(() => {
    process.env.MATRIX_SELF_HOSTED = "1";
    clerk.useAuth.mockClear();
    clerk.useClerk.mockClear();
    clerk.useUser.mockClear();
    canonical.useCanonicalChatState.mockClear();
    commands.register.mockClear();
    commands.unregister.mockClear();
  });

  afterEach(() => {
    delete process.env.MATRIX_SELF_HOSTED;
    window.history.replaceState({}, "", "/");
    cleanup();
  });

  it("renders the standalone shell without invoking Clerk", () => {
    expect(() => render(<ShellHome />)).not.toThrow();
    expect(screen.getByTestId("desktop")).toBeTruthy();
    expect(clerk.useAuth).not.toHaveBeenCalled();
    expect(clerk.useClerk).not.toHaveBeenCalled();
  });

  it("keeps collaboration routing in the standalone shell", () => {
    render(<ShellHome initialCollaborationView={{ kind: "terminal", scopeId: "scope_1" }} />);
    expect(screen.getByTestId("desktop").getAttribute("data-launch")).toBe("__terminal__");
    expect(clerk.useAuth).not.toHaveBeenCalled();
  });

  it("still reads the Clerk session in managed mode", () => {
    delete process.env.MATRIX_SELF_HOSTED;
    clerk.useAuth.mockImplementation(() => ({ userId: "user_1", sessionId: "sess_1" }));
    render(<ShellHome />);
    expect(screen.getByTestId("desktop")).toBeTruthy();
    expect(clerk.useAuth).toHaveBeenCalled();
    expect(clerk.useClerk).toHaveBeenCalled();
  });
  it("isolates Chat navigation by the gateway's effective runtime route", () => {
    delete process.env.MATRIX_SELF_HOSTED;
    clerk.useAuth.mockImplementation(() => ({ userId: "user_1", sessionId: "sess_1" }));
    const scopeAt = (url: string) => {
      window.history.replaceState({}, "", url);
      const view = render(<ShellHome />);
      const scope = (canonical.useCanonicalChatState.mock.lastCall?.[0] as { navigationScope?: string }).navigationScope;
      view.unmount();
      return scope;
    };
    const primary = scopeAt("/vm/alice");
    const review = scopeAt("/vm/alice?runtime=review");
    expect(primary).not.toBe(review);
    expect(scopeAt("/vm/alice?runtime=main")).not.toBe(review);
    expect(scopeAt("/vm/alice?runtime=../review")).toBe(primary);
    expect(scopeAt("/vm/alice?runtime=")).toBe(primary);
    expect(scopeAt("/vm/alice?runtime=review%2Fother")).toBe(primary);
    expect(scopeAt("/vm/alice?runtime=review&launch=__chat__")).toBe(review);
    expect(scopeAt("/vm/alice/canvas?runtime=review")).toBe(review);
    expect(scopeAt("/vm/alice-review")).not.toBe(review);
    expect(scopeAt("/?runtime=review")).toBe(scopeAt("/"));
  });

  it.each(["/shared/chat/scope_1", "/shared/project/scope_1"])("keeps mounted Chat transport scope when navigating to %s", pathname => {
    delete process.env.MATRIX_SELF_HOSTED;
    clerk.useAuth.mockImplementation(() => ({ userId: "user_1", sessionId: "sess_1" }));
    window.history.replaceState({}, "", "/vm/alice?runtime=review");
    const view = render(<ShellHome />);
    const before = canonical.useCanonicalChatState.mock.lastCall?.[0]?.navigationScope;
    expect(before).toContain(encodeURIComponent("/vm/alice/~runtime/review"));
    // Shared navigation changes only history; the canonical client remains mounted.
    window.history.pushState({}, "", pathname);
    view.rerender(<ShellHome />);
    expect(canonical.useCanonicalChatState.mock.lastCall?.[0]?.navigationScope).toBe(before);
    clerk.useAuth.mockImplementation(() => ({ userId: "user_2", sessionId: "sess_2" }));
    view.rerender(<ShellHome />);
    const nextViewer = canonical.useCanonicalChatState.mock.lastCall?.[0]?.navigationScope;
    expect(nextViewer).not.toBe(before);
    expect(nextViewer).toContain(encodeURIComponent("/vm/alice/~runtime/review"));
  });

});

describe("notification client at the authenticated shell root", () => {
  class BrowserSocket extends EventTarget {
    static instances: BrowserSocket[] = [];
    static OPEN = 1;
    readyState = BrowserSocket.OPEN;
    send = vi.fn();
    close = vi.fn();

    constructor(readonly url: string) {
      super();
      BrowserSocket.instances.push(this);
    }

    receive(frame: unknown) {
      this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(frame) }));
    }
  }

  beforeEach(() => {
    BrowserSocket.instances = [];
    sessionStorage.removeItem("matrix:notifications-os-scope");
    clerk.useAuth.mockImplementation(() => ({ userId: "user_1", sessionId: "sess_1" }));
    window.history.replaceState({}, "", "/vm/alice?runtime=review");
    vi.stubGlobal("WebSocket", BrowserSocket);
    vi.stubGlobal("Notification", { permission: "denied", requestPermission: vi.fn() });
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      if (url.endsWith("/api/auth/ws-token")) {
        return Response.json({ token: "scoped-token", expiresAt: Date.now() + 60_000 });
      }
      if (url.endsWith("/api/system/info")) {
        return Response.json({ runtime: { handle: "alice", runtimeSlot: "review" }, version: "1.0.0" });
      }
      if (url.endsWith("/api/notifications/preferences")) return new Response(null, { status: 404 });
      throw new Error("Unexpected request");
    }));
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    window.history.replaceState({}, "", "/");
  });

  it("keeps a primary notification socket pinned when an unqualified upgrade would reach a running sibling", async () => {
    window.history.replaceState({}, "", "/vm/alice");
    const { db } = await createTestPlatformDb({ freshSchema: true });
    try {
      const primaryId = "00000000-0000-4000-8000-000000002021";
      const siblingId = "00000000-0000-4000-8000-000000002022";
      await insertUserMachine(db, {
        machineId: primaryId, clerkUserId: "user_1", handle: "alice", runtimeSlot: "primary",
        provisioningClass: "customer", status: "running", hetznerServerId: 21, publicIPv4: "192.0.2.21",
        imageVersion: "dev", serverType: "cpx22", provisionedAt: "2026-12-01T00:00:00.000Z",
      });
      await insertUserMachine(db, {
        machineId: siblingId, clerkUserId: "user_1", handle: "alice", runtimeSlot: "review",
        provisioningClass: "preview", status: "running", hetznerServerId: 22, publicIPv4: "192.0.2.22",
        imageVersion: "dev", serverType: "cpx22", provisionedAt: "2026-12-01T00:00:00.000Z",
      });
      const resolveRunning = (path: string) => {
        const route = readExplicitVmWebSocketRoute(path);
        if (!route) throw new Error("Missing explicit VM route");
        return getRunningUserMachineByHandle(db, route.handle, route.runtimeSlot);
      };
      const tokenRequests: string[] = [];
      const gateway = vi.mocked(fetch).getMockImplementation()!;
      vi.mocked(fetch).mockImplementation((input, init) => {
        const path = new URL(String(input)).pathname;
        if (path.endsWith("/api/system/info")) {
          return Promise.resolve(Response.json({ runtime: { handle: "alice", runtimeSlot: "primary" }, version: "1.0.0" }));
        }
        if (path.endsWith("/api/auth/ws-token")) tokenRequests.push(path);
        return gateway(input, init);
      });
      render(<ShellHome />);
      await waitFor(() => expect(BrowserSocket.instances).toHaveLength(1));
      const first = BrowserSocket.instances[0]!;
      expect((await resolveRunning(first.url))?.machineId).toBe(primaryId);
      await db.executor.updateTable("user_machines").set({ status: "stopped" }).where("machine_id", "=", primaryId).execute();
      expect((await resolveRunning("/vm/alice/ws/notifications"))?.machineId).toBe(siblingId);

      act(() => first.dispatchEvent(new CloseEvent("close", { code: 1006 })));
      await waitFor(() => expect(BrowserSocket.instances).toHaveLength(2), { timeout: 2_500 });
      const replacement = BrowserSocket.instances[1]!;
      expect(await resolveRunning(replacement.url)).toBeUndefined();
      expect([first, replacement].map(connection => new URL(connection.url).pathname)).toEqual([
        "/vm/alice/~runtime/primary/ws/notifications", "/vm/alice/~runtime/primary/ws/notifications",
      ]);
      expect(tokenRequests).toEqual([
        "/vm/alice/~runtime/primary/api/auth/ws-token", "/vm/alice/~runtime/primary/api/auth/ws-token",
      ]);
    } finally {
      await destroyTestPlatformDb(db);
    }
  }, 20_000);

  it.each([
    ["http://127.0.0.1:4000", "/ws/notifications", null],
    ["https://computer.example.test/workspace", "/workspace/ws/notifications", null],
    ["https://app.matrix-os.com", "/vm/alice/~runtime/review/ws/notifications", "alice"],
  ] as const)("preserves the appropriate notification scope and path for %s", async (gatewayUrl, socketPath, handle) => {
    const client = startWebNotificationClient({
      gatewayUrl, authority: "user_1", showCard: vi.fn(), removeCard: vi.fn(), updateBadge: vi.fn(),
      canOpen: vi.fn().mockResolvedValue(true),
    });
    try {
      await waitFor(() => expect(BrowserSocket.instances).toHaveLength(1));
      const connected = new URL(BrowserSocket.instances[0]!.url);
      expect(connected.pathname).toBe(socketPath);
      expect(connected.host).toBe(new URL(gatewayUrl).host);
      expect(client.scope()).toEqual({ handle, runtimeSlot: handle ? "review" : null });
      expect(fetch).toHaveBeenCalledWith(
        new URL(gatewayUrl).origin + socketPath.replace("/ws/notifications", "/api/auth/ws-token"),
        expect.objectContaining({ credentials: "same-origin" }),
      );
    } finally {
      client.stop();
    }
  });

  it("recovers alert delivery after runtime verification returns a temporary error or invalid identity", async () => {
    vi.useFakeTimers();
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    const runtimeInfo = vi.fn()
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(Response.json({ runtime: { handle: null, runtimeSlot: "review" }, version: "1.0.0" }))
      .mockResolvedValueOnce(Response.json({ runtime: { handle: "alice", runtimeSlot: "review" }, version: "1.0.0" }));
    const fetchGateway = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation((input, init) => typeof input === "string" && input.endsWith("/api/system/info")
      ? runtimeInfo()
      : fetchGateway(input, init));

    render(<ShellHome />);
    const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
    await advance(999);
    expect(runtimeInfo).toHaveBeenCalledOnce();
    expect(BrowserSocket.instances).toHaveLength(0);
    expect(vi.mocked(fetch).mock.calls.some(([input]) => String(input).endsWith("/api/auth/ws-token"))).toBe(false);
    await advance(1_000);
    expect(runtimeInfo).toHaveBeenCalledTimes(2);
    expect(BrowserSocket.instances).toHaveLength(0);
    await advance(1_001);
    expect(runtimeInfo).toHaveBeenCalledTimes(3);
    expect(BrowserSocket.instances).toHaveLength(1);
    const socket = BrowserSocket.instances[0]!;
    expect(socket.url).toContain("/vm/alice/~runtime/review/ws/notifications?token=scoped-token");
    const notification = {
      id: "cf4f2e93-af30-4c08-9b1d-3e58dc5a413f", kind: "approval", title: "Approval after recovery",
      target: { type: "chat", chatId: "chat_example" }, urgency: "high",
    };
    act(() => {
      socket.dispatchEvent(new Event("open"));
      socket.receive({ type: "ready" });
      socket.receive({ type: "show", notification });
    });
    expect(screen.getByText(notification.title)).toBeTruthy();
    expect(socket.send).toHaveBeenCalledWith(JSON.stringify({ type: "ack", id: notification.id, outcome: "displayed" }));
  });

  it("cancels runtime discovery retries when the owner signs out", async () => {
    vi.useFakeTimers();
    const runtimeInfo = vi.fn(async () => new Response(null, { status: 503 }));
    const fetchGateway = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation((input, init) => typeof input === "string" && input.endsWith("/api/system/info")
      ? runtimeInfo()
      : fetchGateway(input, init));

    const shell = render(<ShellHome />);
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(runtimeInfo).toHaveBeenCalledOnce();
    clerk.useAuth.mockImplementation(() => ({ userId: null, sessionId: null }));
    shell.rerender(<ShellHome />);
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(runtimeInfo).toHaveBeenCalledOnce();
    expect(BrowserSocket.instances).toHaveLength(0);
  });

  it("uses the current computer's socket and answers only when a denied browser can display the card", async () => {
    document.title = "Matrix OS";
    const focus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const shell = render(<ShellHome />);
    await waitFor(() => expect(BrowserSocket.instances).toHaveLength(1));
    const socket = BrowserSocket.instances[0]!;
    expect(socket.url).toContain("/vm/alice/~runtime/review/ws/notifications?token=scoped-token");
    act(() => {
      socket.dispatchEvent(new Event("open"));
      socket.receive({ type: "ready" });
    });
    const parsedFrames = () => socket.send.mock.calls.map(([value]) => NotificationContracts.NotificationClientFrameSchema.parse(JSON.parse(value)));
    expect(parsedFrames()).toContainEqual(expect.objectContaining({ type: "hello", surface: "web", permission: "denied" }));
    expect(parsedFrames()).toContainEqual(expect.objectContaining({ type: "presence", focused: true, visible: true }));
    const first = {
      id: "cf4f2e93-af30-4c08-9b1d-3e58dc5a413f", kind: "reply_finished", title: "Private notification title",
      body: "Private opted-in reply preview.", target: { type: "chat", chatId: "chat_example" }, urgency: "normal",
    };
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    act(() => socket.receive({ type: "show", notification: first }));
    const title = await screen.findByText(first.title);
    const card = title.closest('[role="status"]');
    expect(card).not.toBeNull();
    expect(title.closest(".ph-no-capture")).toBe(card);
    expect(screen.getByText(first.body).closest(".ph-no-capture")).toBe(card);
    expect(card?.contains(screen.getByRole("button", { name: "Open", exact: true }))).toBe(true);
    expect(parsedFrames()).toContainEqual({ type: "ack", id: first.id, outcome: "displayed" });
    act(() => socket.receive({ type: "badge", count: 2 }));
    expect(document.title).toBe("(2) Matrix OS");
    act(() => socket.receive({ type: "resolve", ids: [first.id] }));
    expect(screen.queryByText(first.title)).toBeNull();

    focus.mockReturnValue(false);
    const hidden = { ...first, id: "ef4f2e93-af30-4c08-9b1d-3e58dc5a413f" };
    act(() => socket.receive({ type: "show", notification: hidden }));
    await waitFor(() => expect(parsedFrames()).toContainEqual({ type: "ack", id: hidden.id, outcome: "unavailable" }));
    expect(screen.queryByText(first.title)).toBeNull();
    shell.unmount();
    expect(socket.close).toHaveBeenCalledOnce();
    expect(document.title).toBe("Matrix OS");
  });



  it("keeps an acknowledged reply card through same-owner socket replacement", async () => {
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    const shell = render(<ShellHome />);
    await waitFor(() => expect(BrowserSocket.instances).toHaveLength(1));
    const socket = BrowserSocket.instances[0]!;
    const reply = {
      id: "cf4f2e93-af30-4c08-9b1d-3e58dc5a413f", kind: "reply_finished", title: "Reply delivered",
      target: { type: "chat", chatId: "chat_example" }, urgency: "normal",
    };
    act(() => {
      socket.dispatchEvent(new Event("open"));
      socket.receive({ type: "ready" });
      socket.receive({ type: "show", notification: reply });
    });
    await screen.findByText(reply.title);
    const ack = JSON.stringify({ type: "ack", id: reply.id, outcome: "displayed" });
    expect(socket.send).toHaveBeenCalledWith(ack);
    act(() => socket.dispatchEvent(new CloseEvent("close", { code: 1006 })));
    expect(screen.getByText(reply.title)).toBeTruthy();
    await waitFor(() => expect(BrowserSocket.instances).toHaveLength(2), { timeout: 2_500 });
    const replacement = BrowserSocket.instances[1]!;
    act(() => {
      replacement.dispatchEvent(new Event("open"));
      replacement.receive({ type: "ready" });
      socket.receive({ type: "resolve", ids: [reply.id] });
    });
    expect(screen.getByText(reply.title)).toBeTruthy();
    expect(replacement.send).not.toHaveBeenCalledWith(ack);
    act(() => replacement.receive({ type: "resolve", ids: [reply.id] }));
    expect(screen.queryByText(reply.title)).toBeNull();

    act(() => replacement.receive({ type: "show", notification: { ...reply, id: "ef4f2e93-af30-4c08-9b1d-3e58dc5a413f" } }));
    await screen.findByText(reply.title);
    clerk.useAuth.mockImplementation(() => ({ userId: null, sessionId: null }));
    shell.rerender(<ShellHome />);
    expect(screen.queryByText(reply.title)).toBeNull();
    expect(replacement.close).toHaveBeenCalledOnce();
  });

  it("reconciles reconnect cards through a complete open feed without removing newly displayed cards", async () => {
    vi.useFakeTimers();
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    const cursor = "Y2Y0ZjJlOTMtYWYzMC00YzA4LTliMWQtM2U1OGRjNWE0MTNm";
    const kept = "cf4f2e93-af30-4c08-9b1d-3e58dc5a413f";
    const missed = "ef4f2e93-af30-4c08-9b1d-3e58dc5a413f";
    const live = "6f4f2e93-af30-4c08-9b1d-3e58dc5a413f";
    let finishPage!: (response: Response) => void;
    const finalPage = new Promise<Response>(resolve => { finishPage = resolve; });
    const feed = vi.fn((url: URL) => url.searchParams.has("cursor") ? finalPage : Promise.resolve(Response.json({
      handle: "alice", runtimeSlot: "review", notifications: [{ id: kept }], nextCursor: cursor, badge: 1,
    })));
    const gateway = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation((input, init) => typeof input === "string" && input.includes("/api/notifications?state=open")
      ? feed(new URL(input)) : gateway(input, init));

    render(<ShellHome />);
    const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
    await advance(0);
    const socket = BrowserSocket.instances[0]!;
    const show = (connection: BrowserSocket, id: string, title: string) => connection.receive({
      type: "show", notification: { id, title, kind: "approval", target: { type: "chat", chatId: "chat_example" }, urgency: "high" },
    });
    act(() => {
      socket.receive({ type: "ready" });
      show(socket, kept, "Still open");
      show(socket, missed, "Answered elsewhere");
      socket.dispatchEvent(new CloseEvent("close", { code: 1006 }));
    });
    expect(screen.getByText("Answered elsewhere")).toBeTruthy();
    await advance(1_000);
    const replacement = BrowserSocket.instances[1]!;
    act(() => replacement.receive({ type: "ready" }));
    await advance(0);
    expect(feed.mock.calls[1]?.[0].searchParams.get("cursor")).toBe(cursor);
    expect(screen.getByText("Answered elsewhere")).toBeTruthy();
    act(() => show(replacement, live, "New approval"));
    await act(async () => finishPage(Response.json({
      handle: "alice", runtimeSlot: "review", notifications: [], nextCursor: null, badge: 1,
    })));
    expect(screen.queryByText("Answered elsewhere")).toBeNull();
    expect(screen.getByText("Still open")).toBeTruthy();
    expect(screen.getByText("New approval")).toBeTruthy();
  });

  it.each([
    "complete", "different computer", "different runtime", "failed continuation", "page budget",
  ])("reconciles only scoped durable banners after reload with a %s feed", async mode => {
    const binding = "scope_previous_page_123";
    const authority = JSON.stringify([`user_1\0sess_1\0${location.origin}/vm/alice/~runtime/review`, "alice", "review"]);
    sessionStorage.setItem("matrix:notifications-os-scope", JSON.stringify({ authority, binding }));
    const tag = "cf4f2e93-af30-4c08-9b1d-3e58dc5a413f";
    const keep = "6f4f2e93-af30-4c08-9b1d-3e58dc5a413f";
    const bannerKind = "matrix-shell-banner";
    const closed = { owned: vi.fn(), unrelated: vi.fn(), test: vi.fn() };
    const banners = [
      { tag, data: { id: tag, bannerKind, bannerScope: binding }, close: closed.owned },
      { tag, data: { id: tag, bannerKind, bannerScope: "other_owner_scope" }, close: closed.unrelated },
      { tag: "test-banner", data: { bannerKind, bannerScope: binding }, close: closed.test },
    ];
    const previousWorker = Object.getOwnPropertyDescriptor(navigator, "serviceWorker");
    Object.defineProperty(navigator, "serviceWorker", { configurable: true, value: {
      getRegistration: async () => ({ getNotifications: async () => banners }),
    } });
    const gateway = vi.mocked(fetch).getMockImplementation()!;
    let pageCount = 0;
    const feed = vi.fn(async (url: URL) => {
      pageCount++;
      if (mode === "failed continuation" && url.searchParams.has("cursor")) return new Response(null, { status: 503 });
      const more = mode === "failed continuation" || mode === "page budget";
      const anchor = keep.slice(0, -2) + String(pageCount).padStart(2, "0");
      return Response.json({
        handle: mode === "different computer" ? "bob" : "alice",
        runtimeSlot: mode === "different runtime" ? "primary" : "review",
        notifications: more ? [{ id: anchor }] : [],
        nextCursor: more ? btoa(anchor) : null, badge: 0,
      });
    });
    vi.mocked(fetch).mockImplementation((input, init) => typeof input === "string" && input.includes("/api/notifications?state=open")
      ? feed(new URL(input)) : gateway(input, init));
    try {
      render(<ShellHome />);
      await waitFor(() => expect(BrowserSocket.instances).toHaveLength(1));
      await act(async () => BrowserSocket.instances[0]!.receive({ type: "ready" }));
      expect(feed).toHaveBeenCalledTimes(mode === "page budget" ? 10 : mode === "failed continuation" ? 2 : 1);
      expect(closed.owned).toHaveBeenCalledTimes(mode === "complete" ? 1 : 0);
      expect(closed.unrelated).not.toHaveBeenCalled();
      expect(closed.test).not.toHaveBeenCalled();
    } finally {
      if (previousWorker) Object.defineProperty(navigator, "serviceWorker", previousWorker);
      else Reflect.deleteProperty(navigator, "serviceWorker");
    }
  });

  it.each(["socket loss", "page restore"])("preserves an acknowledged OS banner through %s until resolve or sign-out", async (interruption) => {
    const close = vi.fn();
    const showNotification = vi.fn(async (_title: string, _options: NotificationOptions) => {});
    const getNotifications = vi.fn(async (filter?: GetNotificationOptions) => filter?.tag
      ? showNotification.mock.calls.filter(([, options]) => options.tag === filter.tag)
        .map(([, options]) => ({ data: options.data, close }))
      : []);
    const getRegistration = vi.fn(async () => ({
      active: { postMessage: (check: string, [port]: MessagePort[]) => {
        port.postMessage(check === "matrix:notification-click-v1");
        port.close();
      } },
      showNotification, getNotifications,
    }));
    const previous = Object.getOwnPropertyDescriptor(navigator, "serviceWorker");
    Object.defineProperty(navigator, "serviceWorker", { configurable: true, value: { getRegistration } });
    vi.stubGlobal("Notification", { permission: "granted" });
    const fetchGateway = vi.mocked(fetch).getMockImplementation()!;
    const preferences = NotificationContracts.DEFAULT_NOTIFICATION_PREFERENCES;
    vi.mocked(fetch).mockImplementation((input, init) => typeof input === "string" && input.endsWith("/api/notifications/preferences")
      ? Promise.resolve(Response.json({ preferences: { ...preferences, content: { ...preferences.content, sound: false } } }))
      : fetchGateway(input, init));
    vi.spyOn(document, "hasFocus").mockReturnValue(false);
    try {
      const shell = render(<ShellHome />);
      await waitFor(() => expect(BrowserSocket.instances).toHaveLength(1));
      const socket = BrowserSocket.instances[0]!;
      const notification = {
        id: "cf4f2e93-af30-4c08-9b1d-3e58dc5a413f", kind: "approval", title: "Native browser alert",
        body: "An agent needs your approval.", target: { type: "chat", chatId: "chat_example" }, urgency: "high",
      };
      act(() => {
        socket.dispatchEvent(new Event("open"));
        socket.receive({ type: "ready" });
        socket.receive({ type: "show", notification });
      });
      const frames = () => socket.send.mock.calls.map(([value]) => NotificationContracts.NotificationClientFrameSchema.parse(JSON.parse(value)));
      await waitFor(() => expect(frames()).toContainEqual({ type: "ack", id: notification.id, outcome: "displayed" }));
      expect(showNotification).toHaveBeenCalledWith(notification.title, {
        body: notification.body, tag: notification.id, silent: true,
        data: { id: notification.id, target: notification.target, handle: "alice", runtimeSlot: "review", bannerKind: "matrix-shell-banner", bannerScope: expect.any(String) },
      });
      expect(screen.queryByText(notification.title)).toBeNull();
      await act(async () => {
        if (interruption === "socket loss") socket.dispatchEvent(new CloseEvent("close", { code: 1006 }));
        else {
          window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
          window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
        }
      });
      expect(socket.close).toHaveBeenCalledOnce();
      expect(close).not.toHaveBeenCalled();
      await waitFor(() => expect(BrowserSocket.instances).toHaveLength(2), { timeout: 2_500 });
      const replacement = BrowserSocket.instances[1]!;
      act(() => {
        replacement.dispatchEvent(new Event("open"));
        replacement.receive({ type: "ready" });
        replacement.receive({ type: "resolve", ids: [notification.id] });
      });
      await waitFor(() => expect(close).toHaveBeenCalledOnce());
      expect(getNotifications).toHaveBeenCalledWith({ tag: notification.id });

      const next = { ...notification, id: "ef4f2e93-af30-4c08-9b1d-3e58dc5a413f" };
      act(() => replacement.receive({ type: "show", notification: next }));
      await waitFor(() => expect(showNotification).toHaveBeenCalledTimes(2));
      await waitFor(() => expect(replacement.send).toHaveBeenCalledWith(
        JSON.stringify({ type: "ack", id: next.id, outcome: "displayed" }),
      ));
      const late = { ...notification, id: "6f4f2e93-af30-4c08-9b1d-3e58dc5a413f" };
      let completeShow!: () => void;
      showNotification.mockImplementationOnce(() => new Promise(resolve => { completeShow = resolve; }));
      act(() => replacement.receive({ type: "show", notification: late }));
      await waitFor(() => expect(showNotification).toHaveBeenCalledTimes(3));
      clerk.useAuth.mockImplementation(() => ({ userId: null, sessionId: null }));
      shell.rerender(<ShellHome />);
      await waitFor(() => expect(close).toHaveBeenCalledTimes(2));
      expect(getNotifications).toHaveBeenCalledWith({ tag: next.id });
      await act(async () => completeShow());
      await waitFor(() => expect(close).toHaveBeenCalledTimes(3));
      expect(getNotifications).toHaveBeenCalledWith({ tag: late.id });
      expect(replacement.send).not.toHaveBeenCalledWith(
        JSON.stringify({ type: "ack", id: late.id, outcome: "displayed" }),
      );
    } finally {
      if (previous) Object.defineProperty(navigator, "serviceWorker", previous);
      else Reflect.deleteProperty(navigator, "serviceWorker");
    }
  });


  it("scopes a native test banner without opening a conversation or closing another owner's banner", async () => {
    const id = "8f4f2e93-af30-4c08-9b1d-3e58dc5a413f";
    const ownClose = vi.fn();
    const foreignClose = vi.fn();
    const showNotification = vi.fn(async (_title: string, _options: NotificationOptions) => {});
    const getNotifications = vi.fn(async () => [
      { tag: id, data: showNotification.mock.calls[0]?.[1].data, close: ownClose },
      { tag: id, data: { bannerKind: "matrix-shell-banner", bannerScope: "other_owner_scope" }, close: foreignClose },
    ]);
    const previous = Object.getOwnPropertyDescriptor(navigator, "serviceWorker");
    Object.defineProperty(navigator, "serviceWorker", { configurable: true, value: {
      getRegistration: async () => ({ active: {}, showNotification, getNotifications }),
    } });
    vi.stubGlobal("Notification", { permission: "granted" });
    try {
      const shell = render(<ShellHome />);
      await waitFor(() => expect(BrowserSocket.instances).toHaveLength(1));
      const socket = BrowserSocket.instances[0]!;
      act(() => {
        socket.dispatchEvent(new Event("open"));
        socket.receive({ type: "ready" });
        socket.receive({ type: "test", id });
      });
      await waitFor(() => expect(socket.send).toHaveBeenCalledWith(
        JSON.stringify({ type: "ack", id, outcome: "displayed" }),
      ));
      expect(showNotification).toHaveBeenCalledWith("Matrix OS", {
        body: "This is a test notification.", tag: id, silent: false,
        data: { bannerKind: "matrix-shell-banner", bannerScope: expect.any(String) },
      });
      clerk.useAuth.mockImplementation(() => ({ userId: "user_2", sessionId: "sess_2" }));
      shell.rerender(<ShellHome />);
      await waitFor(() => expect(ownClose).toHaveBeenCalled());
      expect(foreignClose).not.toHaveBeenCalled();
    } finally {
      if (previous) Object.defineProperty(navigator, "serviceWorker", previous);
      else Reflect.deleteProperty(navigator, "serviceWorker");
    }
  });

  it("acknowledges an in-app test card and keeps it outside durable reconnect reconciliation", async () => {
    vi.useFakeTimers();
    const id = "9f4f2e93-af30-4c08-9b1d-3e58dc5a413f";
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    const feed = vi.fn(async () => Response.json({
      handle: "alice", runtimeSlot: "review", notifications: [], nextCursor: null, badge: 0,
    }));
    const gateway = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation((input, init) => typeof input === "string" && input.includes("/api/notifications?state=open")
      ? feed() : gateway(input, init));

    render(<ShellHome />);
    const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
    await advance(0);
    const socket = BrowserSocket.instances[0]!;
    act(() => {
      socket.dispatchEvent(new Event("open"));
      socket.receive({ type: "ready" });
      socket.receive({ type: "test", id });
    });
    await advance(0);
    const card = screen.getByText("This is a test notification.").closest("[role='status']");
    expect(card).not.toBeNull();
    expect(card?.textContent).not.toContain("Open");
    expect(socket.send).toHaveBeenCalledWith(JSON.stringify({ type: "ack", id, outcome: "displayed" }));

    act(() => socket.dispatchEvent(new CloseEvent("close", { code: 1006 })));
    await advance(1_000);
    act(() => BrowserSocket.instances[1]!.receive({ type: "ready" }));
    await advance(0);
    expect(feed).not.toHaveBeenCalled();
    expect(screen.getByText("This is a test notification.")).toBeTruthy();
  });

  it("uses the same authority binding after a full reload and retires it at an owner switch", async () => {
    const binding = "scope_previous_page_123";
    const authority = JSON.stringify([`user_1\0sess_1\0${location.origin}/vm/alice/~runtime/review`, "alice", "review"]);
    sessionStorage.setItem("matrix:notifications-os-scope", JSON.stringify({ authority, binding }));
    const first = "cf4f2e93-af30-4c08-9b1d-3e58dc5a413f";
    const next = "ef4f2e93-af30-4c08-9b1d-3e58dc5a413f";
    const closed = { resolved: vi.fn(), signOut: vi.fn(), otherScope: vi.fn() };
    const scopeData = { bannerKind: "matrix-shell-banner", bannerScope: binding };
    const activeNotices = [
      { tag: first, data: scopeData, close: closed.resolved },
      { tag: next, data: scopeData, close: closed.signOut },
      { tag: first, data: { ...scopeData, bannerScope: "other_owner_scope" }, close: closed.otherScope },
    ];
    const previous = Object.getOwnPropertyDescriptor(navigator, "serviceWorker");
    Object.defineProperty(navigator, "serviceWorker", { configurable: true, value: {
      getRegistration: async () => ({
        getNotifications: async (filter?: GetNotificationOptions) => activeNotices.filter(notice => !filter?.tag || filter.tag === notice.tag),
      }),
    } });
    try {
      const shell = render(<ShellHome />);
      await waitFor(() => expect(BrowserSocket.instances).toHaveLength(1));
      act(() => {
        const socket = BrowserSocket.instances[0]!;
        socket.dispatchEvent(new Event("open"));
        socket.receive({ type: "ready" });
        socket.receive({ type: "resolve", ids: [first] });
      });
      await waitFor(() => expect(closed.resolved).toHaveBeenCalledOnce());
      expect(closed.signOut).not.toHaveBeenCalled();
      expect(closed.otherScope).not.toHaveBeenCalled();
      clerk.useAuth.mockImplementation(() => ({ userId: "user_2", sessionId: "sess_2" }));
      shell.rerender(<ShellHome />);
      await waitFor(() => expect(closed.signOut).toHaveBeenCalled());
      expect(closed.otherScope).not.toHaveBeenCalled();
    } finally {
      if (previous) Object.defineProperty(navigator, "serviceWorker", previous);
      else Reflect.deleteProperty(navigator, "serviceWorker");
    }
  });

  it("closes old authority and never opens a stale credential after sign-out", async () => {
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const shell = render(<ShellHome />);
    await waitFor(() => expect(BrowserSocket.instances).toHaveLength(1));
    const socket = BrowserSocket.instances[0]!;
    act(() => {
      socket.dispatchEvent(new Event("open"));
      socket.receive({ type: "ready" });
      socket.receive({ type: "badge", count: 7 });
    });
    clerk.useAuth.mockImplementation(() => ({ userId: null, sessionId: null }));
    shell.rerender(<ShellHome />);
    expect(socket.close).toHaveBeenCalledOnce();
    act(() => socket.receive({ type: "badge", count: 99 }));
    expect(document.title).not.toContain("(99)");
  });

  it("skips the hosted Electron shell and shared routes", () => {
    const notificationRequests = () => vi.mocked(fetch).mock.calls.filter(([input]) =>
      /\/api\/(?:notifications(?:\/|\?|$)|auth\/ws-token(?:\?|$))/.test(String(input)));
    window.history.replaceState({}, "", "/vm/alice?embed=electron");
    const shell = render(<ShellHome />);
    expect(notificationRequests()).toEqual([]);
    shell.unmount();
    window.history.replaceState({}, "", "/shared/terminal/scope_1");
    render(<ShellHome initialCollaborationView={{ kind: "terminal", scopeId: "scope_1" }} />);
    expect(notificationRequests()).toEqual([]);
    expect(BrowserSocket.instances).toHaveLength(0);
  });
});
