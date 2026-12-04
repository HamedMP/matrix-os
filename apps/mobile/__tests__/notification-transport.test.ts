import { GatewayClient } from "@/lib/gateway-client";
import { openNotificationWebSocket } from "@/lib/notifications/transport";

describe("notification WebSocket authorization", () => {
  it.each([
    ["https://app.matrix-os.com/vm/exact", "wss://app.matrix-os.com/vm/exact/~runtime/primary/ws/notifications"],
    ["https://app.matrix-os.com/vm/exact?runtime=preview-1", "wss://app.matrix-os.com/vm/exact/~runtime/preview-1/ws/notifications"],
    ["http://127.0.0.1:4046", "ws://127.0.0.1:4046/ws/notifications"],
    ["https://matrix.example.com/vm/exact?runtime=preview-1", "wss://matrix.example.com/vm/exact/ws/notifications?runtime=preview-1"],
  ])("pins %s and keeps credentials out of the URL", async (base, expectedUrl) => {
    const client = new GatewayClient(base, async () => "fresh-owner-token");
    const socket = await openNotificationWebSocket(client, base, new AbortController().signal);
    expect(socket).toMatchObject({
      url: expectedUrl,
      options: { headers: { Authorization: "Bearer fresh-owner-token" } },
    });
  });

  it("rejects URL credentials before requesting a live bearer", async () => {
    const getAuthorizationHeader = jest.fn(async () => "Bearer fresh-owner-token");
    const client = { getAuthorizationHeader };
    await expect(openNotificationWebSocket(client, "https://user:secret@example.com", new AbortController().signal))
      .resolves.toBeNull();
    expect(getAuthorizationHeader).not.toHaveBeenCalled();
  });

  it("ends an aborted attempt before its authorization provider replies", async () => {
    const controller = new AbortController();
    let complete!: (token: string) => void;
    const client = {
      getAuthorizationHeader: () => new Promise<string>((resolve) => { complete = resolve; }),
    };
    const opening = openNotificationWebSocket(client, "https://app.matrix-os.com/vm/exact", controller.signal);
    controller.abort();
    try {
      await expect(Promise.race([opening, new Promise((resolve) => setTimeout(() => resolve("pending"), 0))]))
        .resolves.toBeNull();
    } finally {
      complete("Bearer late-owner-token");
    }
    await expect(opening).resolves.toBeNull();
  });

  it("does not construct a socket after its authorization is canceled", async () => {
    const controller = new AbortController();
    const client = new GatewayClient("https://app.matrix-os.com/vm/exact", async () => {
      controller.abort();
      return "late-token";
    });
    await expect(openNotificationWebSocket(client, "https://app.matrix-os.com/vm/exact", controller.signal)).resolves.toBeNull();
  });
});
