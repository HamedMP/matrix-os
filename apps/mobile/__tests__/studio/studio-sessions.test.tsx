jest.mock("../../components/ui/Sheet", () => {
  const { View } = require("react-native");
  return { Sheet: ({ visible, children }: { visible: boolean; children: React.ReactNode }) => (visible ? <View>{children}</View> : null) };
});
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react-native";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { SafeAreaInsetsContext } from "react-native-safe-area-context";

import { StudioScreen } from "../../components/studio/StudioScreen";
import { studioTotals, type StudioComputer, type StudioSession, type SummaryState } from "../../lib/studio/model";
import type { StudioComputersState } from "../../lib/studio/use-studio-computers";

jest.mock("@clerk/clerk-expo", () => ({ useAuth: () => ({ userId: "user_1" }) }));
const mockPush = jest.fn();
jest.mock("expo-router", () => ({ useRouter: () => ({ push: mockPush }), useLocalSearchParams: () => ({}) }));
const mockCreate = jest.fn(async () => "main:t9");
const mockRename = jest.fn(async (..._args: unknown[]) => undefined);
const mockSpawn = jest.fn(async (..._args: unknown[]): Promise<unknown> => ({ node: { id: "n1", workspaceId: "matrix-os", tabId: "tt_1" }, replayed: false }));
const mockClient = { computer: () => ({ terminals: { create: mockCreate }, sessions: { rename: mockRename }, agents: { spawn: mockSpawn } }) };
jest.mock("../../lib/client", () => ({
  useMobileClient: () => mockClient,
  SessionRefusedError: class SessionRefusedError extends Error {},
  FeatureUnsupportedError: class FeatureUnsupportedError extends Error {},
}));
const mockStartDraft = jest.fn();
jest.mock("../../lib/canonical-chat-session-context", () => ({ useCanonicalChatSession: () => ({ startDraftChat: mockStartDraft }) }));
const mockStore = new Map<string, string>();
jest.mock("@react-native-async-storage/async-storage", () => ({
  getItem: jest.fn(async (key: string) => mockStore.get(key) ?? null),
  setItem: jest.fn(async (key: string, value: string) => { mockStore.set(key, value); }),
}));

const main: StudioComputer = { id: "alice:primary", handle: "alice", slot: "primary", label: "Main computer", kind: "customer", availability: "available", baseUrl: "x" };
const row = (id: string, over: Partial<StudioSession> = {}): StudioSession => ({ id, computerId: main.id, kind: "terminal", name: id, status: "idle", revision: 1, ...over });

function data(sessions: StudioSession[], over: Partial<StudioComputersState> = {}): StudioComputersState {
  const states: Record<string, SummaryState> = { [main.id]: { kind: "ok", summary: { computerId: main.id, running: 1, needsYou: 0, sessions, asOf: Date.now() } } };
  return { computers: [main], states, totals: studioTotals(Object.values(states)), loading: false, failed: false, refresh: jest.fn(async () => undefined), ...over };
}

function renderScreen(value: StudioComputersState) {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <SafeAreaInsetsContext.Provider value={{ top: 47, right: 0, bottom: 34, left: 0 }}>
        <StudioScreen data={value} />
      </SafeAreaInsetsContext.Provider>
    </QueryClientProvider>,
  );
}

describe("Studio sessions (M2.1, M2.9, M2.10, M2.11)", () => {
  beforeEach(() => {
    mockStore.clear();
    mockPush.mockClear();
  });
  afterEach(cleanup);

  it("shows each row with its status word, project and kind, needs-you first", async () => {
    renderScreen(data([row("dev"), row("fix-ci", { status: "working", agent: "claude", project: "matrix-os" }), row("ux", { status: "needs_you", agent: "codex" })]));
    await act(async () => undefined);
    const labels = screen.getAllByRole("button").filter((n) => String(n.props.testID ?? "").startsWith("session-row-")).map((n) => n.props.accessibilityLabel as string);
    expect(labels).toEqual(["ux · codex, Needs you, agent", "fix-ci · claude, Working, matrix-os · agent", "dev, Idle, shell"]);
    expect(screen.getByText("Main computer · 3")).toBeTruthy();
  });

  it("opens the session view for that computer", async () => {
    renderScreen(data([row("w:1")]));
    await act(async () => undefined);
    fireEvent.press(screen.getByTestId("session-row-alice:primary/w:1"));
    expect(mockPush).toHaveBeenCalledWith("/session/alice%3Aprimary/w%3A1");
  });

  it("archives at once, offers Undo for 5 s, and Undo brings the row back", async () => {
    jest.useFakeTimers();
    try {
      renderScreen(data([row("keep"), row("old")]));
      await act(async () => undefined);
      fireEvent(screen.getByTestId("session-row-alice:primary/old"), "accessibilityAction", { nativeEvent: { actionName: "archive" } });
      expect(screen.queryByTestId("session-row-alice:primary/old")).toBeNull();
      expect(screen.getByText("Archived old")).toBeTruthy();
      fireEvent.press(screen.getByRole("button", { name: "Undo" }));
      expect(screen.getByTestId("session-row-alice:primary/old")).toBeTruthy();
      expect(screen.queryByTestId("studio-toast")).toBeNull();
    } finally {
      jest.useRealTimers();
    }
  });

  it("pins a row to the top of its section", async () => {
    renderScreen(data([row("a"), row("b")]));
    await act(async () => undefined);
    fireEvent(screen.getByTestId("session-row-alice:primary/b"), "accessibilityAction", { nativeEvent: { actionName: "pin" } });
    const ids = screen.getAllByRole("button").map((n) => n.props.testID as string).filter((id) => id?.startsWith("session-row-"));
    expect(ids).toEqual(["session-row-alice:primary/b", "session-row-alice:primary/a"]);
  });

  it("filters by status with live counts and says when a filter has nothing", async () => {
    renderScreen(data([row("a", { status: "working" }), row("b", { status: "needs_you" }), row("c", { status: "needs_you" })]));
    await act(async () => undefined);
    expect(screen.getByText("Needs you · 2")).toBeTruthy();
    fireEvent.press(screen.getByTestId("studio-filter-done"));
    expect(screen.getByTestId("studio-section-empty-alice:primary")).toBeTruthy();
    expect(screen.queryByText("All caught up")).toBeNull();
  });

  it("starts a terminal on the chosen computer and opens it", async () => {
    const value = data([]);
    renderScreen(value);
    await act(async () => undefined);
    fireEvent.press(screen.getByRole("button", { name: "New session" }));
    fireEvent.press(screen.getByTestId("new-session-kind-terminal"));
    expect(screen.queryByLabelText("Task")).toBeNull();
    expect(screen.getByTestId("new-session-start").props.accessibilityState).toMatchObject({ disabled: false });
    fireEvent.press(screen.getByTestId("new-session-start"));
    await act(async () => undefined);
    expect(screen.queryByRole("alert")?.props.children).toBeUndefined();
    expect(mockCreate).toHaveBeenCalled();
    expect(value.refresh).toHaveBeenCalled();
    expect(mockPush).toHaveBeenCalledWith("/session/alice%3Aprimary/main%3At9");
  });

  it("shows the M2.11 sheet: Agent, Terminal or Chat, where, which agent, and Start on the computer (Figma 3216:2170)", async () => {
    renderScreen(data([]));
    await act(async () => undefined);
    fireEvent.press(screen.getByRole("button", { name: "New session" }));
    const kinds = screen.getAllByRole("radio").filter((n) => String(n.props.testID ?? "").startsWith("new-session-kind-"));
    expect(kinds.map((n) => [n.props.accessibilityLabel, n.props.accessibilityState.selected])).toEqual([["Agent", true], ["Terminal", false], ["Chat", false]]);
    expect(screen.getByText("Online")).toBeTruthy();
    const harnesses = screen.getAllByRole("radio").filter((n) => String(n.props.testID ?? "").startsWith("new-session-harness-"));
    expect(harnesses.map((n) => n.props.accessibilityLabel)).toEqual(["Claude", "Codex", "OpenCode", "Pi"]);
    expect(screen.getByRole("button", { name: "Start on Main computer" })).toBeTruthy();
  });

  it("starts an agent in a new tab with the chosen harness and task, then opens it (MB-S6)", async () => {
    mockSpawn.mockClear();
    mockPush.mockClear();
    const value = data([]);
    renderScreen(value);
    await act(async () => undefined);
    fireEvent.press(screen.getByRole("button", { name: "New session" }));
    fireEvent.press(screen.getByTestId("new-session-harness-codex"));
    fireEvent.changeText(screen.getByLabelText("Task"), "Fix the flaky reconnect test");
    await act(async () => { fireEvent.press(screen.getByTestId("new-session-start")); });
    expect(mockSpawn).toHaveBeenCalledWith(expect.objectContaining({ target: "tab", harness: "codex", task: "Fix the flaky reconnect test", background: true }));
    expect(value.refresh).toHaveBeenCalled();
    expect(mockPush).toHaveBeenCalledWith("/session/alice%3Aprimary/matrix-os%3Att_1");
  });

  it("says to update Matrix when the computer cannot start agents, and keeps the task", async () => {
    mockSpawn.mockImplementationOnce(async () => { const { FeatureUnsupportedError } = jest.requireMock("../../lib/client") as { FeatureUnsupportedError: new (message: string) => Error }; throw new FeatureUnsupportedError("unsupported"); });
    renderScreen(data([]));
    await act(async () => undefined);
    fireEvent.press(screen.getByRole("button", { name: "New session" }));
    fireEvent.changeText(screen.getByLabelText("Task"), "Write the release notes");
    await act(async () => { fireEvent.press(screen.getByTestId("new-session-start")); });
    expect(screen.getByRole("alert").props.children).toBe("Update Matrix on Main computer to start agents from the phone.");
    expect(screen.getByLabelText("Task").props.value).toBe("Write the release notes");
  });

  it("mounts a bounded window of a 10k-row computer", async () => {
    const many = Array.from({ length: 10_000 }, (_, i) => row(`s${i}`));
    renderScreen(data(many));
    await act(async () => undefined);
    const mounted = screen.getAllByRole("button").filter((n) => String(n.props.testID ?? "").startsWith("session-row-"));
    expect(mounted.length).toBeLessThanOrEqual(50);
    expect(mounted.length).toBeGreaterThan(0);
  });

  it("counts only visible rows: archiving the only Working session leaves no Working count (Greptile #4131)", async () => {
    renderScreen(data([row("w", { status: "working" }), row("i")]));
    await act(async () => undefined);
    expect(screen.getByText("Working · 1")).toBeTruthy();
    fireEvent(screen.getByTestId("session-row-alice:primary/w"), "accessibilityAction", { nativeEvent: { actionName: "archive" } });
    expect(screen.queryByText("Working · 1")).toBeNull();
    expect(screen.getByText("Working")).toBeTruthy();
  });

  it("starts a fresh Chat draft instead of reopening the selected conversation (Greptile #4131)", async () => {
    mockStartDraft.mockClear();
    renderScreen(data([]));
    await act(async () => undefined);
    fireEvent.press(screen.getByRole("button", { name: "New session" }));
    fireEvent.press(screen.getByTestId("new-session-kind-chat"));
    fireEvent.press(screen.getByTestId("new-session-start"));
    expect(mockStartDraft).toHaveBeenCalledTimes(1);
    expect(mockPush).toHaveBeenCalledWith("/(drawer)");
  });

  it("does not start on a picked computer that went away (Greptile #4131)", async () => {
    const other: StudioComputer = { ...main, id: "alice:mac", slot: "mac", label: "Mac" };
    const both = data([], { computers: [main, other] });
    const view = renderScreen(both);
    await act(async () => undefined);
    fireEvent.press(screen.getByRole("button", { name: "New session" }));
    fireEvent.press(screen.getByTestId("new-session-computer-alice:mac"));
    view.rerender(
      <QueryClientProvider client={new QueryClient()}>
        <SafeAreaInsetsContext.Provider value={{ top: 47, right: 0, bottom: 34, left: 0 }}>
          <StudioScreen data={data([], { computers: [main, { ...other, availability: "offline" as StudioComputer["availability"] }] })} />
        </SafeAreaInsetsContext.Provider>
      </QueryClientProvider>,
    );
    expect(screen.getByTestId("new-session-computer-alice:primary").props.accessibilityState).toMatchObject({ selected: true });
  });

  it("queues a rename made while the computer is offline and sends it when it is back (Greptile #4131)", async () => {
    mockRename.mockClear();
    mockRename.mockImplementationOnce(async () => { throw new Error("offline"); });
    const offline = data([row("dev")], { connection: { [main.id]: "offline" } } as Partial<StudioComputersState>);
    const view = renderScreen(offline);
    await act(async () => undefined);
    fireEvent(screen.getByTestId("session-row-alice:primary/dev"), "accessibilityAction", { nativeEvent: { actionName: "rename" } });
    fireEvent.changeText(screen.getByLabelText("Session name"), "build");
    const confirm = screen.getAllByRole("button", { name: "Rename" }).at(-1)!;
    await act(async () => { fireEvent.press(confirm); });
    await act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
    expect(screen.getByText("Saved on this phone. It renames when Main computer is back.")).toBeTruthy();
    expect(mockStore.get("matrix.studio.offline-queue.user_1")).toContain("build");
    view.rerender(
      <QueryClientProvider client={new QueryClient()}>
        <SafeAreaInsetsContext.Provider value={{ top: 47, right: 0, bottom: 34, left: 0 }}>
          <StudioScreen data={data([row("dev")], { connection: { [main.id]: "connected" } } as Partial<StudioComputersState>)} />
        </SafeAreaInsetsContext.Provider>
      </QueryClientProvider>,
    );
    await act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
    expect(mockRename).toHaveBeenLastCalledWith(expect.objectContaining({ id: "dev", revision: 1 }), "build");
    expect(JSON.parse(mockStore.get("matrix.studio.offline-queue.user_1") ?? "[]")).toEqual([]);
  });

  it("says the rename failed when the phone cannot save it for later (Codex run 4 P1-6)", async () => {
    mockRename.mockClear();
    mockRename.mockImplementationOnce(async () => { throw new Error("offline"); });
    const storage = jest.requireMock("@react-native-async-storage/async-storage");
    storage.setItem.mockImplementationOnce(async () => { throw new Error("disk full"); });
    renderScreen(data([row("dev")], { connection: { [main.id]: "offline" } } as Partial<StudioComputersState>));
    await act(async () => undefined);
    fireEvent(screen.getByTestId("session-row-alice:primary/dev"), "accessibilityAction", { nativeEvent: { actionName: "rename" } });
    fireEvent.changeText(screen.getByLabelText("Session name"), "build");
    await act(async () => { fireEvent.press(screen.getAllByRole("button", { name: "Rename" }).at(-1)!); });
    await act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
    expect(screen.getByText("Couldn't rename dev. Pull to refresh and try again.")).toBeTruthy();
    expect(screen.queryByText(/Saved on this phone/)).toBeNull();
    expect(screen.queryByText("build")).toBeNull();
  });

  it("keeps Show more under the offline banner for a computer with many cached rows (Greptile #4131)", async () => {
    const { SessionSectionFooter } = require("../../components/studio/SessionList");
    const onShowMore = jest.fn();
    render(<SessionSectionFooter section={{ key: main.id, title: "Main computer · 60", computerId: main.id, state: "offline", data: [row("s0")], hiddenCount: 10 }} onRetry={jest.fn()} onShowMore={onShowMore} />);
    expect(screen.getByTestId("studio-section-offline-alice:primary")).toBeTruthy();
    fireEvent.press(screen.getByRole("button", { name: "Show 10 more" }));
    expect(onShowMore).toHaveBeenCalledWith(main.id);
  });

  it("never queues a refused name, even offline (Greptile #4131)", async () => {
    const { SessionRefusedError } = jest.requireMock("../../lib/client");
    mockRename.mockClear();
    mockRename.mockImplementationOnce(async () => { throw new SessionRefusedError(); });
    renderScreen(data([row("dev")], { connection: { [main.id]: "offline" } } as Partial<StudioComputersState>));
    await act(async () => undefined);
    fireEvent(screen.getByTestId("session-row-alice:primary/dev"), "accessibilityAction", { nativeEvent: { actionName: "rename" } });
    fireEvent.changeText(screen.getByLabelText("Session name"), "sk-build");
    await act(async () => { fireEvent.press(screen.getAllByRole("button", { name: "Rename" }).at(-1)!); });
    await act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
    expect(screen.getByText("Couldn't rename dev. Pull to refresh and try again.")).toBeTruthy();
    expect(JSON.parse(mockStore.get("matrix.studio.offline-queue.user_1") ?? "[]")).toEqual([]);
  });
});

describe("Studio matches M2.1 on Native (Figma 3215:294, parity with Web Mobile)", () => {
  beforeEach(() => mockStore.clear());
  afterEach(cleanup);

  it("a running row shows how long ago it changed, and words only where they matter", async () => {
    renderScreen(data([
      row("fix-ci", { status: "working", lastActivityAt: Date.now() - 2 * 60_000 - 5_000 }),
      row("ux", { status: "needs_you" }),
    ]));
    await act(async () => undefined);
    expect(screen.getByText("2m")).toBeTruthy();
    expect(screen.getByText("Needs you")).toBeTruthy();
    expect(screen.queryByText("Working")).toBeNull();
  });

  it("search narrows rows by name, agent or project, and closing it shows them all", async () => {
    renderScreen(data([row("fix-ci", { agent: "claude" }), row("dev server", { project: "site" })]));
    await act(async () => undefined);
    fireEvent.press(screen.getByRole("button", { name: "Search sessions" }));
    fireEvent.changeText(screen.getByLabelText("Search sessions"), "SITE");
    expect(screen.queryByText("fix-ci · claude")).toBeNull();
    expect(screen.getByText("dev server")).toBeTruthy();
    fireEvent.press(screen.getByRole("button", { name: "Close search" }));
    expect(screen.getByText("fix-ci · claude")).toBeTruthy();
  });
});
