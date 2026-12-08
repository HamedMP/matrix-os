import { act, cleanup, fireEvent, render, screen } from "@testing-library/react-native";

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
const mockClient = { computer: () => ({ terminals: { connect: mockConnect } }) };
jest.mock("../../lib/client", () => ({ useMobileClient: () => mockClient }));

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

function renderView(onRestart: (() => Promise<string | null>) | null = async () => "next", status: "working" | "done" = "working") {
  return render(
    <SessionView
      computerId="alice:primary"
      computerLabel="Main computer"
      sessionId={REF}
      session={{ id: REF, computerId: "alice:primary", kind: "terminal", name: "fix-ci", agent: "claude", status }}
      siblings={[]}
      onRestart={onRestart ?? undefined}
    />,
  );
}

describe("Session view (M3.1, M3.2, M3.11, M3.12)", () => {
  beforeEach(() => {
    sockets.length = 0;
    mockConnect.mockClear();
  });
  afterEach(cleanup);

  it("opens a completed terminal from Studio as ended without retrying its socket", () => {
    renderView(null, "done");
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
    expect(screen.getByText("Take control")).toBeTruthy();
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
      expect(screen.getByText("Take control")).toBeTruthy();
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
      expect(screen.getByText("Take control")).toBeTruthy();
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

  it("shows Restart unavailable when launch details cannot be replayed", async () => {
    renderView(null);
    await act(async () => undefined);
    await attach("observer");
    await act(async () => { last().options.onMessage({ type: "exit", exitCode: 2 }); });

    expect(screen.getByText("Restart unavailable")).toBeTruthy();
    expect(screen.queryByTestId("session-restart")).toBeNull();
  });
});

describe("the keyboard on Android (Greptile #4132)", () => {
  afterEach(cleanup);

  it("pads the session above the keyboard on both platforms, so the prompt and key bar stay visible", async () => {
    const { Platform } = jest.requireActual("react-native");
    const original = Platform.OS;
    Object.defineProperty(Platform, "OS", { configurable: true, get: () => "android" });
    try {
      renderView();
      await act(async () => undefined);
      const { KeyboardAvoidingView } = jest.requireMock("react-native-keyboard-controller");
      const avoiding = screen.UNSAFE_getAllByType(KeyboardAvoidingView);
      expect(avoiding.length).toBeGreaterThan(0);
      expect(avoiding[0]!.props.behavior).toBe("padding");
    } finally {
      Object.defineProperty(Platform, "OS", { configurable: true, get: () => original });
    }
  });
});

describe("an ended session stays put (Greptile #4132)", () => {
  beforeEach(() => {
    sockets.length = 0;
    mockConnect.mockClear();
  });
  afterEach(cleanup);

  it("does not reconnect after the terminal exits; only Restart starts again", async () => {
    renderView();
    await act(async () => undefined);
    await attach("observer");
    await takeControl();
    const attempts = mockConnect.mock.calls.length;
    await act(async () => { last().options.onMessage({ type: "exit", exitCode: 0 }); });
    await act(async () => undefined);
    expect(mockConnect.mock.calls.length).toBe(attempts);
  });
});

describe("a backgrounded session lets go of the computer (Codex run 3 P1-4)", () => {
  beforeEach(() => {
    sockets.length = 0;
    mockConnect.mockClear();
  });
  afterEach(() => {
    cleanup();
    jest.restoreAllMocks();
  });

  it("closes the socket when the app goes to the background and reattaches watching when it comes back", async () => {
    const { AppState } = jest.requireActual("react-native");
    const listeners: Array<(state: string) => void> = [];
    jest.spyOn(AppState, "addEventListener").mockImplementation(((_type: string, listener: (state: string) => void) => {
      listeners.push(listener);
      return { remove: () => { listeners.splice(listeners.indexOf(listener), 1); } };
    }) as never);
    renderView();
    await act(async () => undefined);
    await attach("observer");
    await takeControl();
    expect(last().options.ownership).toBe("exclusive");
    const writer = last();
    await act(async () => { for (const listener of [...listeners]) listener("background"); });
    expect(writer.open).toBe(false);
    const attempts = mockConnect.mock.calls.length;
    // Still in the background: no new socket.
    await act(async () => undefined);
    expect(mockConnect.mock.calls.length).toBe(attempts);
    await act(async () => { for (const listener of [...listeners]) listener("active"); });
    expect(mockConnect.mock.calls.length).toBe(attempts + 1);
    expect(last().options.ownership).toBe("observe");
    await attach("observer");
    expect(screen.getByTestId("session-take-control")).toBeTruthy();
  });

  it("keeps the socket through a brief inactive state (the app switcher, a system sheet)", async () => {
    const { AppState } = jest.requireActual("react-native");
    const listeners: Array<(state: string) => void> = [];
    jest.spyOn(AppState, "addEventListener").mockImplementation(((_type: string, listener: (state: string) => void) => {
      listeners.push(listener);
      return { remove: () => undefined };
    }) as never);
    renderView();
    await act(async () => undefined);
    await attach("observer");
    await act(async () => { for (const listener of [...listeners]) listener("inactive"); });
    expect(last().open).toBe(true);
    expect(mockConnect).toHaveBeenCalledTimes(1);
  });
});

describe("a session screen that loses focus lets go too (Greptile #4132)", () => {
  beforeEach(() => {
    sockets.length = 0;
    mockConnect.mockClear();
  });
  afterEach(cleanup);

  it("closes the socket while another screen covers it and reattaches watching on return", async () => {
    const view = (active: boolean) => (
      <SessionView
        computerId="alice:primary"
        computerLabel="Main computer"
        sessionId={REF}
        session={{ id: REF, computerId: "alice:primary", kind: "terminal", name: "fix-ci", agent: "claude", status: "working" }}
        siblings={[]}
        onRestart={async () => "next"}
        active={active}
      />
    );
    const { rerender } = render(view(true));
    await act(async () => undefined);
    await attach("observer");
    await takeControl();
    const writer = last();
    rerender(view(false));
    await act(async () => undefined);
    expect(writer.open).toBe(false);
    const attempts = mockConnect.mock.calls.length;
    rerender(view(true));
    await act(async () => undefined);
    expect(mockConnect.mock.calls.length).toBe(attempts + 1);
    expect(last().options.ownership).toBe("observe");
  });
});
