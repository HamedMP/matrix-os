import { describe, expect, it, vi } from "vitest";
import { createMessagingFeatureGate } from "../../packages/platform/src/messaging-rabbit/feature-gate.js";
import { createRabbitLinkRoutes } from "../../packages/platform/src/messaging-rabbit/link-routes.js";
import { createTelegramLinkRoutes } from "../../packages/platform/src/messaging-rabbit/telegram-link-routes.js";
import type { TelegramRepository } from "../../packages/platform/src/telegram/repository.js";

const publicOrigin = "https://app.example.com";
const owner = "user_owner";
const connectionId = "11111111-1111-4111-8111-111111111111";
const staleId = "22222222-2222-4222-8222-222222222222";
const gate = createMessagingFeatureGate({ env: { MATRIX_FLAGS: "studio_v2,studio_v2_messaging" } });

describe("paused Rabbit link routes", () => {
  it("keeps authenticated WhatsApp status and generation-checked revocation while pausing enrollment", async () => {
    const codes = { start: vi.fn(), pending: vi.fn(), redeem: vi.fn() };
    const disconnect = vi.fn(async (_owner: string, generation: string) => generation === connectionId);
    const getConnection = vi.fn(async () => ({ id: connectionId, sender: "46701234567" }));
    const app = createRabbitLinkRoutes({ resolveOwner: async (c) => c.req.header("authorization") === "Bearer session" ? owner : null,
      publicOrigin, gate, whatsapp: { codes, disconnect, getConnection, businessNumber: null } });
    const base = "/api/messaging/rabbit/whatsapp";
    const headers = { origin: publicOrigin, authorization: "Bearer session", "content-type": "application/json" };
    expect((await app.request(base)).status).toBe(401);
    const status = await app.request(base, { headers });
    expect(status.status).toBe(200);
    expect(await status.json()).toMatchObject({ state: "linked", connectionId });
    expect((await app.request(`${base}/link`, { method: "POST", headers, body: JSON.stringify({ phone: "+46 70 123 45 67" }) })).status).toBe(503);
    expect(codes.start).not.toHaveBeenCalled();
    expect((await app.request(`${base}/connection?connectionId=${staleId}`, { method: "DELETE", headers })).status).toBe(409);
    expect((await app.request(`${base}/connection?connectionId=${connectionId}`, { method: "DELETE", headers })).status).toBe(204);
    expect(disconnect).toHaveBeenLastCalledWith(owner, connectionId);
  });

  it("keeps authenticated Telegram status and generation-checked revocation while pausing start and confirm", async () => {
    const repository = {
      getConnection: vi.fn(async () => ({ id: connectionId, username: "current" })),
      pending: vi.fn(), startLink: vi.fn(), confirm: vi.fn(),
      disconnect: vi.fn(async (input: { connectionId: string }) => input.connectionId === connectionId),
    };
    const app = createTelegramLinkRoutes({ resolveOwner: async (c) => c.req.header("authorization") === "Bearer session" ? owner : null,
      publicOrigin, gate, telegram: { repository: repository as unknown as TelegramRepository, botUsername: "matrix_os_bot" } });
    const base = "/api/messaging/rabbit/telegram";
    const headers = { origin: publicOrigin, authorization: "Bearer session" };
    expect((await app.request(base)).status).toBe(401);
    const status = await app.request(base, { headers });
    expect(status.status).toBe(200);
    expect(await status.json()).toMatchObject({ state: "linked", connectionId });
    expect((await app.request(`${base}/link`, { method: "POST", headers })).status).toBe(503);
    expect((await app.request(`${base}/link/${staleId}/confirm`, { method: "POST", headers })).status).toBe(503);
    expect(repository.startLink).not.toHaveBeenCalled();
    expect(repository.confirm).not.toHaveBeenCalled();
    expect((await app.request(`${base}/connection?connectionId=${staleId}`, { method: "DELETE", headers })).status).toBe(409);
    expect((await app.request(`${base}/connection?connectionId=${connectionId}`, { method: "DELETE", headers })).status).toBe(204);
    expect(repository.disconnect).toHaveBeenLastCalledWith({ owner, connectionId });
  });
});
