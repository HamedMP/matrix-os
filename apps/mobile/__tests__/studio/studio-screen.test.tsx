import { act, cleanup, fireEvent, render, screen } from "@testing-library/react-native";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { SafeAreaInsetsContext } from "react-native-safe-area-context";

import { StudioScreen } from "../../components/studio/StudioScreen";
import { studioTotals, type StudioComputer, type SummaryState } from "../../lib/studio/model";
import type { StudioComputersState } from "../../lib/studio/use-studio-computers";

jest.mock("@clerk/clerk-expo", () => ({ useAuth: () => ({ userId: "user_1" }) }));
const mockPush = jest.fn();
const mockSetParams = jest.fn();
const mockParams: { selectComputer?: string } = {};
const mockRouter = { push: mockPush, setParams: mockSetParams };
jest.mock("expo-router", () => ({ useRouter: () => mockRouter, useLocalSearchParams: () => mockParams }));
const mockCreate = jest.fn(async () => "main:t9");
const mockRename = jest.fn(async () => undefined);
jest.mock("../../lib/client", () => ({
  useMobileClient: () => ({ computer: () => ({ terminals: { create: mockCreate }, sessions: { rename: mockRename } }) }),
}));
jest.mock("@react-native-async-storage/async-storage", () => ({
  getItem: jest.fn(async () => null),
  setItem: jest.fn(async () => undefined),
}));
let mockPhoneOffline = false;
jest.mock("../../lib/use-phone-offline", () => ({ usePhoneOffline: () => mockPhoneOffline }));

const main: StudioComputer = { id: "alice:primary", handle: "alice", slot: "primary", label: "Main Computer", kind: "customer", availability: "available", baseUrl: "https://app.matrix-os.com/vm/alice" };
const mac: StudioComputer = { id: "alice:mac", handle: "alice", slot: "mac", label: "This computer", kind: "owned", availability: "available", baseUrl: "https://app.matrix-os.com/vm/alice?runtime=mac" };
const build: StudioComputer = { id: "alice:build", handle: "alice", slot: "build", label: "build-server", kind: "owned", availability: "unavailable", baseUrl: "https://app.matrix-os.com/vm/alice?runtime=build" };

function data(over: Partial<StudioComputersState> = {}): StudioComputersState {
  const states: Record<string, SummaryState> = over.states ?? {
    [main.id]: { kind: "ok", summary: { computerId: main.id, running: 7, needsYou: 1, sessions: [], asOf: Date.now() } },
    [mac.id]: { kind: "error" },
  };
  return {
    computers: [main, mac, build],
    states,
    totals: studioTotals(Object.values(states).slice(0, 2)),
    loading: false,
    failed: false,
    refresh: jest.fn(async () => undefined),
    ...over,
  };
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

describe("Studio screen (M2.1, M2.3)", () => {
  afterEach(() => {
    cleanup();
    delete mockParams.selectComputer;
    mockSetParams.mockClear();
  });

  it("shows All computers first, then each computer in inventory order", async () => {
    renderScreen(data());
    await act(async () => undefined);
    const cards = screen.getAllByRole("button").filter((node) => String(node.props.testID ?? "").startsWith("computer-card-"));
    expect(cards.map((card) => card.props.testID)).toEqual([
      "computer-card-all", "computer-card-alice:primary", "computer-card-alice:mac", "computer-card-alice:build",
    ]);
    expect(screen.getByTestId("m-nav-subtitle")).toBeTruthy();
    expect(screen.getByText("7 running · 1 needs you · 1 computer not answering")).toBeTruthy();
    expect(screen.getByText("Offline")).toBeTruthy();
  });

  it("puts an error banner on the failing computer only", async () => {
    const value = data();
    renderScreen(value);
    await act(async () => undefined);
    expect(screen.getByTestId("studio-section-error-alice:mac")).toBeTruthy();
    expect(screen.getByText("Couldn't load This computer")).toBeTruthy();
    expect(screen.queryByTestId("studio-section-error-alice:primary")).toBeNull();
    expect(screen.queryByTestId("studio-error")).toBeNull();
    fireEvent.press(screen.getAllByRole("button", { name: "Retry" })[0]!);
    expect(value.refresh).toHaveBeenCalled();
  });

  it("filters to one computer when its card is pressed and remembers it", async () => {
    const AsyncStorage = jest.requireMock("@react-native-async-storage/async-storage");
    renderScreen(data());
    await act(async () => undefined);
    fireEvent.press(screen.getByTestId("computer-card-alice:primary"));
    expect(screen.getByTestId("computer-card-alice:primary").props.accessibilityState).toEqual({ selected: true });
    expect(screen.queryByTestId("studio-section-error-alice:mac")).toBeNull();
    expect(AsyncStorage.setItem).toHaveBeenCalledWith("matrix.studio.selection.user_1", "alice:primary");
  });

  it("keeps the computer requested by Settings when a saved selection loads late", async () => {
    const AsyncStorage = jest.requireMock("@react-native-async-storage/async-storage");
    let finishRead!: (value: string) => void;
    AsyncStorage.getItem.mockImplementationOnce(() => new Promise<string>((resolve) => { finishRead = resolve; }));
    mockParams.selectComputer = mac.id;

    renderScreen(data());
    await act(async () => { finishRead(main.id); });
    expect(screen.getByTestId(`computer-card-${mac.id}`).props.accessibilityState).toEqual({ selected: true });
    expect(AsyncStorage.setItem).toHaveBeenCalledWith("matrix.studio.selection.user_1", mac.id);
    expect(mockSetParams).toHaveBeenCalledWith({ selectComputer: undefined });
  });

  it("shows no skeleton before 150 ms and one after", () => {
    jest.useFakeTimers();
    try {
      renderScreen(data({ loading: true, computers: [], states: {} }));
      expect(screen.queryByTestId("studio-skeleton")).toBeNull();
      expect(screen.queryByTestId("studio-empty")).toBeNull();
      act(() => jest.advanceTimersByTime(160));
      expect(screen.getByTestId("studio-skeleton")).toBeTruthy();
      expect(screen.queryByTestId("studio-empty")).toBeNull();
    } finally {
      jest.useRealTimers();
    }
  });

  it("says when there are no computers instead of claiming nothing runs", async () => {
    renderScreen(data({ computers: [], states: {}, totals: studioTotals([]) }));
    await act(async () => undefined);
    expect(screen.getByTestId("studio-empty")).toBeTruthy();
    expect(screen.queryByText("Nothing running")).toBeNull();
  });

  it("M2.12: with the phone offline, keeps the last known rows, says how old they are, and holds approvals", async () => {
    mockPhoneOffline = true;
    try {
      const asOf = Date.now() - 2 * 60_000;
      const sessions = [
        { id: "w:t1", computerId: main.id, kind: "terminal" as const, name: "fix-ci", agent: "claude", project: "matrix-os", status: "working" as const },
        { id: "w:t2", computerId: main.id, kind: "terminal" as const, name: "ux-pass", agent: "codex", status: "needs_you" as const },
      ];
      const states: Record<string, SummaryState> = { [main.id]: { kind: "ok", summary: { computerId: main.id, running: 1, needsYou: 1, sessions, asOf } } };
      const value = data({ states, computers: [main] });
      renderScreen(value);
      await act(async () => undefined);
      expect(screen.getByText("Offline · last update 2 min ago")).toBeTruthy();
      expect(screen.getByText("You're offline · showing last known state")).toBeTruthy();
      expect(screen.getByText("Approve when you're back online")).toBeTruthy();
      expect(screen.getByText(/status from 2 min ago/)).toBeTruthy();
      fireEvent.press(screen.getByRole("button", { name: "Retry" }));
      expect(value.refresh).toHaveBeenCalled();
    } finally {
      mockPhoneOffline = false;
    }
  });

  it("M1.5: offers your own computer through matrix-node, never a cloud computer, and opens pairing", async () => {
    mockPush.mockClear();
    renderScreen(data({ computers: [], states: {}, totals: studioTotals([]) }));
    await act(async () => undefined);
    expect(screen.getByRole("header", { name: "Where should agents run?" })).toBeTruthy();
    expect(screen.getByText("Use your own computer")).toBeTruthy();
    expect(screen.getByText("Free")).toBeTruthy();
    expect(screen.getByText("On that computer, install matrix-node and run matrix-node pair. Then scan or type its code here.")).toBeTruthy();
    expect(screen.queryByText(/cloud/i)).toBeNull();
    fireEvent.press(screen.getByRole("button", { name: "Add a computer" }));
    expect(mockPush).toHaveBeenCalledWith("/(studio)/(tabs)/more/settings/pair");
  });

  it("shows the whole-list error with Retry when the inventory fails", async () => {
    renderScreen(data({ computers: [], states: {}, failed: true, totals: studioTotals([]) }));
    await act(async () => undefined);
    expect(screen.getByTestId("studio-error")).toBeTruthy();
    expect(screen.queryByTestId("studio-empty")).toBeNull();
  });
});
