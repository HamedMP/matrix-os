import { act, fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import { AppState, type AppStateStatus } from "react-native";
import * as Notifications from "expo-notifications";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { NotificationClientFrameSchema, NotificationServerFrameSchema, type NotificationServerFrame } from "@matrix-os/contracts/notifications";

import { NativeNotificationPresence } from "@/components/NativeNotificationPresence";
import * as notificationTransport from "@/lib/notifications/transport";
import { GatewayClient } from "@/lib/gateway-client";
import { installGatewayFetchMock } from "./mobile-shell-test-utils";

jest.mock("@/lib/use-notification-computer", () => ({ useNotificationComputer: () => mockComputer }));
jest.mock("@/lib/notifications/device-id", () => ({
  getNotificationDeviceId: async () => "bbbb5555_bbbbbbbb",
}));

const GATEWAY = "https://app.matrix-os.com/vm/exact";
let mockComputer = computer(GATEWAY);
const NOTIFICATION_ID = "00000000-0000-4000-8000-000000000001";
const alertFrame = NotificationServerFrameSchema.parse({
  type: "show",
  notification: {
    id: NOTIFICATION_ID, kind: "reply_finished", title: "Matrix OS", body: "Your agent finished a reply",
    target: { type: "chat", chatId: "chat_mobile_reply" }, urgency: "normal",
  },
});


const THREAD_ID = "thread_mobile_attention";
const TERMINAL_GATEWAY = `${GATEWAY}/~runtime/primary`;
const TERMINAL_REF = {
  workspaceId: "tws_00000000000000000000000000000001",
  tabId: "tt_00000000000000000000000000000001",
};
const threadAlert = NotificationServerFrameSchema.parse({
  type: "show",
  notification: {
    id: NOTIFICATION_ID, kind: "reply_finished", title: "Matrix OS", body: "Your agent finished a reply",
    target: { type: "thread", threadId: THREAD_ID }, urgency: "normal",
  },
});

function computer(url: string) {
  const client = new GatewayClient(url, "fixture-owner-token");
  return { client, url, nativeOwnerId: "user_b5", key: url };
}

type FakeSocket = WebSocket & { sent: string[] };
const setState = (state: typeof AppState.currentState) => { AppState.currentState = state; };
const previousAppState = AppState.currentState;
const bounds = { width: 390, height: 844, x: 0, y: 0 };
const initialMetrics = { frame: bounds, insets: { top: 53, bottom: 34, right: 0, left: 0 } };

function feed(socket: FakeSocket, frame: NotificationServerFrame) {
  socket.onmessage?.({ data: JSON.stringify(NotificationServerFrameSchema.parse(frame)) } as MessageEvent);
}
function last(socket: FakeSocket) {
  return NotificationClientFrameSchema.parse(JSON.parse(socket.sent.at(-1)!));
}
function ready(socket: FakeSocket) {
  Object.defineProperty(socket, "readyState", { value: WebSocket.OPEN, writable: true });
  socket.onopen?.({} as Event);
  feed(socket, { type: "ready" });
}

afterEach(() => {
  setState(previousAppState);
  jest.restoreAllMocks();
});

it("shows an actionable banner, clears on resolve and closes on background before reconnecting", async () => {
  mockComputer = computer(GATEWAY);
  setState("active");
  let appStateChange!: (state: AppStateStatus) => void;
  jest.spyOn(AppState, "addEventListener").mockImplementation((_event, callback) => {
    appStateChange = callback as typeof appStateChange;
    return { remove: jest.fn() };
  });
  const connect = jest.spyOn(notificationTransport, "openNotificationWebSocket");
  const open = jest.fn(() => true);
  const component = () => (
    <SafeAreaProvider initialMetrics={initialMetrics}><NativeNotificationPresence open={open} chatGatewayUrl={GATEWAY} /></SafeAreaProvider>
  );
  const view = render(component());
  await waitFor(() => expect(connect).toHaveBeenCalledTimes(1));
  const socket = await connect.mock.results[0].value as FakeSocket;
  await act(async () => ready(socket));
  expect(last(socket)).toMatchObject({ type: "presence", attended: true });

  act(() => feed(socket, alertFrame));
  expect(screen.getByRole("button", { name: "Matrix OS. Your agent finished a reply" })).toBeTruthy();
  expect(last(socket)).toMatchObject({ type: "presence", attended: true });
  fireEvent(screen.getByTestId("native-notification-banner"), "layout");
  expect(last(socket)).toEqual({ type: "ack", id: NOTIFICATION_ID, outcome: "displayed" });

  act(() => feed(socket, { type: "resolve", ids: [NOTIFICATION_ID] }));
  expect(screen.queryByText("Your agent finished a reply")).toBeNull();
  act(() => feed(socket, alertFrame));
  await act(async () => fireEvent.press(screen.getByRole("button", { name: "Matrix OS. Your agent finished a reply" })));
  expect(open).toHaveBeenCalledWith({ type: "chat", chatId: "chat_mobile_reply" }, GATEWAY, expect.any(Function));
  expect(last(socket)).toEqual({ type: "clicked", id: NOTIFICATION_ID });
  expect(screen.queryByText("Your agent finished a reply")).toBeNull();
  await act(async () => feed(socket, { type: "badge", count: 6 }));
  expect(Notifications.setBadgeCountAsync).toHaveBeenLastCalledWith(6);

  act(() => { setState("background"); appStateChange("background"); });
  expect(last(socket)).toMatchObject({ type: "presence", attended: false, viewingChatId: null });
  expect(socket.readyState).toBe(WebSocket.CLOSED);
  expect(connect).toHaveBeenCalledTimes(1);

  await act(async () => { setState("active"); appStateChange("active"); });
  expect(connect).toHaveBeenCalledTimes(2);
  const resumedSocket = await connect.mock.results[1].value as FakeSocket;
  await act(async () => ready(resumedSocket));

  const newComputer = computer("https://app.matrix-os.com/vm/new-computer?runtime=preview-1");
  mockComputer = newComputer;
  const lateMessage = resumedSocket.onmessage!;
  view.rerender(component());
  await waitFor(() => expect(connect).toHaveBeenLastCalledWith(newComputer.client, newComputer.url, expect.any(AbortSignal)));
  act(() => lateMessage.call(resumedSocket, { data: JSON.stringify(alertFrame) } as MessageEvent));
  expect(resumedSocket.readyState).toBe(WebSocket.CLOSED);
  expect(screen.queryByText("Your agent finished a reply")).toBeNull();
});

it.each(["before the alert", "before native layout"] as const)(
  "declines a chat banner when another computer becomes the active Chat runtime %s",
  async (change) => {
    mockComputer = computer(GATEWAY);
    setState("active");
    const connect = jest.spyOn(notificationTransport, "openNotificationWebSocket");
    const open = jest.fn(() => true);
    const component = (chatGatewayUrl: string) => (
      <SafeAreaProvider initialMetrics={initialMetrics}>
        <NativeNotificationPresence open={open} chatGatewayUrl={chatGatewayUrl} />
      </SafeAreaProvider>
    );
    const otherGateway = "https://app.matrix-os.com/vm/other?runtime=preview-1";
    const view = render(component(change === "before the alert" ? otherGateway : GATEWAY));
    await waitFor(() => expect(connect).toHaveBeenCalledTimes(1));
    const socket = await connect.mock.results[0].value as FakeSocket;
    await act(async () => ready(socket));

    act(() => feed(socket, alertFrame));
    if (change === "before native layout") {
      expect(screen.getByTestId("native-notification-banner")).toBeTruthy();
      view.rerender(component(otherGateway));
    }
    expect(screen.queryByTestId("native-notification-banner")).toBeNull();
    expect(last(socket)).toEqual({ type: "ack", id: NOTIFICATION_ID, outcome: "unavailable" });
    expect(connect).toHaveBeenCalledTimes(1);
    expect(open).not.toHaveBeenCalled();
  },
);

it.each([
  ["lets routing fall back for an unlisted tab", false, null, false],
  ["opens the exact listed tab", true, null, false],
  ["keeps the already visible terminal quiet", true, GATEWAY, true],
  ["keeps the banner for a tab open on another computer", true, `${GATEWAY}?runtime=preview-1`, false],
])("%s", async (_scenario, listed, visibleGateway, inline) => {
  mockComputer = computer(GATEWAY);
  setState("active");
  const routes = (base: string) => ({
    [`${base}/api/coding-agents/threads/${THREAD_ID}`]: { thread: { terminalRef: TERMINAL_REF } },
    [`${base}/api/terminal/workspaces`]: {
      workspaces: listed ? [{
        id: TERMINAL_REF.workspaceId,
        tabs: [{ id: TERMINAL_REF.tabId, name: "Agent thread", status: "running", revision: 1 }],
      }] : [],
    },
  });
  const fetch = installGatewayFetchMock({ ...routes(GATEWAY), ...routes(TERMINAL_GATEWAY) });
  const connect = jest.spyOn(notificationTransport, "openNotificationWebSocket");
  const open = jest.fn(() => true);
  render(
    <SafeAreaProvider initialMetrics={initialMetrics}>
      <NativeNotificationPresence {...{
        open,
        chatGatewayUrl: null,
        visibleTerminal: visibleGateway ? {
          ownerId: mockComputer.nativeOwnerId,
          gatewayUrl: visibleGateway,
          session: `${TERMINAL_REF.workspaceId}:${TERMINAL_REF.tabId}`,
        } : null,
      }} />
    </SafeAreaProvider>,
  );
  await waitFor(() => expect(connect).toHaveBeenCalledTimes(1));
  const socket = await connect.mock.results[0].value as FakeSocket;
  await act(async () => ready(socket));
  await act(async () => feed(socket, threadAlert));

  expect(fetch.mock.calls.map(([url]) => url)).toEqual([
    `${TERMINAL_GATEWAY}/api/coding-agents/threads/${THREAD_ID}`,
    `${TERMINAL_GATEWAY}/api/terminal/workspaces`,
  ]);
  if (!listed) {
    expect(screen.queryByText("Your agent finished a reply")).toBeNull();
    expect(last(socket)).toEqual({ type: "ack", id: NOTIFICATION_ID, outcome: "unavailable" });
    return;
  }
  if (inline) {
    expect(screen.queryByText("Your agent finished a reply")).toBeNull();
    expect(last(socket)).toEqual({ type: "ack", id: NOTIFICATION_ID, outcome: "inline" });
    return;
  }
  expect(last(socket)).toMatchObject({ type: "presence" });
  fireEvent(screen.getByTestId("native-notification-banner"), "layout");
  expect(last(socket)).toEqual({ type: "ack", id: NOTIFICATION_ID, outcome: "displayed" });
  await act(async () => fireEvent.press(screen.getByRole("button", { name: "Matrix OS. Your agent finished a reply" })));
  expect(open).toHaveBeenCalledWith(
    { type: "terminal", session: `${TERMINAL_REF.workspaceId}:${TERMINAL_REF.tabId}` },
    GATEWAY, expect.any(Function),
  );
  expect(last(socket)).toEqual({ type: "clicked", id: NOTIFICATION_ID });
  expect(fetch).toHaveBeenCalledTimes(2);
});
