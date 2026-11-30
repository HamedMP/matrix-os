import { runInNewContext } from "node:vm";
import { expect, it, vi } from "vitest";
import { buildBridgeScript } from "../../shell/src/lib/os-bridge";

function launch(app: string) {
  class Channel {
    port1 = { close: vi.fn(), onmessage: undefined as undefined | ((event: unknown) => void) };
    port2 = { reply: (data: unknown) => this.port1.onmessage?.({ data }) };
  }
  const postMessage = vi.fn((_message: unknown, _origin: string, ports: Channel["port2"][]) => {
    ports[0].reply({ ok: true, body: { drafts: [] } });
  });
  const window = {
    MatrixOS: undefined as { whiteboardDrafts?: { request(input: unknown): Promise<unknown> } } | undefined,
    addEventListener: vi.fn(), parent: { postMessage },
  };
  runInNewContext(buildBridgeScript(app), {
    window, document: { documentElement: { dataset: {} }, createElement: () => ({}), head: { appendChild: vi.fn() } },
    MessageChannel: Channel, setTimeout, clearTimeout, console,
  });
  return { api: window.MatrixOS, postMessage };
}

it("offers device drafts to Whiteboard and binds requests to its host channel", async () => {
  const { api, postMessage } = launch("whiteboard");
  expect(api?.whiteboardDrafts).toBeDefined();
  await expect(api?.whiteboardDrafts?.request({ action: "list" })).resolves.toEqual({ drafts: [] });
  expect(postMessage.mock.calls[0]?.[0]).toEqual({
    type: "os:bridge-fetch", app: "whiteboard",
    payload: { url: "/api/bridge/whiteboard-drafts", init: { method: "POST", body: '{"action":"list"}' } },
  });
  expect(postMessage.mock.calls[0]?.[1]).toBe("*");
  expect(Array.isArray(postMessage.mock.calls[0]?.[2])).toBe(true);
  expect(launch("notes").api?.whiteboardDrafts).toBeUndefined();
});
