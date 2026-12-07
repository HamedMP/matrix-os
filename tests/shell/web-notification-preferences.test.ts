// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { DEFAULT_NOTIFICATION_PREFERENCES, NotificationClientFrameSchema,
  type NotificationPresenceFrame } from "@matrix-os/contracts/notifications";
import { startWebNotificationClient } from "../../shell/src/lib/web-notification-client";

vi.mock("@/lib/websocket-auth", () => ({
  buildAuthenticatedWebSocketUrl: async () => "ws://localhost/ws/notifications",
}));

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("uses the owner preference response body to determine when the web device is away", async () => {
  let clock = 1_000;
  vi.spyOn(performance, "now").mockImplementation(() => clock);
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
  const sockets: TestSocket[] = [];
  class TestSocket extends EventTarget {
    static readonly OPEN = 1;
    readonly readyState = TestSocket.OPEN;
    readonly presence: NotificationPresenceFrame[] = [];
    constructor() {
      super();
      sockets.push(this);
    }
    send(text: string) {
      const frame = NotificationClientFrameSchema.parse(JSON.parse(text));
      if (frame.type === "presence") this.presence.push(frame);
    }
    close() {
      this.dispatchEvent(new CloseEvent("close"));
    }
  }
  vi.stubGlobal("WebSocket", TestSocket);
  vi.stubGlobal("fetch", async (url: string) => Response.json(url.endsWith("/preferences")
    ? { preferences: { ...DEFAULT_NOTIFICATION_PREFERENCES, phone: { ...DEFAULT_NOTIFICATION_PREFERENCES.phone,
      awayAfterSeconds: 60 } } }
    : { version: "1.0", runtime: { handle: null, runtimeSlot: "primary" } }));
  const client = startWebNotificationClient({ gatewayUrl: "http://localhost", showCard: vi.fn(),
    removeCard: vi.fn(), updateBadge: vi.fn(), canOpen: vi.fn() });
  try {
    await vi.waitFor(() => expect(sockets).toHaveLength(1));
    const socket = sockets[0]!;
    socket.dispatchEvent(new Event("open"));
    socket.dispatchEvent(new MessageEvent("message", { data: JSON.stringify({ type: "ready" }) }));
    expect(socket.presence.at(-1)?.attended).toBe(true);
    clock += 61_000;
    client.setView({ chatId: "chat_active", runActive: false });
    expect(socket.presence.at(-1)).toMatchObject({ idleMs: 61_000, attended: false, viewingChatId: "chat_active" });
  } finally {
    client.stop();
  }
});
