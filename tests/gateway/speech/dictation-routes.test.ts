import { once } from "node:events";
import { serve } from "@hono/node-server";
import { createNodeWebSocket } from "@hono/node-ws";
import { describe, expect, it, vi } from "vitest";
import { CreateDictationSessionResponseSchema, DictationServerFrameSchema } from "@matrix-os/contracts/speech-live";
import { Hono } from "hono";
import { WebSocket } from "ws";
import { authMiddleware } from "../../../packages/gateway/src/auth.js";
import { createDictationGateway, registerDictationWebSocket } from "../../../packages/gateway/src/speech/dictation-routes.js";
import { MissingRequestPrincipalError, requireRequestPrincipal } from "../../../packages/gateway/src/request-principal.js";

const path = "/api/speech/dictation-sessions";

function fixture() {
  let enabled = true;
  const canUseChat = vi.fn(async (_userId: string, chatId: string) => chatId === "chat-1");
  const connect = vi.fn();
  const gateway = createDictationGateway({
    getPrincipal(context) {
      const userId = context.req.header("test-user");
      if (!userId) throw new MissingRequestPrincipalError();
      return { userId, source: "jwt" };
    },
    isOwner: ({ userId }) => userId === "owner",
    enabled: async () => enabled,
    canUseChat,
    connect,
  });
  function issue(body: unknown, userId?: string) {
    return gateway.routes.request(path, {
      method: "POST",
      headers: { "content-type": "application/json", ...(userId ? { "test-user": userId } : {}) },
      body: JSON.stringify(body),
    });
  }
  return { gateway, issue, canUseChat, connect, disable: () => { enabled = false; } };
}

describe("live dictation ticket route", () => {
  it("only issues an uncached ticket for a chat the authenticated owner may dictate into", async () => {
    const { issue, gateway, canUseChat } = fixture();
    try {
      expect((await issue({ chatId: "chat-1" })).status).toBe(401);
      expect((await issue({ chatId: "chat-1" }, "collaborator")).status).toBe(403);
      expect((await issue({ chatId: "shared-chat" }, "owner")).status).toBe(403);
      const response = await issue({ chatId: "chat-1", locale: "en-US" }, "owner");
      expect(response.status).toBe(201);
      expect(response.headers.get("Cache-Control")).toContain("no-store");
      expect(canUseChat.mock.calls).toEqual([["owner", "shared-chat"], ["owner", "chat-1"]]);
      expect(CreateDictationSessionResponseSchema.safeParse(await response.json()).success).toBe(true);
    } finally { gateway.close(); }
  });

  it("enforces the body limit and rejects provider selection before checking chat access", async () => {
    const { issue, gateway, canUseChat } = fixture();
    try {
      expect((await issue({ model: "x".repeat(2048), chatId: "chat-1" }, "owner")).status).toBe(413);
      expect((await issue({ model: "custom", chatId: "chat-1" }, "owner")).status).toBe(400);
      expect(canUseChat).not.toHaveBeenCalled();
    } finally { gateway.close(); }
  });

  it("fails closed behind the capability gate and rate-limits ticket issuance", async () => {
    const { issue, disable, gateway } = fixture();
    try {
      for (let index = 0; index < 10; index++) expect((await issue({}, "owner")).status).toBe(201);
      expect((await issue({}, "owner")).status).toBe(429);
      disable();
      expect((await issue({}, "owner")).status).toBe(503);
    } finally { gateway.close(); }
  });

  it("rechecks chat access before connecting the transcription adapter", async () => {
    const { issue, gateway, canUseChat, connect } = fixture();
    const socketApp = new Hono();
    const frames: unknown[] = [];
    const peer = { send: (frame: string) => frames.push(JSON.parse(frame)), close: vi.fn(), bufferedAmount: () => 0 };
    socketApp.get("/ws/speech/dictation", async (context) => {
      const attach = await gateway.prepareSocket(context);
      const socket = attach(peer);
      await socket?.receive(JSON.stringify({ type: "start", input: { codec: "pcm_s16le", sampleRateHz: 16000 } }));
      return context.body(null, 204);
    });
    try {
      const { ticket } = CreateDictationSessionResponseSchema.parse(await (await issue({ chatId: "chat-1" }, "owner")).json());
      canUseChat.mockResolvedValueOnce(false);
      await socketApp.request(`/ws/speech/dictation?ticket=${ticket}`, { headers: { "test-user": "owner" } });
      expect(canUseChat.mock.calls).toEqual([["owner", "chat-1"], ["owner", "chat-1"]]);
      expect(connect).not.toHaveBeenCalled();
      expect(frames).toMatchObject([{ type: "error" }, { type: "ended", reason: "error" }]);
      expect(peer.close).toHaveBeenCalledOnce();
    } finally { gateway.close(); }
  });

  it("issues a ticket over HTTP and accepts it over the registered socket behind gateway auth", async () => {
    const token = "d".repeat(48);
    const gateway = createDictationGateway({
      getPrincipal: (context) => requireRequestPrincipal(context, { configuredUserId: "owner", isTrustedSingleUserGateway: true }),
      isOwner: ({ userId }) => userId === "owner",
      enabled: async () => true,
      canUseChat: async () => true,
      connect: async ({ emit }) => ({
        sendAudio: vi.fn(),
        async finish() { emit({ type: "transcript.final", segmentId: "one", text: "Run the test" }); },
        close: vi.fn(),
      }),
    });
    const app = new Hono();
    const ws = createNodeWebSocket({ app });
    app.use("*", authMiddleware(token));
    app.route("/", gateway.routes);
    registerDictationWebSocket({ app, upgradeWebSocket: ws.upgradeWebSocket, gateway });
    const server = serve({ fetch: app.fetch, port: 0, hostname: "127.0.0.1" });
    ws.injectWebSocket(server);
    let socket: WebSocket | undefined;
    try {
      if (!server.listening) await once(server, "listening");
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("Gateway is not listening");
      const headers = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };
      const response = await fetch(`http://127.0.0.1:${address.port}${path}`, {
        method: "POST", headers, body: "{}", signal: AbortSignal.timeout(5_000),
      });
      expect(response.status).toBe(201);
      const { ticket, wsPath } = CreateDictationSessionResponseSchema.parse(await response.json());
      socket = new WebSocket(`ws://127.0.0.1:${address.port}${wsPath}?ticket=${ticket}`, { headers });
      await once(socket, "open", { signal: AbortSignal.timeout(2000) });
      const ready = once(socket, "message", { signal: AbortSignal.timeout(2000) });
      socket.send(JSON.stringify({ type: "start", input: { codec: "pcm_s16le", sampleRateHz: 16000 } }));
      expect(DictationServerFrameSchema.parse(JSON.parse(String((await ready)[0])))).toMatchObject({ type: "ready" });
      const tail: unknown[] = [];
      socket.on("message", (data) => tail.push(DictationServerFrameSchema.parse(JSON.parse(String(data)))));
      const done = once(socket, "close", { signal: AbortSignal.timeout(2000) });
      socket.send('{"type":"finish"}');
      await done;
      expect(tail).toMatchObject([{ type: "transcript.final", text: "Run the test" }, { type: "ended", reason: "finished" }]);
    } finally {
      socket?.terminate();
      gateway.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
