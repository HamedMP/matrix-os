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
const mockClient = { computer: () => ({ terminals: { connect: mockConnect }, agents: { nodes: { forSession: mockChildren, send: mockSend }, spawn: mockSpawn } }) };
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

function renderView() {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <SessionView
      computerId="alice:primary"
      computerLabel="Main computer"
      sessionId={REF}
      session={{ id: REF, computerId: "alice:primary", kind: "terminal", name: "fix-ci", agent: "claude", status: "working" }}
      siblings={[]}
      onRestart={async () => "next"}
      computers={[{ id: "alice:primary", label: "Main computer", online: true }, { id: "alice:mac", label: "This Mac", online: true }]}
    />
    </QueryClientProvider>,
  );
}

describe("Session view (M3.1, M3.2, M3.11, M3.12)", () => {
  beforeEach(() => {
    sockets.length = 0;
    mockConnect.mockClear();
    mockReplace.mockClear();
  });
  afterEach(cleanup);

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

  it("holds keys while reconnecting, shows the banner only after 800 ms, and replays them in order once", async () => {
    renderView();
    await act(async () => undefined);
    await attach("observer");
    fireEvent.press(screen.getByTestId("session-take-control"));
    await act(async () => undefined);
    await attach("writer");
    jest.useFakeTimers();
    try {
      const socket = last();
      socket.open = false;
      await act(async () => { socket.options.onStatus?.("closed"); });
      fireEvent.press(screen.getByTestId("key-up"));
      fireEvent.press(screen.getByTestId("key-escape"));
      expect(screen.queryByTestId("session-reconnecting")).toBeNull();
      act(() => { jest.advanceTimersByTime(801); });
      expect(screen.getByTestId("session-reconnecting")).toBeTruthy();
      socket.open = true;
      await attach("writer");
      expect(socket.sent).toEqual(["\x1b[A", "\x1b"]);
      await act(async () => undefined);
      expect(socket.sent).toEqual(["\x1b[A", "\x1b"]);
    } finally {
      jest.useRealTimers();
    }
  });

  it("comes back watching after an outage longer than 5 s: no writer lease asked for, held keys dropped and reported (Codex P0-3)", async () => {
    renderView();
    await act(async () => undefined);
    await attach("observer");
    await takeControl();
    jest.useFakeTimers();
    try {
      await drop();
      fireEvent.press(screen.getByTestId("key-up"));
      act(() => { jest.advanceTimersByTime(5_100); });
      await act(async () => undefined);
      expect(screen.getByText("1 keystroke was not sent")).toBeTruthy();
      // The reconnect stops asking for the writer lease, so it cannot take control back from another device.
      expect(mockConnect).toHaveBeenCalledTimes(3);
      expect(last().options.ownership).toBe("observe");
      expect(screen.queryByTestId("session-key-bar")).toBeNull();
      await reattach();
      expect(allSent()).toEqual([]);
      expect(screen.getByText("Main computer · Watching")).toBeTruthy();
      expect(screen.getByText("Take control")).toBeTruthy();
      expect(screen.getByText("1 keystroke was not sent")).toBeTruthy();
      expect(screen.queryByTestId("session-lease-revoked")).toBeNull();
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

  it("a short outage after a long one still holds and sends its keys (Greptile #4132)", async () => {
    renderView();
    await act(async () => undefined);
    await attach("observer");
    await takeControl();
    jest.useFakeTimers();
    try {
      await drop();
      fireEvent.press(screen.getByTestId("key-up"));
      act(() => { jest.advanceTimersByTime(5_100); });
      await act(async () => undefined);
      // The long outage comes back watching; the user takes control again, then a short outage.
      await reattach();
      await takeControl();
      await act(async () => undefined);
      await drop();
      fireEvent.press(screen.getByTestId("key-escape"));
      await reattach();
      await act(async () => undefined);
      expect(allSent()).toEqual(["\x1b"]);
    } finally {
      jest.useRealTimers();
    }
  });

  it("replays keys held through a short outage when the new lease follows the one this device held (Codex P0-3)", async () => {
    renderView();
    await act(async () => undefined);
    await attach("observer");
    await takeControl(3);
    await drop();
    fireEvent.press(screen.getByTestId("key-up"));
    last().open = true;
    await attach("writer", 4);
    await act(async () => undefined);
    expect(allSent()).toEqual(["\x1b[A"]);
    expect(screen.getByTestId("session-key-bar")).toBeTruthy();
  });

  it("replays them too when the computer started its lease count over because nobody else was attached (Codex P0-3)", async () => {
    renderView();
    await act(async () => undefined);
    await attach("observer");
    await takeControl(3);
    await drop();
    fireEvent.press(screen.getByTestId("key-up"));
    last().open = true;
    await attach("writer", 1);
    await act(async () => undefined);
    expect(allSent()).toEqual(["\x1b[A"]);
  });

  it("gives control up and drops held keys when the lease epoch shows another device claimed it meanwhile (Codex P0-3)", async () => {
    renderView();
    await act(async () => undefined);
    await attach("observer");
    await takeControl(3);
    await drop();
    fireEvent.press(screen.getByTestId("key-up"));
    last().open = true;
    // 3 -> 5: another device claimed the lease (4) before this reconnect claimed it back.
    await attach("writer", 5);
    await act(async () => undefined);
    expect(allSent()).toEqual([]);
    expect(screen.getByText("1 keystroke was not sent")).toBeTruthy();
    expect(screen.getByTestId("session-lease-revoked")).toBeTruthy();
    expect(screen.queryByTestId("session-key-bar")).toBeNull();
    // It lets go of the lease it took back, and writes again only when the user asks.
    expect(mockConnect).toHaveBeenCalledTimes(3);
    expect(last().options.ownership).toBe("observe");
    await reattach();
    fireEvent.press(screen.getByText("Resume here"));
    await act(async () => undefined);
    await attach("writer", 6);
    await act(async () => undefined);
    expect(allSent()).toEqual([]);
  });

  it("never replays keys held across losing control to another device (Greptile #4132)", async () => {
    renderView();
    await act(async () => undefined);
    await attach("observer");
    fireEvent.press(screen.getByTestId("session-take-control"));
    await act(async () => undefined);
    await attach("writer");
    const socket = last();
    socket.open = false;
    await act(async () => { socket.options.onStatus?.("closed"); });
    fireEvent.press(screen.getByTestId("key-up"));
    socket.open = true;
    // The reconnect comes back as an observer: another device holds the lease now.
    await attach("observer");
    expect(screen.getByText("1 keystroke was not sent")).toBeTruthy();
    fireEvent.press(screen.getByText("Resume here"));
    await act(async () => undefined);
    await attach("writer");
    await act(async () => undefined);
    expect(last().sent).toEqual([]);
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

  it("shows children, steers without stopping the run, and spawns in the background", async () => {
    mockChildren.mockImplementation(async () => ({ nodeId: "node-1", children: [
      { id: "c1", name: "lint", status: "needs_you", where: { label: "Main computer" }, sessionRef: `tws_${"c".repeat(32)}:tt_${"d".repeat(32)}`, startedAt: 1 },
      { id: "c2", name: "docs", status: "done", where: { label: "This Mac" }, startedAt: 2 },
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
});
