import { Kysely } from "kysely";
import { KyselyPGlite } from "kysely-pglite";
import { afterEach, expect, it, vi } from "vitest";
import { createMatrixClient } from "@matrix-os/client";
import { authMiddleware } from "../../packages/gateway/src/auth";
import { unbindPublicApi } from "../../packages/gateway/src/public-api/define-route";
import { registerPublicApi } from "../../packages/gateway/src/public-api/register";
import { issueApiAccessJwt } from "../../packages/platform/src/api-tokens/exchange";
import { appOsHarness, ATTACH, cleanupHarness, OWNER, output } from "../gateway/app-os/stream-harness";

afterEach(async () => {
  await cleanupHarness();
  unbindPublicApi();
  vi.unstubAllEnvs();
});

it("opens a scoped SDK terminal, validates input and detaches on close and disposal", async () => {
  const secret = "s".repeat(40);
  vi.stubEnv("PLATFORM_JWT_SECRET", secret);
  const issue = async (id: string, scopes: string[]) => (await issueApiAccessJwt({ secret, owner: OWNER, token: {
    id, name: "SDK terminal", bundle: "custom", scopes, computers: ["primary"], audience: "user", last4: "test",
    createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60_000).toISOString(),
    lastUsedAt: null, revokedAt: null,
  } })).accessToken;
  const db = new Kysely<Record<string, never>>({ dialect: (await KyselyPGlite.create()).dialect });
  let api: ReturnType<typeof registerPublicApi> | undefined;
  const clients: ReturnType<typeof createMatrixClient>[] = [];
  try {
    const gateway = await appOsHarness({}, {}, (app) => {
      // Managed ingress also authenticates to the gateway. The scoped query
      // credential must keep precedence through that additional hop.
      app.use("/ws/app-os", async (c, next) => {
        c.req.raw.headers.set("authorization", "Bearer runtime");
        await next();
      });
      app.use("*", authMiddleware("runtime"));
      api = registerPublicApi(app, {
        env: { NODE_ENV: "production", MATRIX_CLERK_USER_ID: OWNER, MATRIX_FLAGS: "studio_v2,studio_v2_api", UPGRADE_TOKEN: "machine" },
        terminal: null, terminalOwnerIds: [OWNER], ownerDb: () => db,
      });
      return { publicTerminal: api.handle.publicTerminal };
    });
    const gatewayUrl = await gateway.listen();
    const clientFor = (token: string) => {
      const client = createMatrixClient({ platformUrl: "", gatewayUrl, localSlot: "primary", auth: { kind: "bearer", token } });
      clients.push(client);
      return client;
    };
    const observer = clientFor(await issue("tok_bbbbbbbbbbbbbbbbbbbb", ["terminal.observe"]));
    await expect(observer.terminal.tab.attach(ATTACH, { onEvent: vi.fn() })).rejects.toMatchObject({ code: "denied" });
    expect(gateway.attachments).toHaveLength(0);

    const controllerId = "tok_aaaaaaaaaaaaaaaaaaaa";
    const controller = await issue(controllerId, ["terminal.control"]);
    const client = clientFor(controller);
    const onEvent = vi.fn();
    const connection = await client.computer("primary").terminal.tab.attach(ATTACH, { onEvent });
    await vi.waitFor(() => expect(onEvent).toHaveBeenCalledWith(expect.objectContaining({ type: "attached" })));
    expect(() => connection.send({ type: "input", data: "" })).toThrow();
    connection.send({ type: "input", data: "hello" });
    await vi.waitFor(() => expect(gateway.attachments[0]?.sent).toContainEqual(expect.objectContaining({ type: "input", data: "hello" })));
    gateway.attachments[0]!.emit(output(1, "hello back"));
    await vi.waitFor(() => expect(onEvent).toHaveBeenCalledWith({ type: "output", seq: 1, data: "hello back" }));
    connection.close();
    await vi.waitFor(() => expect(gateway.attachments[0]?.closed).toBe(true));

    await client.terminal.tab.attach(ATTACH, { onEvent });
    client.dispose();
    await vi.waitFor(() => expect(gateway.attachments[1]?.closed).toBe(true));

    const onClose = vi.fn();
    await clientFor(controller).terminal.tab.attach(ATTACH, { onEvent, onClose });
    const revoke = await gateway.app.request("/api/internal/api-tokens/revoked", {
      method: "POST",
      headers: { authorization: "Bearer machine", "content-type": "application/json" },
      body: JSON.stringify({ tokenIds: [controllerId] }),
    });
    expect(revoke.status).toBe(200);
    await vi.waitFor(() => {
      expect(gateway.attachments[2]?.closed).toBe(true);
      expect(onClose).toHaveBeenCalledOnce();
    });
  } finally {
    clients.forEach((client) => client.dispose());
    await api?.close();
    await db.destroy();
  }
});
