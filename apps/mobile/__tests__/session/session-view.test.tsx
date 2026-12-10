import { act, cleanup, fireEvent, render, screen } from "@testing-library/react-native";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import { SessionView } from "../../components/session/SessionView";
import type { MobileTerminalConnectOptions } from "../../lib/terminal-client";

const mockReplace = jest.fn();
jest.mock("expo-router", () => ({ useRouter: () => ({ replace: mockReplace, back: jest.fn() }) }));
jest.mock("expo-clipboard", () => ({ getStringAsync: jest.fn(async () => "") }));

const REF = `tws_${"a".repeat(32)}:tt_${"b".repeat(32)}`;
interface FakeSocket { options: MobileTerminalConnectOptions; sent: string[]; open: boolean }
const sockets: FakeSocket[] = [];
const mockConnect = jest.fn(async (options: MobileTerminalConnectOptions) => {
  const socket: FakeSocket = { options, sent: [], open: true };
  sockets.push(socket);
  return {
    sendInput: (data: string) => {
      if (!socket.open) return false;
      socket.sent.push(data);
      return true;
    },
    resize: () => true,
    detach: () => { socket.open = false; return true; },
  };
});
const mockChildren = jest.fn(async (_sessionId: string, _labelOf: unknown) => ({ nodeId: null as string | null, children: [] as unknown[] }));
const mockSend = jest.fn(async () => undefined);
const mockSpawn = jest.fn(async () => ({ node: { id: "n2" }, replayed: false }));
const mockBroadcast = jest.fn(async (_children: unknown, _text: string) => undefined);
const mockCreateTab = jest.fn(async (_name: string, _inWorkspace?: string) => `tws_${"a".repeat(32)}:tt_${"e".repeat(32)}`);
const mockClient = { computer: () => ({ terminals: { connect: mockConnect, create: mockCreateTab }, agents: { nodes: { forSession: mockChildren, send: mockSend, broadcast: mockBroadcast }, spawn: mockSpawn } }) };
const mockDecide = jest.fn(async () => undefined);
let mockNeedsYou: unknown[] = [];
jest.mock("../../lib/inbox/inbox-context", () => ({
  useInboxContext: () => ({
    inbox: { merged: { needsYou: mockNeedsYou, earlier: [] } },
    decide: mockDecide,
    viewOf: () => undefined,
    isOffline: () => false,
  }),
}));
jest.mock("../../lib/client", () => ({ useMobileClient: () => mockClient, FeatureUnsupportedError: class FeatureUnsupportedError extends Error {} }));
jest.mock("../../components/ui/Sheet", () => {
  const { View } = require("react-native");
  return { Sheet: ({ visible, children }: { visible: boolean; children: React.ReactNode }) => (visible ? <View>{children}</View> : null) };
});

const last = () => sockets[sockets.length - 1]!;
const attach = async (ownership: "writer" | "observer", leaseEpoch?: number) => {
  await act(async () => {
    last().options.onMessage({
      type: "attached", terminalRef: { workspaceId: "w", tabId: "t" }, canonicalSize: { cols: 80, rows: 24 }, revision: 1, nextSeq: 0, ownership,
      ...(leaseEpoch === undefined ? {} : { leaseEpoch }),
    });
  });
};
/** The computer answers the newest socket the way the gateway does: the writer lease only when it was asked for. */
const reattach = async () => {
  last().open = true;
  await attach(last().options.ownership === "observe" ? "observer" : "writer");
};
const allSent = () => sockets.flatMap((socket) => socket.sent);
/** M3.1: the Observe | Control switch sits on Observe (watching, with Control one tap away). */
const watchingSelected = () => screen.getByRole("radio", { name: "Observe" }).props.accessibilityState?.selected === true
  && screen.getByRole("radio", { name: "Control" }).props.accessibilityState?.selected === false;
const drop = async () => {
  const socket = last();
  socket.open = false;
  await act(async () => { socket.options.onStatus?.("closed"); });
};
const takeControl = async (leaseEpoch?: number) => {
  fireEvent.press(screen.getByTestId("session-take-control"));
  await act(async () => undefined);
  await attach("writer", leaseEpoch);
};

const testQueryClient = () => new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });

function sessionView(queryClient: QueryClient, onRestart: (() => Promise<string | null>) | null = async () => "next", active = true, status: "working" | "done" = "working") {
  return (
    <QueryClientProvider client={queryClient}>
    <SessionView
      computerId="alice:primary"
      computerLabel="Main computer"
      sessionId={REF}
      session={{ id: REF, computerId: "alice:primary", kind: "terminal", name: "fix-ci", agent: "claude", status }}
      siblings={[]}
      onRestart={onRestart ?? undefined}
      active={active}
      computers={[{ id: "alice:primary", label: "Main computer", online: true }, { id: "alice:mac", label: "This computer", online: true }]}
    />
    </QueryClientProvider>
  );
}

function renderView(onRestart?: () => Promise<string | null>) {
  return render(sessionView(testQueryClient(), onRestart));
}

describe("Session view (M3.1, M3.2, M3.11, M3.12)", () => {
  beforeEach(() => {
    sockets.length = 0;
    mockConnect.mockClear();
    mockReplace.mockClear();
  });
  afterEach(cleanup);

  it("opens a completed terminal from Studio as ended without retrying its socket", () => {
    render(sessionView(testQueryClient(), null, true, "done"));
    expect(screen.getByText("Ended")).toBeTruthy();
    expect(screen.getByText("Restart unavailable")).toBeTruthy();
    expect(screen.queryByTestId("session-retry")).toBeNull();
    expect(mockConnect).not.toHaveBeenCalled();
  });

  it("opens as an observer and never steals the session", async () => {
    renderView();
    await act(async () => undefined);
    expect(mockConnect).toHaveBeenCalledTimes(1);
    expect(last().options.ownership).toBe("observe");
    await attach("observer");
    expect(mockConnect).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("session-take-control")).toBeTruthy();
    expect(screen.queryByTestId("session-key-bar")).toBeNull();
    expect(screen.getByText("Main computer · Watching")).toBeTruthy();
  });

  it("Take control asks for the writer lease and the key bar types into the session", async () => {
    renderView();
    await act(async () => undefined);
    await attach("observer");
    fireEvent.press(screen.getByTestId("session-take-control"));
    await act(async () => undefined);
    expect(last().options.ownership).toBe("exclusive");
    await attach("writer");
    expect(screen.getByTestId("session-key-bar")).toBeTruthy();
    fireEvent.press(screen.getByTestId("key-stop"));
    expect(last().sent).toEqual(["\x03"]);
  });

  it("M3.1: the Observe | Control switch shows the mode, and Observe gives the session back", async () => {
    renderView();
    await act(async () => undefined);
    await attach("observer");
    expect(watchingSelected()).toBe(true);
    await takeControl(1);
    expect(screen.getByRole("radio", { name: "Control" }).props.accessibilityState).toMatchObject({ selected: true });
    fireEvent.press(screen.getByRole("radio", { name: "Observe" }));
    await act(async () => undefined);
    expect(last().options.ownership).toBe("observe");
    await attach("observer");
    expect(watchingSelected()).toBe(true);
    expect(screen.queryByTestId("session-key-bar")).toBeNull();
  });

  it("falls back to watching with Resume here when another device takes control", async () => {
    renderView();
    await act(async () => undefined);
    await attach("observer");
    fireEvent.press(screen.getByTestId("session-take-control"));
    await act(async () => undefined);
    await attach("writer");
    await act(async () => { last().options.onMessage({ type: "lease-revoked", terminalRef: { workspaceId: "w", tabId: "t" }, epoch: 2 }); });
    expect(screen.getByTestId("session-lease-revoked")).toBeTruthy();
    expect(screen.getByText("Resume here")).toBeTruthy();
    expect(screen.queryByTestId("session-key-bar")).toBeNull();
  });

  it("a dropped socket reconnects watching: it never asks for the writer lease again by itself (Codex run 2 P0-2)", async () => {
    renderView();
    await act(async () => undefined);
    await attach("observer");
    await takeControl(1);
    expect(last().options.ownership).toBe("exclusive");
    await drop();
    // Straight away, not after the 5 s window: the reconnect is a new attach that only watches.
    expect(mockConnect).toHaveBeenCalledTimes(3);
    expect(last().options.ownership).toBe("observe");
    expect(last().options.reconnectOwnership).toBe("observe");
    await reattach();
    expect(mockConnect).toHaveBeenCalledTimes(3);
    expect(screen.getByText("Main computer · Watching")).toBeTruthy();
    expect(watchingSelected()).toBe(true);
    expect(screen.queryByTestId("session-lease-revoked")).toBeNull();
    expect(screen.queryByTestId("session-not-sent")).toBeNull();
  });

  it("every attach asks the connection to reconnect watching, the one that takes control too (Codex run 2 P0-2)", async () => {
    renderView();
    await act(async () => undefined);
    expect(last().options.reconnectOwnership).toBe("observe");
    await attach("observer");
    await takeControl();
    expect(last().options.ownership).toBe("exclusive");
    expect(last().options.reconnectOwnership).toBe("observe");
  });

  it("keys typed during a short reconnect are dropped and reported, never sent; the banner shows only after 800 ms (Codex run 2 P0-2)", async () => {
    renderView();
    await act(async () => undefined);
    await attach("observer");
    await takeControl(1);
    jest.useFakeTimers();
    try {
      await drop();
      fireEvent.press(screen.getByTestId("key-up"));
      fireEvent.press(screen.getByTestId("key-escape"));
      expect(screen.queryByTestId("session-reconnecting")).toBeNull();
      act(() => { jest.advanceTimersByTime(801); });
      expect(screen.getByText("Reconnecting… keys you type now are not sent.")).toBeTruthy();
      // Well inside 5 s the session is back, watching.
      await reattach();
      await act(async () => undefined);
      expect(allSent()).toEqual([]);
      expect(screen.getByText("2 keystrokes were not sent")).toBeTruthy();
      expect(screen.getByText("Main computer · Watching")).toBeTruthy();
      expect(screen.queryByTestId("session-key-bar")).toBeNull();
      expect(watchingSelected()).toBe(true);
    } finally {
      jest.useRealTimers();
    }
  });

  it("never replays held keys on a writer attach, whatever lease number it carries (Codex run 2 P0-2: epoch 1 then 2)", async () => {
    renderView();
    await act(async () => undefined);
    await attach("observer");
    await takeControl(1);
    await drop();
    fireEvent.press(screen.getByTestId("key-up"));
    // The reproduced takeover: the phone was the only viewer at lease 1, a desktop claimed, the phone came back at lease 2.
    last().open = true;
    await attach("writer", 2);
    await act(async () => undefined);
    expect(allSent()).toEqual([]);
    expect(screen.getByText("1 keystroke was not sent")).toBeTruthy();
  });

  it("reports held keys at the 5 s deadline when the reconnect has not come back yet (Codex P0-3)", async () => {
    renderView();
    await act(async () => undefined);
    await attach("observer");
    await takeControl();
    jest.useFakeTimers();
    try {
      await drop();
      fireEvent.press(screen.getByTestId("key-up"));
      expect(screen.getByTestId("session-key-bar")).toBeTruthy();
      act(() => { jest.advanceTimersByTime(5_100); });
      await act(async () => undefined);
      expect(screen.getByText("1 keystroke was not sent")).toBeTruthy();
      expect(screen.queryByTestId("session-key-bar")).toBeNull();
      expect(screen.getByText("Main computer · Watching")).toBeTruthy();
      expect(mockConnect).toHaveBeenCalledTimes(3);
      expect(last().options.ownership).toBe("observe");
      await reattach();
      expect(allSent()).toEqual([]);
      expect(watchingSelected()).toBe(true);
      expect(screen.getByText("1 keystroke was not sent")).toBeTruthy();
      expect(screen.queryByTestId("session-lease-revoked")).toBeNull();
    } finally {
      jest.useRealTimers();
    }
  });

  it("a watcher whose reconnects keep failing shows Can't reach with Retry after 5 s, and watches again when one succeeds (Codex run 4 P1-7)", async () => {
    renderView();
    await act(async () => undefined);
    await attach("observer");
    jest.useFakeTimers();
    try {
      await drop();
      act(() => { jest.advanceTimersByTime(4_900); });
      expect(screen.queryByTestId("session-failed")).toBeNull();
      act(() => { jest.advanceTimersByTime(200); });
      expect(screen.getByTestId("session-failed")).toBeTruthy();
      expect(screen.getByTestId("session-retry")).toBeTruthy();
      await reattach();
      expect(screen.queryByTestId("session-failed")).toBeNull();
      expect(screen.getByText("Main computer · Watching")).toBeTruthy();
    } finally {
      jest.useRealTimers();
    }
  });

  it("starts the 5 s window when the socket drops, not at the first held key (Codex P0-3)", async () => {
    renderView();
    await act(async () => undefined);
    await attach("observer");
    await takeControl();
    jest.useFakeTimers();
    try {
      await drop();
      act(() => { jest.advanceTimersByTime(4_000); });
      fireEvent.press(screen.getByTestId("key-up"));
      // Six seconds into the outage, two seconds after the key.
      act(() => { jest.advanceTimersByTime(2_000); });
      await act(async () => undefined);
      await reattach();
      await act(async () => undefined);
      expect(allSent()).toEqual([]);
      expect(screen.getByText("1 keystroke was not sent")).toBeTruthy();
    } finally {
      jest.useRealTimers();
    }
  });

  it("after a reconnect, Take control types again and the keys from the outage never arrive (Greptile #4132, Codex run 2 P0-2)", async () => {
    renderView();
    await act(async () => undefined);
    await attach("observer");
    await takeControl();
    await drop();
    fireEvent.press(screen.getByTestId("key-up"));
    await reattach();
    expect(screen.getByText("1 keystroke was not sent")).toBeTruthy();
    // Control comes back only because the user asks for it.
    await takeControl();
    await act(async () => undefined);
    expect(last().options.ownership).toBe("exclusive");
    expect(allSent()).toEqual([]);
    fireEvent.press(screen.getByTestId("key-escape"));
    await act(async () => undefined);
    expect(allSent()).toEqual(["\x1b"]);
    expect(screen.queryByTestId("session-not-sent")).toBeNull();
    // A second outage is handled the same way: its keys are dropped, not carried over.
    await drop();
    fireEvent.press(screen.getByTestId("key-up"));
    await reattach();
    expect(allSent()).toEqual(["\x1b"]);
    expect(screen.getByText("1 keystroke was not sent")).toBeTruthy();
  });

  it("shows the exit code and Restart for an ended session", async () => {
    renderView();
    await act(async () => undefined);
    await attach("observer");
    await act(async () => { last().options.onMessage({ type: "exit", exitCode: 2 }); });
    expect(screen.getByText("Ended · exit 2")).toBeTruthy();
    await act(async () => { fireEvent.press(screen.getByTestId("session-restart")); });
    expect(mockReplace).toHaveBeenCalledWith("/session/alice%3Aprimary/next");
  });

  it("leaves an ended writer detached until Restart", async () => {
    renderView();
    await act(async () => undefined);
    await attach("observer");
    await takeControl();
    const writer = last();
    const attempts = mockConnect.mock.calls.length;

    await act(async () => { writer.options.onMessage({ type: "exit", exitCode: 0 }); });

    expect(writer.open).toBe(false);
    expect(mockConnect).toHaveBeenCalledTimes(attempts);
    expect(screen.getByTestId("session-restart")).toBeTruthy();
  });

  it("detaches on screen blur and attaches as a watcher when it regains focus", async () => {
    const queryClient = testQueryClient();
    const { rerender } = render(sessionView(queryClient));
    await act(async () => undefined);
    await attach("observer");
    await takeControl();
    const writer = last();
    const attempts = mockConnect.mock.calls.length;

    rerender(sessionView(queryClient, undefined, false));
    await act(async () => undefined);
    expect(writer.open).toBe(false);
    expect(mockConnect).toHaveBeenCalledTimes(attempts);

    rerender(sessionView(queryClient));
    await act(async () => undefined);
    expect(mockConnect).toHaveBeenCalledTimes(attempts + 1);
    expect(last().options.ownership).toBe("observe");
  });

  it("releases control on background and watches again in the foreground", async () => {
    const { AppState } = jest.requireActual("react-native");
    const listeners = new Set<(state: string) => void>();
    const addEventListener = AppState.addEventListener;
    AppState.addEventListener = (_type: string, listener: (state: string) => void) => {
      listeners.add(listener);
      return { remove: () => listeners.delete(listener) };
    };
    try {
      renderView();
      await act(async () => undefined);
      await attach("observer");
      await takeControl();
      const writer = last();
      const attempts = mockConnect.mock.calls.length;

      await act(async () => { for (const listener of listeners) listener("background"); });
      expect(writer.open).toBe(false);
      expect(mockConnect).toHaveBeenCalledTimes(attempts);

      await act(async () => { for (const listener of listeners) listener("active"); });
      expect(mockConnect).toHaveBeenCalledTimes(attempts + 1);
      expect(last().options.ownership).toBe("observe");
    } finally {
      AppState.addEventListener = addEventListener;
    }
  });

  it("keeps the ended session visible and reports a failed restart", async () => {
    renderView(async () => null);
    await act(async () => undefined);
    await attach("observer");
    await act(async () => { last().options.onMessage({ type: "exit", exitCode: 2 }); });

    await act(async () => { fireEvent.press(screen.getByTestId("session-restart")); });

    expect(screen.getByTestId("session-ended")).toBeTruthy();
    expect(screen.getByText("Could not restart this session. Try again.")).toBeTruthy();
    expect(mockReplace).not.toHaveBeenCalled();
  });

  it("shows Restart unavailable when launch details cannot be replayed", async () => {
    render(sessionView(testQueryClient(), null));
    await act(async () => undefined);
    await attach("observer");
    await act(async () => { last().options.onMessage({ type: "exit", exitCode: 2 }); });

    expect(screen.getByText("Restart unavailable")).toBeTruthy();
    expect(screen.getByText("Restart needs the computer to replay this command. Coming soon.")).toBeTruthy();
    expect(screen.queryByTestId("session-restart")).toBeNull();
    expect(mockReplace).not.toHaveBeenCalled();
  });

  it("shows children, steers without stopping the run, and spawns in the background", async () => {
    mockChildren.mockImplementation(async () => ({ nodeId: "node-1", children: [
      { id: "c1", name: "lint", status: "needs_you", where: { label: "Main computer" }, sessionRef: `tws_${"c".repeat(32)}:tt_${"d".repeat(32)}`, startedAt: 1 },
      { id: "c2", name: "docs", status: "done", where: { label: "This computer" }, startedAt: 2 },
    ] }));
    renderView();
    expect(await screen.findByTestId("child-card-c1")).toBeTruthy();
    expect(screen.getByText("1 finished · docs done")).toBeTruthy();
    fireEvent.press(screen.getByTestId("session-steer"));
    fireEvent.changeText(screen.getByTestId("steer-input"), "use the staging db");
    await act(async () => { fireEvent.press(screen.getByTestId("steer-send")); });
    expect(mockSend).toHaveBeenCalledWith("node-1", { text: "use the staging db" });
    expect(screen.getByText("Sent. The agent reads it at its next step.")).toBeTruthy();
    fireEvent.press(screen.getByTestId("session-spawn"));
    fireEvent.press(screen.getByTestId("spawn-harness-codex"));
    await act(async () => { fireEvent.press(screen.getByTestId("spawn-start")); });
    expect(mockSpawn).toHaveBeenCalledWith(expect.objectContaining({ target: "tab", harness: "codex", parentNodeId: "node-1", background: true }));
    expect(mockReplace).not.toHaveBeenCalled();
  });

  const liveChildren = [
    { id: "c1", name: "api-tests", harness: "codex", status: "needs_you", inboxItemId: "inb_1", where: { label: "Main computer" }, sessionRef: `tws_${"c".repeat(32)}:tt_${"d".repeat(32)}`, startedAt: 1 },
    { id: "c3", name: "site-redesign", harness: "claude", status: "working", where: { label: "Main computer" }, startedAt: 2 },
    { id: "c2", name: "docs", status: "done", where: { label: "This computer" }, startedAt: 3 },
  ];

  it("M3.7: sends one note to every child still running, from Steer", async () => {
    mockChildren.mockImplementation(async () => ({ nodeId: "node-1", children: liveChildren }));
    mockSend.mockClear();
    renderView();
    await screen.findByTestId("child-card-c1");
    fireEvent.press(screen.getByTestId("session-steer"));
    expect(screen.getByRole("header", { name: "Steer fix-ci" })).toBeTruthy();
    fireEvent.press(screen.getByRole("radio", { name: "Send to all 2 children" }));
    fireEvent.changeText(screen.getByTestId("steer-input"), "keep the timer injectable");
    await act(async () => { fireEvent.press(screen.getByTestId("steer-send")); });
    expect(mockBroadcast).toHaveBeenCalledWith(liveChildren, "keep the timer injectable");
    expect(mockSend).not.toHaveBeenCalled();
    expect(screen.getByText("Sent to the children. Each reads it at its next step.")).toBeTruthy();
  });

  it("M3.9: lists every child in See all, and Message all opens Steer on Send to all", async () => {
    mockChildren.mockImplementation(async () => ({ nodeId: "node-1", children: liveChildren }));
    renderView();
    fireEvent.press(await screen.findByTestId("session-children"));
    expect(screen.getByRole("header", { name: "Children · 3" })).toBeTruthy();
    expect(screen.getByText("1 running · 1 needs you · 1 finished")).toBeTruthy();
    expect(screen.getByRole("button", { name: "api-tests · codex, Needs you" })).toBeTruthy();
    fireEvent.press(screen.getByTestId("children-message-all"));
    expect(screen.getByRole("radio", { name: "Send to all 2 children" }).props.accessibilityState).toMatchObject({ checked: true });
  });

  it("M3.5: New tab opens a terminal beside this one, in the same workspace", async () => {
    mockReplace.mockClear();
    renderView();
    await act(async () => { fireEvent.press(screen.getByRole("button", { name: "New tab" })); });
    expect(mockCreateTab).toHaveBeenCalledWith(expect.any(String), `tws_${"a".repeat(32)}`);
    expect(mockReplace).toHaveBeenCalledWith(expect.stringContaining(`tt_${"e".repeat(32)}`));
  });

  it("M3.5: says so when a new tab could not be opened, and stays on this session", async () => {
    mockReplace.mockClear();
    mockCreateTab.mockRejectedValueOnce(new Error("refused"));
    renderView();
    await act(async () => { fireEvent.press(screen.getByRole("button", { name: "New tab" })); });
    expect(screen.getByText("Couldn't open a new tab. Try again.")).toBeTruthy();
    expect(mockReplace).not.toHaveBeenCalled();
  });

  it("M3.10: shows a blocked child's request in the parent and answers it through its Inbox item", async () => {
    const approval = { approvalId: "apr_1", revision: 7, actionDigest: "c".repeat(64), sessionGeneration: "gen-3", actionSummary: "edit tests/gateway/terminal/reconnect.test.ts", options: ["allow_once", "deny"], expiresAt: Date.now() + 60_000 };
    mockNeedsYou = [{ id: "inb_1", computerId: "alice:primary", title: "Rewrite 2 flaky tests?", approval, actor: { name: "api-tests" } }];
    mockChildren.mockImplementation(async () => ({ nodeId: "node-1", children: liveChildren }));
    renderView();
    expect(await screen.findByTestId("child-blocked")).toBeTruthy();
    expect(screen.getByText("api-tests · child of fix-ci")).toBeTruthy();
    expect(screen.getByRole("header", { name: "Rewrite 2 flaky tests?" })).toBeTruthy();
    mockNeedsYou = [];
  });
});
