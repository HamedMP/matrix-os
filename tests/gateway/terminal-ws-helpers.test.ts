import { describe, expect, it, vi } from "vitest";
import { authMiddleware } from "../../packages/gateway/src/auth.js";
import { shellWsMessageDataToString } from "../../packages/gateway/src/shell/ws.js";

describe("terminal WebSocket frame and auth helpers", () => {
  it("normalizes websocket BufferSource frame variants", () => {
    const json = JSON.stringify({ type: "ping" });
    const arrayBuffer = new TextEncoder().encode(json).buffer;
    const uint8 = new Uint8Array(arrayBuffer);

    expect(shellWsMessageDataToString(json)).toBe(json);
    expect(shellWsMessageDataToString(Buffer.from(json))).toBe(json);
    expect(shellWsMessageDataToString(arrayBuffer)).toBe(json);
    expect(shellWsMessageDataToString(uint8)).toBe(json);
    expect(shellWsMessageDataToString({})).toBeNull();
  });

  it("accepts terminal query token and bearer auth through constant-time auth middleware", async () => {
    const next = vi.fn();
    const makeContext = (url: string, authorization?: string) => ({
      req: {
        path: "/ws/terminal/tab",
        url,
        raw: new Request(url),
        method: "GET",
        header: (name: string) => (
          name.toLowerCase() === "authorization" ? authorization : undefined
        ),
      },
      json: vi.fn((body: unknown, status: number) => ({ body, status })),
      set: vi.fn(),
    });
    const middleware = authMiddleware("secret-token");

    await middleware(makeContext("http://localhost/ws/terminal/tab?token=secret-token") as never, next);
    await middleware(makeContext("http://localhost/ws/terminal/tab", "Bearer secret-token") as never, next);
    const rejected = await middleware(
      makeContext("http://localhost/ws/terminal/tab?token=secret-token-extra") as never,
      next,
    );

    expect(next).toHaveBeenCalledTimes(2);
    expect(rejected).toEqual({ body: { error: "Unauthorized" }, status: 401 });
  });
});
