import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { hasCompletedIntegrationConnection, parseConnectedIntegrations } from "../../packages/contracts/src/integration-connections.js";
import { createIntegrationRoutes } from "../../packages/gateway/src/integrations/routes.js";
import { createCustomMcpApprovalRoutes } from "../../packages/gateway/src/integrations/custom-mcp/approval-routes.js";
import { CustomMcpBroker } from "../../packages/gateway/src/integrations/custom-mcp/broker.js";
import { registerCoreMcpRoutes } from "../../packages/gateway/src/integrations/custom-mcp/core-routes.js";
import { CoreToolService } from "../../packages/gateway/src/integrations/custom-mcp/core-tools.js";
import * as crypto from "../../packages/gateway/src/integrations/custom-mcp/crypto.js";
import { createFigmaOAuthManager } from "../../packages/platform/src/figma-oauth.js";
import { createFigmaPresetBroker } from "../../packages/platform/src/figma-preset-broker.js";
import type { PlatformDb } from "../../packages/gateway/src/platform-db.js";
import { createTestIntegrationDb } from "./native-integration-db-test-helper.js";

const json = (value: unknown) => Response.json(value);
const figmaUserId = "999999999999999999";
const callback = "https://app.example.test/api/mcp-servers/oauth/callback";

describe("Matrix-owned Figma", () => {
  let db: PlatformDb;
  let userId: string;
  let now: Date;
  let fetcher: ReturnType<typeof vi.fn<typeof fetch>>;

  beforeEach(async () => {
    ({ db } = await createTestIntegrationDb());
    const user = await db.createUser({ clerkId: "clerk_figma", handle: "figma", displayName: "Figma",
      email: "figma@example.test", containerId: "container_figma" });
    userId = user.id;
    now = new Date("2026-11-30T11:00:00.000Z");
    fetcher = vi.fn<typeof fetch>();
  });

  afterEach(async () => { await db.destroy(); });

  function fixture(configured = true) {
    const oauth = createFigmaOAuthManager({ db, encryptionKey: Buffer.alloc(32, 42), credentialCrypto: crypto,
      clientId: configured ? "test-client" : undefined, clientSecret: configured ? "test-secret" : undefined,
      redirectUri: callback, fetcher, now: () => now });
    const broker = createFigmaPresetBroker({ db, oauth, fetcher });
    const broadcast = vi.fn();
    const routes = createIntegrationRoutes({ db, webhookSecret: "", resolveUserId: async () => userId, mcpPresetBroker: broker, broadcast });
    const connect = (label?: string) => routes.request("/connect", { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ service: "figma", ...(label ? { label } : {}) }) });
    return { oauth, broker, routes, connect, broadcast };
  }

  it("hides the connector when its Matrix OAuth app is unavailable", async () => {
    const { routes, connect } = fixture(false);
    expect((await (await routes.request("/available")).json()).map((service: { id: string }) => service.id)).not.toContain("figma");
    expect((await connect()).status).toBe(503);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("opens Figma consent, claims state once, uses exact owned credentials, and disconnects", async () => {
    const { oauth, routes, connect, broadcast } = fixture();
    const consent = new URL((await (await connect("Work designs")).json()).url);
    expect(consent.origin + consent.pathname).toBe("https://www.figma.com/oauth");
    expect(consent.searchParams.get("redirect_uri")).toBe(callback);
    expect(consent.searchParams.get("code_challenge_method")).toBe("S256");
    expect(consent.searchParams.get("scope")?.split(" ")).toContain("file_content:read");
    const state = consent.searchParams.get("state")!;
    await expect(oauth.complete(state + "x", "test-code")).rejects.toThrow();
    expect(fetcher).not.toHaveBeenCalled();

    fetcher.mockResolvedValueOnce(json({ user_id_string: figmaUserId, access_token: "access-token", refresh_token: "refresh-token", expires_in: 60, token_type: "bearer" }));
    const { serverId } = await oauth.complete(state, "test-code");
    const token = fetcher.mock.calls[0];
    expect(String(token[0])).toBe("https://api.figma.com/v1/oauth/token");
    expect(new URLSearchParams(String(token[1]?.body)).get("code_verifier")).toBeTruthy();
    await expect(oauth.complete(state, "test-code")).rejects.toThrow();
    expect(await (await routes.request("/")).json()).toMatchObject([{ id: serverId, service: "figma", status: "active", account_label: "Work designs" }]);

    const rename = await routes.request(`/${serverId}`, { method: "PATCH", headers: { "content-type": "application/json" },
      body: JSON.stringify({ label: "Design team" }) });
    expect(await rename.json()).toEqual({ id: serverId, account_label: "Design team", service: "figma" });
    fetcher.mockResolvedValueOnce(json({ name: "Scoped file" }));
    const read = await routes.request("/read-call", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ service: "figma", action: "get_file", label: "Design team", params: { fileKey: "design_1", depth: 2 } }) });
    expect(await read.json()).toMatchObject({ data: { name: "Scoped file" } });
    expect(String(fetcher.mock.calls[1][0])).toBe("https://api.figma.com/v1/files/design_1?depth=2");
    expect(new Headers(fetcher.mock.calls[1][1]?.headers).get("authorization")).toBe("Bearer access-token");

    now = new Date(now.getTime() + 70_000);
    fetcher.mockResolvedValueOnce(json({ access_token: "renewed-token", expires_in: 90, token_type: "bearer" }));
    expect((await routes.request(`/${serverId}/refresh`, { method: "POST" })).status).toBe(200);
    expect(String(fetcher.mock.calls[2][0])).toBe("https://api.figma.com/v1/oauth/refresh");
    expect((await routes.request(`/${serverId}`, { method: "DELETE" })).status).toBe(200);
    expect(broadcast).toHaveBeenCalledWith({ type: "integration:disconnected", service: "figma", id: serverId });
    expect(await (await routes.request("/")).json()).toEqual([]);
  });

  it("recognizes the same Figma account after a reconnect that finishes between Settings polls", async () => {
    const { oauth, connect, routes } = fixture();
    const authorize = async () => {
      const consent = new URL((await (await connect()).json()).url);
      fetcher.mockResolvedValueOnce(json({ user_id_string: figmaUserId, access_token: "access-token", refresh_token: "refresh-token", expires_in: 600, token_type: "bearer" }));
      return oauth.complete(consent.searchParams.get("state")!, "test-code");
    };
    const { serverId } = await authorize();
    const before = parseConnectedIntegrations(await (await routes.request("/")).json());
    expect(before).toMatchObject([{ id: serverId, service: "figma", status: "active" }]);
    expect(await authorize()).toEqual({ serverId });
    const after = parseConnectedIntegrations(await (await routes.request("/")).json());
    expect(hasCompletedIntegrationConnection(before, "figma", after)).toBe(true);

    now = new Date(now.getTime() + 60_000);
    fetcher.mockResolvedValueOnce(json({ access_token: "renewed-token", expires_in: 600, token_type: "bearer" }));
    expect((await routes.request(`/${serverId}/refresh`, { method: "POST" })).status).toBe(200);
    const afterRefresh = parseConnectedIntegrations(await (await routes.request("/")).json());
    expect(afterRefresh).toEqual(after);
    expect(hasCompletedIntegrationConnection(after, "figma", afterRefresh)).toBe(false);
  });

  it("keeps the existing Figma grant usable while reconnect consent is pending or abandoned", async () => {
    const { oauth, routes, connect } = fixture();
    const startConsent = async () => new URL((await (await connect()).json()).url).searchParams.get("state")!;
    const grant = (accessToken: string) => json({ user_id_string: figmaUserId, access_token: accessToken,
      refresh_token: "refresh-token", expires_in: 3600, token_type: "bearer" });
    const initial = await startConsent();
    fetcher.mockResolvedValueOnce(grant("original-token"));
    const { serverId } = await oauth.complete(initial, "original-code");
    const pending = await startConsent();

    fetcher.mockResolvedValueOnce(json({ name: "File while reconnecting" }));
    const read = () => routes.request("/read-call", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ service: "figma", action: "get_file", label: "Figma", connectionId: serverId, params: { fileKey: "design_1" } }) });
    expect(await (await read()).json()).toMatchObject({ data: { name: "File while reconnecting" } });
    expect(new Headers(fetcher.mock.calls.at(-1)?.[1]?.headers).get("authorization")).toBe("Bearer original-token");

    fetcher.mockResolvedValueOnce(json({ access_token: "refreshed-token", expires_in: 3600, token_type: "bearer" }));
    expect((await routes.request(`/${serverId}/refresh`, { method: "POST" })).status).toBe(200);
    fetcher.mockResolvedValueOnce(grant("reauthorized-token"));
    expect(await oauth.complete(pending, "reconnect-code")).toEqual({ serverId });

    const abandoned = await startConsent();
    now = new Date(now.getTime() + 11 * 60 * 1000);
    await expect(oauth.complete(abandoned, "abandoned-code")).rejects.toMatchObject({ code: "invalid" });
    fetcher.mockResolvedValueOnce(json({ name: "File after abandoned reconnect" }));
    expect(await (await read()).json()).toMatchObject({ data: { name: "File after abandoned reconnect" } });
    expect(new Headers(fetcher.mock.calls.at(-1)?.[1]?.headers).get("authorization")).toBe("Bearer reauthorized-token");
    expect(fetcher).toHaveBeenCalledTimes(5);
  });

  it("keeps the original Figma grant when the reconnect token exchange fails", async () => {
    const { oauth, routes, connect } = fixture();
    const consent = async () => new URL((await (await connect()).json()).url).searchParams.get("state")!;
    const initial = await consent();
    fetcher.mockResolvedValueOnce(json({ user_id_string: figmaUserId, access_token: "original-token",
      refresh_token: "original-refresh", expires_in: 3600, token_type: "bearer" }));
    const { serverId } = await oauth.complete(initial, "original-code");
    const inventory = async () => parseConnectedIntegrations(await (await routes.request("/")).json());
    const before = await inventory();
    const reconnect = await consent();

    fetcher.mockResolvedValueOnce(new Response(null, { status: 503 }));
    await expect(oauth.complete(reconnect, "reconnect-code")).rejects.toMatchObject({ code: "provider" });
    expect(await inventory()).toEqual(before);
    await expect(oauth.complete(reconnect, "reconnect-code")).rejects.toMatchObject({ code: "invalid" });

    fetcher.mockResolvedValueOnce(json({ name: "File after failed reconnect" }));
    const result = await routes.request("/read-call", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ service: "figma", action: "get_file", label: "Figma", connectionId: serverId, params: { fileKey: "design_1" } }) });
    expect(await result.json()).toMatchObject({ data: { name: "File after failed reconnect" } });
    expect(new Headers(fetcher.mock.calls.at(-1)?.[1]?.headers).get("authorization")).toBe("Bearer original-token");
    expect(fetcher).toHaveBeenCalledTimes(3);
  });

  it.each([false, true])("preserves the account binding across a switched-provider reconnect (prior rejection: %s)", async (rejected) => {
    const { oauth, broker, connect, routes } = fixture();
    const authorize = async (providerId: string, accessToken: string) => {
      const consent = new URL((await (await connect()).json()).url);
      fetcher.mockResolvedValueOnce(json({ user_id_string: providerId, access_token: accessToken,
        refresh_token: "refresh-token", expires_in: 600, token_type: "bearer" }));
      return oauth.complete(consent.searchParams.get("state")!, "test-code");
    };
    const { serverId } = await authorize(figmaUserId, "original-token");
    const action = { userId, connectionId: serverId, actionId: "get_file", params: { fileKey: "design_1" } };
    if (rejected) {
      fetcher.mockResolvedValueOnce(new Response(null, { status: 401 }));
      await expect(broker.callApproved(action)).rejects.toMatchObject({ code: "expired" });
    }
    const before = parseConnectedIntegrations(await (await routes.request("/")).json());

    await expect(authorize("999999999999999998", "different-user-token")).rejects.toMatchObject({ code: "account_mismatch" });
    const after = parseConnectedIntegrations(await (await routes.request("/")).json());
    expect(after).toEqual(before);

    if (!rejected) {
      fetcher.mockResolvedValueOnce(json({ name: "Original account file" }));
      await expect(broker.callApproved(action)).resolves.toEqual({ name: "Original account file" });
      expect(new Headers(fetcher.mock.calls.at(-1)?.[1]?.headers).get("authorization")).toBe("Bearer original-token");
    }
    await expect(authorize(figmaUserId, "replacement-token")).resolves.toEqual({ serverId });
  });

  it("keeps a legacy grant usable and refuses to replace it without the original Figma identity", async () => {
    const { oauth, broker, routes, connect } = fixture();
    const consent = async () => new URL((await (await connect()).json()).url).searchParams.get("state")!;
    const original = await consent();
    fetcher.mockResolvedValueOnce(json({ user_id_string: figmaUserId, access_token: "original-token",
      refresh_token: "original-refresh", expires_in: 3600, token_type: "bearer" }));
    const { serverId } = await oauth.complete(original, "original-code");
    const reconnect = await consent();
    const row = await db.getCustomMcpServerForBroker(serverId, userId);
    if (!row?.encrypted_credentials) throw new Error("Missing Figma fixture grant");
    const binding = { userId, serverId };
    const key = Buffer.alloc(32, 42);
    const credential = crypto.decryptCustomMcpCredential<Record<string, unknown>>(row.encrypted_credentials, key, binding);
    delete credential.providerUserId;
    expect(await db.updateCustomMcpServer(serverId, userId, row.revision, {
      expectedEncryptedCredentials: row.encrypted_credentials,
      encryptedCredentials: crypto.encryptCustomMcpCredential(credential, key, binding),
    })).not.toBeNull();

    fetcher.mockResolvedValueOnce(json({ user_id_string: "999999999999999998", access_token: "other-token",
      refresh_token: "other-refresh", expires_in: 3600, token_type: "bearer" }));
    const refusedReconnect = await connect();
    expect(refusedReconnect.status).toBe(409);
    expect(await refusedReconnect.json()).toMatchObject({ code: "figma_disconnect_required" });
    await expect(oauth.complete(reconnect, "different-account-code")).rejects.toMatchObject({ code: "figma_disconnect_required" });
    expect(fetcher).toHaveBeenCalledTimes(1);

    fetcher.mockReset().mockResolvedValueOnce(json({ name: "File from the original account" }));
    await expect(broker.callApproved({ userId, connectionId: serverId, actionId: "get_file", params: { fileKey: "design_1" } }))
      .resolves.toEqual({ name: "File from the original account" });
    expect(new Headers(fetcher.mock.calls[0]?.[1]?.headers).get("authorization")).toBe("Bearer original-token");

    expect((await routes.request(`/${serverId}`, { method: "DELETE" })).status).toBe(200);
    const replacement = await consent();
    fetcher.mockResolvedValueOnce(json({ user_id_string: "999999999999999998", access_token: "other-token",
      refresh_token: "other-refresh", expires_in: 3600, token_type: "bearer" }));
    expect((await oauth.complete(replacement, "new-connection-code")).serverId).not.toBe(serverId);
  });

  it.each(["/call", "/read-call", "/core/call"])("keeps file permissions and throttling actionable through %s", async (path) => {
    const { oauth, broker, connect, routes } = fixture();
    const consent = new URL((await (await connect()).json()).url);
    fetcher.mockResolvedValueOnce(json({ user_id_string: figmaUserId, access_token: "access-token",
      refresh_token: "refresh-token", expires_in: 600, token_type: "bearer" }));
    const { serverId } = await oauth.complete(consent.searchParams.get("state")!, "test-code");
    const file = { fileKey: "design_1" };
    let requestRoutes = routes;
    let requestBody = JSON.stringify({ service: "figma", action: "get_file", label: "Figma", connectionId: serverId, params: file });
    if (path === "/core/call") {
      const projection = { upsert: vi.fn(), remove: vi.fn(), read: vi.fn().mockRejectedValue(new Error("Missing MCP projection")) };
      const raw = new CustomMcpBroker({ db, encryptionKey: Buffer.alloc(32, 42), projection,
        figmaRest: { configured: oauth.configured, call: broker.callApproved } });
      const core = new CoreToolService({ broker: raw, approvals: db });
      requestRoutes = new Hono();
      registerCoreMcpRoutes(requestRoutes, { core, requireUser: async () => userId, allowToolCalls: true });
      const service = (await core.serviceSlugs(userId)).get(serverId)!;
      requestBody = JSON.stringify({ service, tool: "get_file", approvalGranted: false, arguments: file });
    }
    const read = () => requestRoutes.request(path, { method: "POST", headers: { "content-type": "application/json" }, body: requestBody });

    fetcher.mockResolvedValueOnce(Response.json({ privateProviderBody: "internal provider diagnostics" }, { status: 403 }));
    const permission = await read();
    fetcher.mockResolvedValueOnce(Response.json({ privateProviderBody: "internal provider diagnostics" },
      { status: 429, headers: { "retry-after": "73", "x-figma-plan-tier": "pro" } }));
    const throttled = await read();

    expect([permission.status, throttled.status]).toEqual([403, 429]);
    expect(await permission.json()).toEqual({ error: "File access was denied. Check the connected account's permissions." });
    expect(throttled.headers.get("retry-after")).toBe("73");
    expect(throttled.headers.has("x-figma-plan-tier")).toBe(false);
    expect(await throttled.json()).toEqual({ error: "Rate limited by provider. Please try again later.", retry_after: 73 });

    expect(await (await routes.request("/")).json()).toMatchObject([{ id: serverId, status: "active" }]);
    expect(fetcher).toHaveBeenCalledTimes(3);
  });

  it.each([
    ["get_file", { fileKey: "design_1" }, "GET"],
    ["post_comment", { fileKey: "design_1", message: "Review please" }, "POST"],
  ] as const)("requires reconnection after Figma rejects %s without replaying the request", async (actionId, params, method) => {
    const { oauth, broker, connect, routes } = fixture();
    const consent = new URL((await (await connect()).json()).url);
    fetcher.mockResolvedValueOnce(json({ user_id_string: figmaUserId, access_token: "access-token", refresh_token: "refresh-token", expires_in: 600, token_type: "bearer" }));
    const { serverId } = await oauth.complete(consent.searchParams.get("state")!, "test-code");
    fetcher.mockResolvedValueOnce(new Response(null, { status: 401 }));
    const action = { userId, actionId, params, connectionId: serverId };
    await expect(broker.callApproved(action)).rejects.toMatchObject({ code: "expired" });
    expect(await (await routes.request("/")).json()).toMatchObject([{ id: serverId, status: "action_required", scopes: [] }]);
    await expect(broker.callApproved(action)).rejects.toMatchObject({ code: "unavailable" });
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(fetcher.mock.calls[1][1]?.method).toBe(method);
  });

  it("keeps a newer Figma token when an earlier request returns a late rejection", async () => {
    const { oauth, broker, connect, routes } = fixture();
    const consent = new URL((await (await connect()).json()).url);
    fetcher.mockResolvedValueOnce(json({ user_id_string: figmaUserId, access_token: "access-token", refresh_token: "refresh-token", expires_in: 600, token_type: "bearer" }));
    const { serverId } = await oauth.complete(consent.searchParams.get("state")!, "test-code");
    const dispatched = Promise.withResolvers<void>();
    const late = Promise.withResolvers<Response>();
    fetcher.mockImplementationOnce(async () => {
      dispatched.resolve();
      return late.promise;
    });
    const action = { userId, actionId: "get_file", params: { fileKey: "design_1" }, connectionId: serverId };
    const rejection = expect(broker.callApproved(action)).rejects.toMatchObject({ code: "expired" });
    await dispatched.promise;
    fetcher.mockResolvedValueOnce(json({ access_token: "renewed-token", expires_in: 600, token_type: "bearer" }));
    try {
      expect((await routes.request(`/${serverId}/refresh`, { method: "POST" })).status).toBe(200);
    } finally {
      late.resolve(new Response(null, { status: 401 }));
      await rejection;
    }
    expect(await (await routes.request("/")).json()).toMatchObject([{ id: serverId, status: "active" }]);
    fetcher.mockResolvedValueOnce(json({ name: "Design" }));
    await expect(broker.callApproved(action)).resolves.toEqual({ name: "Design" });
    expect(new Headers(fetcher.mock.calls[3][1]?.headers).get("authorization")).toBe("Bearer renewed-token");
  });

  it("exposes the native account to Matrix Core and preserves pending comment approval across token refresh", async () => {
    const { oauth, broker, connect, routes } = fixture();
    const consent = new URL((await (await connect()).json()).url);
    fetcher.mockResolvedValueOnce(json({ user_id_string: figmaUserId, access_token: "access-token", refresh_token: "refresh-token", expires_in: 600, token_type: "bearer" }));
    const { serverId } = await oauth.complete(consent.searchParams.get("state")!, "test-code");
    const projection = { upsert: vi.fn(), remove: vi.fn(), read: vi.fn().mockRejectedValue(new Error("Missing MCP projection")) };
    const raw = new CustomMcpBroker({ db, encryptionKey: Buffer.alloc(32, 42), projection,
      figmaRest: { configured: oauth.configured, call: broker.callApproved } });
    const core = new CoreToolService({ broker: raw, approvals: db });
    try {
      const service = (await core.serviceSlugs(userId)).get(serverId)!;
      const chat = createCustomMcpApprovalRoutes({ db, broker: raw,
        resolvePrincipal: async () => ({ userId, actorId: "clerk_figma", handle: "figma" }),
        verifyDecisionProof: () => false });
      const post = (path: string, body: Record<string, unknown>) => chat.request(path, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
      });
      const lease = await (await post("/runs", { runId: "chat-figma" })).json();
      const readPreparation = await post("/runs/chat-figma/prepare", {
        generation: lease.generation, nativeRequestId: "read-1", service, tool: "get_file", arguments: { fileKey: "design_1" },
      });
      expect(await readPreparation.json()).toEqual({ kind: "allow" });
      const commentPreparation = await post("/runs/chat-figma/prepare", {
        generation: lease.generation, nativeRequestId: "comment-1", service, tool: "post_comment", arguments: { fileKey: "design_1", message: "Review please" },
      });
      expect(await commentPreparation.json()).toMatchObject({ kind: "pending" });
      const client = { userId, actorId: "clerk_figma", entryPoint: "external_mcp" as const, externalClientId: "test-client" };
      const comment = { service, tool: "post_comment", arguments: { fileKey: "design_1", message: "Can we ship this?" } };
      const pending = await core.callTool(client, comment);
      expect(pending.status).toBe("pending_approval");
      if (pending.status !== "pending_approval") throw new Error("Expected a pending comment");
      expect(fetcher).toHaveBeenCalledTimes(1);
      await expect(core.callTool(client, { ...comment, approvalId: pending.approvalId })).rejects.toThrow();
      fetcher.mockResolvedValueOnce(json({ access_token: "renewed-token", expires_in: 600, token_type: "bearer" }));
      expect((await routes.request(`/${serverId}/refresh`, { method: "POST" })).status).toBe(200);
      expect(await db.decideExternalCustomMcpToolApproval({
        userId, approvalId: pending.approvalId, decision: "approve",
      })).toEqual({ status: "approved" });
      fetcher.mockResolvedValueOnce(json({ id: "comment-1" }));
      expect(await core.callTool(client, { ...comment, approvalId: pending.approvalId })).toMatchObject({ status: "ok" });
      expect(fetcher.mock.calls[2][0].toString()).toBe("https://api.figma.com/v1/files/design_1/comments");
      expect(new Headers(fetcher.mock.calls[2][1]?.headers).get("authorization")).toBe("Bearer renewed-token");
      expect(JSON.parse(String(fetcher.mock.calls[2][1]?.body))).toEqual({ message: "Can we ship this?" });
      await expect(core.callTool(client, { ...comment, approvalId: pending.approvalId })).rejects.toThrow();
      expect(fetcher).toHaveBeenCalledTimes(3);
      const cancelledComment = { ...comment, arguments: { ...comment.arguments, message: "Cancel this comment" } };
      const secondApproval = await core.callTool(client, cancelledComment);
      if (secondApproval.status !== "pending_approval") throw new Error("Expected a pending comment");
      await db.decideExternalCustomMcpToolApproval({ userId, approvalId: secondApproval.approvalId, decision: "approve" });
      const controller = new AbortController();
      now = new Date(now.getTime() + 610_000);
      fetcher.mockImplementationOnce(async () => {
        controller.abort();
        return json({ access_token: "refreshed-token", expires_in: 600, token_type: "bearer" });
      });
      fetcher.mockResolvedValueOnce(json({ id: "unexpected-comment" }));
      await expect(core.callTool(client, {
        ...cancelledComment, approvalId: secondApproval.approvalId, signal: controller.signal,
      })).rejects.toThrow();
      expect(fetcher).toHaveBeenCalledTimes(4);
      fetcher.mockReset();
      const revokedComment = await core.callTool(client, comment);
      if (revokedComment.status !== "pending_approval") throw new Error("Expected a pending comment");
      fetcher.mockResolvedValueOnce(json({
        access_token: "read-only-token", expires_in: 600, token_type: "bearer", scope: "file_content:read",
      }));
      expect((await routes.request(`/${serverId}/refresh`, { method: "POST" })).status).toBe(200);
      expect(await db.decideExternalCustomMcpToolApproval({
        userId, approvalId: revokedComment.approvalId, decision: "approve",
      })).toBeNull();
      expect(fetcher).toHaveBeenCalledTimes(1);
      expect(projection.upsert).not.toHaveBeenCalled();
      expect(projection.read).not.toHaveBeenCalled();
    } finally {
      await raw.shutdown();
    }
  });

  it("does not dispatch an approved comment if refresh narrows a different permission", async () => {
    const { oauth, broker, connect } = fixture();
    const consent = new URL((await (await connect()).json()).url);
    fetcher.mockResolvedValueOnce(json({ user_id_string: figmaUserId, access_token: "old", refresh_token: "refresh",
      expires_in: 60, token_type: "bearer" }));
    const { serverId } = await oauth.complete(consent.searchParams.get("state")!, "fixture-code");
    const projection = { upsert: vi.fn(), remove: vi.fn(), read: vi.fn().mockResolvedValue(null) };
    const raw = new CustomMcpBroker({ db, encryptionKey: Buffer.alloc(32, 42), projection,
      figmaRest: { configured: oauth.configured, call: broker.callApproved } });
    try {
      const core = new CoreToolService({ broker: raw, approvals: db });
      const client = { userId, actorId: "clerk_figma", entryPoint: "external_mcp" as const, externalClientId: "test-client" };
      const service = (await core.serviceSlugs(userId)).get(serverId)!;
      const comment = { service, tool: "post_comment", arguments: { fileKey: "design_1", message: "One revision only" } };
      const approve = async () => {
        const pending = await core.callTool(client, comment);
        if (pending.status !== "pending_approval") throw new Error("Expected a fresh approval");
        const { approvalId } = pending;
        await db.decideExternalCustomMcpToolApproval({ userId, approvalId, decision: "approve" });
        return { ...comment, approvalId };
      };
      const first = await approve();
      now = new Date(now.getTime() + 61_000);
      fetcher.mockResolvedValueOnce(json({ access_token: "narrower", expires_in: 600, token_type: "bearer",
        scope: "file_comments:write" }));
      fetcher.mockResolvedValueOnce(json({ id: "newly-approved" }));
      await expect(core.callTool(client, first)).rejects.toThrow();
      await expect(core.callTool(client, first)).rejects.toThrow();
      expect(fetcher).toHaveBeenCalledTimes(2);
      await expect(core.callTool(client, await approve())).resolves.toMatchObject({ status: "ok" });
      expect(fetcher).toHaveBeenCalledTimes(3);
    } finally {
      await raw.shutdown();
    }
  });

  it("rejects a late callback after the owner removes the pending connection", async () => {
    const { oauth, routes, connect } = fixture();
    const consent = new URL((await (await connect()).json()).url);
    const [pending] = await (await routes.request("/")).json();
    expect((await routes.request(`/${pending.id}`, { method: "DELETE" })).status).toBe(200);
    await expect(oauth.complete(consent.searchParams.get("state")!, "late-code")).rejects.toThrow();
    expect(fetcher).not.toHaveBeenCalled();
  });
});
