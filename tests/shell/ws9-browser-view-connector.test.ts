// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * V3c: Web Desktop and Web Canvas open the live view on the gateway that served the page, with the
 * shell's query-token auth (browsers can't set headers on a WebSocket upgrade) and the run's ticket.
 */
const buildUrl = vi.hoisted(() => vi.fn(async (path: string, query?: Record<string, string>) => `wss://gw.test${path}?ticket=${query?.ticket}&token=t`));
vi.mock("@/lib/websocket-auth", () => ({ buildAuthenticatedWebSocketUrl: buildUrl }));
// The tab's computer (section 84's per-tab gateway routing): another computer's runs live behind /vm/<handle>.
vi.mock("@/lib/gateway", () => ({ getGatewayUrl: () => "https://app.matrix-os.com/vm/alice" }));

class FakeWebSocket {
  static made: FakeWebSocket[] = [];
  binaryType = "blob";
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: (() => void) | null = null;
  close = vi.fn();
  constructor(readonly url: string) { FakeWebSocket.made.push(this); }
}

afterEach(() => { FakeWebSocket.made = []; buildUrl.mockClear(); vi.unstubAllGlobals(); });

describe("shell browser view connector", () => {
  it("opens the run's view socket with the ticket and forwards frames and close", async () => {
    vi.stubGlobal("WebSocket", FakeWebSocket);
    const { shellBrowserViewConnector } = await import("../../shell/src/components/browser-runs/bind-browser-runs.js");
    const socket = shellBrowserViewConnector("brun_1", "T".repeat(43));
    const onmessage = vi.fn();
    const onclose = vi.fn();
    socket.onmessage = onmessage;
    socket.onclose = onclose;
    await vi.waitFor(() => expect(FakeWebSocket.made).toHaveLength(1));
    // Same gateway as the runs client, so the ticket is redeemed on the computer that minted it.
    expect(buildUrl).toHaveBeenCalledWith("/ws/browser/runs/brun_1/view", { ticket: "T".repeat(43) }, { gatewayUrl: "https://app.matrix-os.com/vm/alice" });
    const real = FakeWebSocket.made[0]!;
    real.onmessage?.({ data: "x" });
    real.onclose?.();
    expect(onmessage).toHaveBeenCalledWith({ data: "x" });
    expect(onclose).toHaveBeenCalledOnce();
    socket.close();
    expect(real.close).toHaveBeenCalled();
  });

  it("never opens a socket that was closed before its URL resolved", async () => {
    vi.stubGlobal("WebSocket", FakeWebSocket);
    const { shellBrowserViewConnector } = await import("../../shell/src/components/browser-runs/bind-browser-runs.js");
    shellBrowserViewConnector("brun_1", "T".repeat(43)).close();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(FakeWebSocket.made).toHaveLength(0);
  });
});
