import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { AppState } from "react-native";
import { EMPTY_TERMINAL_EVENTS_STATE, reduceTerminalEvents } from "@matrix-os/ui/terminal-agents";

import { InboxScreen } from "../../components/inbox/InboxScreen";
import { InboxProvider, useInboxContext } from "../../lib/inbox/inbox-context";

const mockList = jest.fn();
const mockComputer = jest.fn();
const mockPush = jest.fn();
jest.mock("@clerk/clerk-expo", () => ({ useAuth: () => ({ userId: "owner" }) }));
jest.mock("expo-router", () => ({ useRouter: () => ({ push: mockPush }) }));
const mockClient = { computers: { list: mockList }, computer: mockComputer };
jest.mock("../../lib/client", () => ({
  ...jest.requireActual("../../lib/client"),
  useMobileClient: () => mockClient,
}));

function InboxFromProvider() {
  const { inbox, computerCount, viewOf } = useInboxContext();
  return <InboxScreen inbox={inbox} computerCount={computerCount} viewOf={viewOf} />;
}

it("keeps Inbox pending during inventory lookup and retries the lookup after failure", async () => {
  let failList!: (reason: Error) => void;
  mockList.mockImplementationOnce(() => new Promise((_resolve, reject) => { failList = reject; })).mockResolvedValueOnce([]);
  const queries = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  render(<QueryClientProvider client={queries}><InboxProvider><InboxFromProvider /></InboxProvider></QueryClientProvider>);
  expect(screen.queryByText("No computers yet")).toBeNull();
  await act(async () => { failList(new Error("offline")); });
  expect(await screen.findByText("Couldn't load your computers")).toBeTruthy();
  fireEvent.press(screen.getByText("Retry"));
  expect(await screen.findByText("No computers yet")).toBeTruthy();
  expect(mockList).toHaveBeenCalledTimes(2);
});

it("opens a live terminal blocker from Needs you as a session, without approval controls", async () => {
  const ref = { workspaceId: `tws_${"1".repeat(32)}`, tabId: `tt_${"2".repeat(32)}` };
  const sessionId = `${ref.workspaceId}:${ref.tabId}`;
  const computerId = "alice:primary";
  const baseUrl = "https://app.matrix-os.com/vm/alice";
  const now = Date.now();
  const blocked = reduceTerminalEvents(EMPTY_TERMINAL_EVENTS_STATE, {
    type: "snapshot", seq: 1,
    tabs: [{ ref, name: "Investigate tests", cwd: "/workspace", state: "live", agentFacts: { observedAtMs: null, report: { app: "codex", state: "blocked", kind: "permission", atMs: now } } }],
  });
  const stop = jest.fn();
  const watch = jest.fn((_url: string, onState: (state: typeof blocked) => void) => {
    onState(blocked);
    return stop;
  });
  mockList.mockResolvedValueOnce([{ id: computerId, baseUrl, handle: "alice", slot: "primary", label: "Main", kind: "customer", availability: "available" }]);
  mockComputer.mockReturnValue({
    studio: { computerSummary: async () => ({ computerId, running: 1, needsYou: 0, asOf: now, sessions: [{ id: sessionId, computerId, name: "Investigate tests", kind: "terminal", status: "working" }] }) },
    agents: { inbox: { list: async () => ({ items: [], nextCursor: null }) } },
    terminals: { watchAgentPresence: watch },
  });
  const previousState = AppState.currentState;
  AppState.currentState = "active";
  const queries = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  try {
    const view = render(<QueryClientProvider client={queries}><InboxProvider><InboxFromProvider /></InboxProvider></QueryClientProvider>);
    expect(await screen.findByText("Investigate tests")).toBeTruthy();
    expect(watch).toHaveBeenCalledTimes(1);
    expect(watch).toHaveBeenCalledWith(baseUrl, expect.any(Function));
    expect(screen.queryByText("Allow")).toBeNull();
    fireEvent.press(screen.getByText("Open"));
    expect(mockPush).toHaveBeenCalledWith(`/session/${encodeURIComponent(computerId)}/${encodeURIComponent(sessionId)}`);
    view.unmount();
    expect(stop).toHaveBeenCalledTimes(1);
  } finally {
    AppState.currentState = previousState;
  }
});
