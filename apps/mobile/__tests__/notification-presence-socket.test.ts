import {
  NOTIFICATION_HEARTBEAT_MS, NotificationClientFrameSchema, NotificationServerFrameSchema,
  type NotificationClientFrame, type NotificationServerFrame, type NotificationView,
} from "@matrix-os/contracts/notifications";

import { NotificationPresenceSocket } from "@/lib/notifications/presence-socket";

const notification: NotificationView = {
  id: "00000000-0000-4000-8000-000000000001",
  kind: "reply_finished",
  title: "Matrix OS",
  body: "Your agent finished a reply",
  target: { type: "chat", chatId: "chat_b5fixture" },
  urgency: "normal",
};

class Socket {
  readyState = 0;
  onopen: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;
  sent: NotificationClientFrame[] = [];
  closed = false;

  send(data: string) { this.sent.push(NotificationClientFrameSchema.parse(JSON.parse(data))); }
  close() { this.closed = true; this.readyState = 3; }
  open() { this.readyState = 1; this.onopen?.({} as Event); }
  receive(frame: NotificationServerFrame) {
    this.onmessage?.({ data: JSON.stringify(NotificationServerFrameSchema.parse(frame)) } as MessageEvent);
  }
  remoteClose(code: number) {
    this.close();
    this.onclose?.({ code } as CloseEvent);
  }
}

function setup() {
  const sockets: Socket[] = [];
  const connect = jest.fn(async (_signal: AbortSignal) => {
    const socket = new Socket();
    sockets.push(socket);
    return socket as unknown as WebSocket;
  });
  const findTerminal = jest.fn<Promise<string | null>, [string, AbortSignal]>(async () => null);
  const display = jest.fn(() => true);
  const resolve = jest.fn();
  const badge = jest.fn();
  const client = new NotificationPresenceSocket({
    connect, findTerminal, deviceId: "bbbb5555_bbbbbbbb", appVersion: "0.2.13", display, resolve, badge,
    clear: jest.fn(), current: () => true,
  });
  return { client, sockets, connect, findTerminal, display, resolve, badge };
}

describe("foreground notification socket", () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it("reports the visible chat after ready, sends a heartbeat, and relinquishes presence before closing", async () => {
    const { client, sockets, display, resolve, badge } = setup();
    client.setViewing({ chatId: "chat_b5fixture", runActive: true });
    client.setActive(true);
    await Promise.resolve();
    const [socket] = sockets;
    socket.open();
    expect(socket.sent).toEqual([{ type: "hello", deviceId: "bbbb5555_bbbbbbbb", appVersion: "0.2.13", surface: "mobile", permission: "granted" }]);

    socket.receive({ type: "ready" });
    expect(socket.sent.at(-1)).toEqual({
      type: "presence", attended: true, visible: true, focused: true, idleMs: 0,
      viewingChatId: "chat_b5fixture", runActiveInView: true,
    });
    socket.receive({ type: "show", notification });
    expect(socket.sent.at(-1)).toEqual({ type: "ack", id: notification.id, outcome: "inline" });
    expect(display).not.toHaveBeenCalled();

    client.setViewing(null);
    expect(socket.sent.at(-1)).toMatchObject({ type: "presence", viewingChatId: null, runActiveInView: false });
    jest.advanceTimersByTime(NOTIFICATION_HEARTBEAT_MS);
    expect(socket.sent.at(-2)).toMatchObject({ type: "presence", attended: true, viewingChatId: null });
    expect(socket.sent.at(-1)).toEqual({ type: "ping" });
    socket.receive({ type: "pong" });

    socket.receive({ type: "show", notification });
    expect(display).toHaveBeenCalledWith(notification, notification.target);
    expect(socket.sent.at(-1)).toEqual({ type: "ping" });
    client.acknowledgeBanner(notification.id, "displayed");
    expect(socket.sent.at(-1)).toEqual({ type: "ack", id: notification.id, outcome: "displayed" });
    socket.receive({ type: "badge", count: 7 });
    socket.receive({ type: "resolve", ids: [notification.id] });
    expect(badge).toHaveBeenCalledWith(7);
    expect(resolve).toHaveBeenCalledWith([notification.id]);

    client.setActive(false);
    expect(socket.sent.at(-1)).toEqual({
      type: "presence", attended: false, visible: false, focused: false, idleMs: 0,
      viewingChatId: null, runActiveInView: false,
    });
    expect(socket.closed).toBe(true);
    jest.advanceTimersByTime(60_000);
    expect(sockets).toHaveLength(1);
  });

  it("reports an unavailable banner and ignores malformed or late frames", async () => {
    const { client, sockets, display, badge } = setup();
    display.mockReturnValue(false);
    client.setActive(true);
    await Promise.resolve();
    const [socket] = sockets;
    socket.open();
    socket.receive({ type: "ready" });
    const staleMessage = socket.onmessage!;
    socket.onmessage?.({ data: JSON.stringify({ type: "badge", count: 7, extra: true }) } as MessageEvent);
    socket.receive({ type: "show", notification });
    expect(socket.sent.at(-1)).toEqual({ type: "ack", outcome: "unavailable", id: notification.id });

    client.dispose();
    staleMessage({ data: JSON.stringify({ type: "badge", count: 7 }) } as MessageEvent);
    expect(badge).not.toHaveBeenCalled();
  });

  it.each(["resolved", "backgrounded", "timed out"] as const)(
    "drops the pending terminal lookup when %s", async (reason) => {
      const { client, sockets, findTerminal, display } = setup();
      let complete!: (session: string) => void;
      findTerminal.mockReturnValue(new Promise<string>((resolve) => { complete = resolve; }));
      client.setActive(true);
      await Promise.resolve();
      const [socket] = sockets;
      socket.open();
      socket.receive({ type: "ready" });
      socket.receive({ type: "show", notification: {
        ...notification, target: { type: "thread", threadId: "thread_b5fixture" },
      } });
      const signal = findTerminal.mock.calls[0][1];
      expect(signal.aborted).toBe(false);

      if (reason === "resolved") socket.receive({ type: "resolve", ids: [notification.id] });
      if (reason === "backgrounded") client.setActive(false);
      if (reason === "timed out") jest.advanceTimersByTime(4_999);
      expect(signal.aborted).toBe(true);
      complete("tws_00000000000000000000000000000001:tt_00000000000000000000000000000001");
      await Promise.resolve();
      expect(display).not.toHaveBeenCalled();
      expect(socket.sent.filter((frame) => frame.type === "ack")).toEqual(reason === "timed out"
        ? [{ type: "ack", id: notification.id, outcome: "unavailable" }]
        : []);
      client.dispose();
    },
  );

  it("checks terminal focus again after a pending target lookup", async () => {
    const { client, sockets, findTerminal, display } = setup();
    const session = "tws_00000000000000000000000000000001:tt_00000000000000000000000000000001";
    let complete!: (session: string) => void;
    findTerminal.mockReturnValue(new Promise<string>((resolve) => { complete = resolve; }));
    client.setViewingTerminal(session);
    client.setActive(true);
    await Promise.resolve();
    const [socket] = sockets;
    socket.open();
    socket.receive({ type: "ready" });
    const thread = { ...notification, target: { type: "thread", threadId: "thread_b5fixture" } } satisfies NotificationView;
    socket.receive({ type: "show", notification: thread });

    client.setViewingTerminal(null);
    complete(session);
    await Promise.resolve();
    expect(display).toHaveBeenCalledWith(thread, { type: "terminal", session });
    expect(socket.sent.at(-1)).toMatchObject({ type: "presence" });
    client.acknowledgeBanner(notification.id, "displayed");
    expect(socket.sent.at(-1)).toEqual({ type: "ack", id: notification.id, outcome: "displayed" });
    client.dispose();
  });

  it("reconnects after gateway shutdown while active and stops when the install is replaced", async () => {
    const { client, sockets, connect } = setup();
    client.setActive(true);
    await Promise.resolve();
    sockets[0].open();
    sockets[0].receive({ type: "ready" });
    sockets[0].receive({ type: "closing" });
    sockets[0].remoteClose(1001);
    jest.advanceTimersByTime(1_000);
    await Promise.resolve();

    expect(connect).toHaveBeenCalledTimes(2);
    sockets[1].open();
    sockets[1].receive({ type: "ready" });
    sockets[1].receive({ type: "closing" });
    sockets[1].remoteClose(4009);
    jest.advanceTimersByTime(60_000);
    expect(connect).toHaveBeenCalledTimes(2);

    client.setActive(false);
    client.setActive(true);
    await Promise.resolve();
    expect(connect).toHaveBeenCalledTimes(3);
    client.dispose();
  });

  it("reconnects when authorization stalls and closes a late socket without replacing it", async () => {
    const { client, sockets, connect } = setup();
    const lateSocket = new Socket();
    let complete!: (socket: WebSocket) => void;
    connect.mockReturnValueOnce(new Promise<WebSocket>((resolve) => { complete = resolve; }));
    client.setActive(true);
    const first = connect.mock.calls[0][0];

    jest.advanceTimersByTime(8_000);
    expect(first.aborted).toBe(true);
    jest.advanceTimersByTime(1_000);
    await Promise.resolve();
    expect(connect).toHaveBeenCalledTimes(2);
    const [current] = sockets;
    current.open();
    current.receive({ type: "ready" });

    complete(lateSocket as unknown as WebSocket);
    await Promise.resolve();
    expect(lateSocket.closed).toBe(true);
    expect(lateSocket.sent).toEqual([]);
    expect(current.closed).toBe(false);
    expect(current.sent.at(-1)).toMatchObject({ type: "presence", attended: true });
    client.dispose();
  });

  it("closes a token lookup that completed in the background without sending hello", async () => {
    const { client, sockets } = setup();
    client.setActive(true);
    client.setActive(false);
    await Promise.resolve();
    expect(sockets[0].closed).toBe(true);
    expect(sockets[0].sent).toEqual([]);
  });
});
