import { EventEmitter } from "node:events";
import { afterEach, describe, expect, it, vi } from "vitest";

const { request } = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock("electron", () => ({ net: { request } }));

import { MAX_GATEWAY_RESPONSE_BYTES, requestGateway } from "@desktop/main/embeds/gateway-request";

function fakeRequest() {
  const req = Object.assign(new EventEmitter(), { setHeader: vi.fn(), abort: vi.fn(), end: vi.fn() });
  request.mockReturnValue(req);
  const respond = (chunks: Buffer[]) => {
    const response = Object.assign(new EventEmitter(), { statusCode: 200, headers: {} });
    req.emit("response", response);
    for (const chunk of chunks) response.emit("data", chunk);
    response.emit("end");
  };
  return { req, respond };
}

describe("gateway request", () => {
  afterEach(() => vi.clearAllMocks());

  it("returns the body of a response within the size limit", async () => {
    const { respond } = fakeRequest();
    const result = requestGateway("t", "https://gw.test/api", { method: "POST", headers: {}, body: "{}" });
    respond([Buffer.from('{"ok":'), Buffer.from("true}")]);
    await expect(result).resolves.toMatchObject({ status: 200, body: '{"ok":true}' });
  });

  it("aborts and rejects a response larger than the limit instead of buffering it", async () => {
    const { req, respond } = fakeRequest();
    const result = requestGateway("t", "https://gw.test/api", { method: "POST", headers: {}, body: "{}" });
    const half = Buffer.alloc(MAX_GATEWAY_RESPONSE_BYTES / 2 + 1);
    respond([half, half, half]);
    await expect(result).rejects.toThrow("gateway response too large");
    expect(req.abort).toHaveBeenCalledOnce();
  });
});
