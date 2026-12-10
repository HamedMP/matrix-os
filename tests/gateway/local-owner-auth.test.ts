import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { chmod, lstat, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { createServer, request, type IncomingHttpHeaders, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { getRequestListener } from "@hono/node-server";
import { createNodeWebSocket } from "@hono/node-ws";
import { Hono } from "hono";
import WebSocket from "ws";
import { LocalComputerBootstrapIdentitySchema } from "@matrix-os/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createLocalOwnerAuth } from "../../packages/gateway/src/local-profile/owner-auth.js";
import { createPrivateGatewayListener } from "../../packages/gateway/src/local-profile/private-listener.js";
import { registerGatewayAccessMiddleware } from "../../packages/gateway/src/server/access-middleware.js";
import { isHumanCaller } from "../../packages/gateway/src/server/agents-routes.js";
import {
  getOptionalRequestPrincipal, isInteractiveOwnerPrincipal, markAuthContextReady, requireRequestPrincipal,
} from "../../packages/gateway/src/request-principal.js";

const ownerId = "local-5b13c038-abff-4046-b47f-e749899a9d8e";
const bearer = randomBytes(32).toString("base64url");
const authorized = { Authorization: `Bearer ${bearer}` };
const close: Array<() => Promise<void>> = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  for (const dispose of close.splice(0).reverse()) await dispose();
});

async function listen(server: Server, target: string | number) {
  const ready = once(server, "listening");
  if (typeof target === "string") server.listen(target);
  else server.listen(target, "127.0.0.1");
  await ready;
  close.push(() => new Promise(resolve => {
    server.close(() => resolve());
    server.closeAllConnections();
  }));
}

async function fixture() {
  const directory = await mkdtemp(join(await realpath(tmpdir()), "mx-local-auth-"));
  close.push(() => rm(directory, { recursive: true, force: true }));
  const run = join(directory, "run");
  await mkdir(run, { mode: 0o700 });
  const socketPath = join(run, "gateway.sock");
  const app = new Hono();
  const { injectWebSocket, upgradeWebSocket } = createNodeWebSocket({ app });
  const handler = getRequestListener(app.fetch);
  const local = createPrivateGatewayListener(handler);
  const ownerAuth = createLocalOwnerAuth({ ownerId, bearer, isPrivateRequest: local.isPrivateRequest });
  registerGatewayAccessMiddleware(app, { localOwnerAuth: ownerAuth, authToken: "hosted_token",
    auth: {}, devAppAuthBypass: false, resolveAllowedOrigin: origin => origin });
  app.get("/health", c => c.json({ state: "ready" }));
  app.get("/health/ready", c => c.json({ private: true }));
  app.get("/api/files/sample", c => c.text("Owner content"));
  app.get("/api/agents/owner", c => c.json({ localHuman: isHumanCaller(c, requireRequestPrincipal, { NODE_ENV: "production" }) }));
  app.get("/api/projects", c => {
    const principal = requireRequestPrincipal(c);
    return c.json({ principal, localOwner: isInteractiveOwnerPrincipal(c, principal, { allowLocalOwner: true }),
      platformOwner: isInteractiveOwnerPrincipal(c, principal) });
  });
  const upgrades = vi.fn();
  app.get("/ws/chat", upgradeWebSocket(c => {
    const principal = requireRequestPrincipal(c);
    upgrades();
    return { onOpen(_event, ws) { ws.send(JSON.stringify(principal)); ws.close(); } };
  }));
  injectWebSocket(local.server);
  const foreign = createServer(handler);
  injectWebSocket(foreign);
  await local.listen(directory, socketPath);
  close.push(() => new Promise(resolve => {
    local.server.close(() => resolve());
    local.server.closeAllConnections();
  }));
  await listen(foreign, 0);
  const port = (foreign.address() as AddressInfo).port;
  const headersFor = (headers: IncomingHttpHeaders) => ({ Host: "localhost", ...headers });
  const http = (path: string, headers: IncomingHttpHeaders = {}, form: "private" | "foreign" = "private", method = "GET") =>
    new Promise<{ status: number | undefined; text: string }>((resolve, reject) => {
      const req = request({ ...(form === "private" ? { socketPath } : { port, hostname: "127.0.0.1" }),
        path, method, headers: headersFor(headers), signal: AbortSignal.timeout(2_000) }, response => {
        response.setEncoding("utf8");
        let text = "";
        response.on("data", chunk => { text += chunk; });
        response.on("end", () => resolve({ status: response.statusCode, text }));
        response.on("error", reject);
      });
      req.on("error", reject);
      req.end();
    });
  const websocket = (headers: IncomingHttpHeaders = {}, form: "private" | "foreign" = "private", suffix = "") =>
    new Promise<string | number>((resolve, reject) => {
      const url = form === "private" ? `ws+unix://${socketPath}:/ws/chat${suffix}` : `ws://127.0.0.1:${port}/ws/chat${suffix}`;
      const ws = new WebSocket(url, { headers: headersFor(headers), handshakeTimeout: 2_000 });
      close.push(async () => ws.terminate());
      ws.once("message", data => resolve(String(data)));
      ws.once("unexpected-response", (_request, response) => {
        response.resume();
        resolve(response.statusCode ?? 0);
        ws.terminate();
      });
      ws.once("error", reject);
    });
  return { app, http, websocket, upgrades, directory, run, socketPath, local };
}

describe("private local owner authentication", () => {
  it("binds the local owner to the accepted connection on HTTP and WebSocket", async () => {
    const { http, websocket, upgrades, local, socketPath } = await fixture();
    expect(local.server.address()).toBe(socketPath);
    expect((await lstat(socketPath)).mode & 0o777).toBe(0o600);
    const result = await http("/api/projects", authorized);
    expect(result.status).toBe(200);
    const principal = { userId: ownerId, source: "local-owner" };
    expect(JSON.parse(result.text)).toEqual({ principal, localOwner: true, platformOwner: false });
    expect(JSON.parse(String(await websocket(authorized)))).toEqual(principal);
    expect(upgrades).toHaveBeenCalledOnce();
    expect((await http("/api/projects", authorized, "foreign")).status).toBe(401);
    expect(await http("/api/agents/owner", authorized)).toEqual({ status: 200, text: '{"localHuman":true}' });
  });

  it("refuses an unsafe directory or conflicting socket path before binding", async () => {
    const directory = await mkdtemp(join(await realpath(tmpdir()), "mx-local-path-"));
    close.push(() => rm(directory, { recursive: true, force: true }));
    const run = join(directory, "run");
    await mkdir(run, { mode: 0o700 });
    const socketPath = join(run, "gateway.sock");
    const local = createPrivateGatewayListener((_request, response) => response.end());
    await expect(local.listen(directory, join(directory, "gateway.sock"))).rejects.toThrow();
    await chmod(run, 0o755);
    await expect(local.listen(directory, socketPath)).rejects.toThrow();
    expect(local.server.listening).toBe(false);
    await chmod(run, 0o700);
    await writeFile(socketPath, "unexpected occupant");
    await expect(local.listen(directory, socketPath)).rejects.toThrow();
    expect((await lstat(socketPath)).isFile()).toBe(true);
    await rm(socketPath);
    await symlink(join(run, "missing"), socketPath);
    await expect(local.listen(directory, socketPath)).rejects.toThrow();
    expect((await lstat(socketPath)).isSymbolicLink()).toBe(true);
    expect(local.server.listening).toBe(false);
  });

  it("refuses missing, wrong, forwarded, foreign-Origin and foreign-Host requests before route admission", async () => {
    const { http, websocket, upgrades } = await fixture();
    for (const headers of [{}, { Authorization: `Bearer ${"A".repeat(43)}` },
      { ...authorized, "x-platform-user-id": "user_foreign" },
      { ...authorized, "x-matrix-clerk-user-id": "user_foreign" },
      { ...authorized, "x-forwarded-host": "localhost" }, { ...authorized, Origin: "https://foreign.example" },
      { ...authorized, Host: "foreign.example" }]) {
      expect((await http("/api/projects", headers)).status).toBe(401);
      expect(await websocket(headers)).toBe(401);
    }
    expect(await websocket(authorized, "foreign")).toBe(401);
    expect(await websocket({}, "private", `?token=${bearer}`)).toBe(401);
    expect(upgrades).not.toHaveBeenCalled();
  });

  it("allows only the private health read without bearer authority", async () => {
    const { app, http } = await fixture();
    expect(await http("/health")).toEqual({ status: 200, text: '{"state":"ready"}' });
    expect((await http("/health", {}, "foreign")).status).toBe(401);
    expect((await http("/health", {}, "private", "POST")).status).toBe(401);
    expect((await http("/health/config")).status).toBe(401);
    expect((await http("/health/ready", { Authorization: "Bearer hosted_token" })).status).toBe(401);
    expect((await http("/api/files/sample", { "Service-Worker": "script" })).status).toBe(401);
    expect((await app.request("/api/projects", { headers: { Host: "localhost", ...authorized } },
      { incoming: { socket: { remoteAddress: "127.0.0.1" } } })).status).toBe(401);
  });

  it("refuses invalid bootstrap identity or weak bearer and ignores a configured local-looking owner without proof", async () => {
    expect(() => createLocalOwnerAuth({ ownerId: "local-5b13c038-abff-1046-b47f-e749899a9d8e", bearer,
      isPrivateRequest: () => true })).toThrow();
    expect(() => createLocalOwnerAuth({ ownerId, bearer: "too-short", isPrivateRequest: () => true })).toThrow();
    const app = new Hono();
    app.get("/", c => {
      markAuthContextReady(c);
      const configured = getOptionalRequestPrincipal(c, { configuredUserId: ownerId, isTrustedSingleUserGateway: true });
      const claimed = isInteractiveOwnerPrincipal(c, { userId: ownerId, source: "local-owner" }, { allowLocalOwner: true });
      return c.json({ configured, claimed });
    });
    expect(await (await app.request("/")).json()).toEqual({ configured: null, claimed: false });
  });

  it("fails closed at startup for a local profile with hosted auth or a dev bypass variable", () => {
    vi.stubEnv("MATRIX_PROFILE", "local");
    expect(() => registerGatewayAccessMiddleware(new Hono(), { authToken: "hosted_token", auth: {},
      devAppAuthBypass: false, resolveAllowedOrigin: origin => origin })).toThrow("Local computer authentication is required");
    for (const name of ["MATRIX_DEV_APP_AUTH_BYPASS", "MATRIX_AUTH_ALLOW_INSECURE_DEV"]) {
      vi.stubEnv(name, "0");
      expect(() => createLocalOwnerAuth({ ownerId, bearer, isPrivateRequest: () => true })).toThrow();
      vi.stubEnv(name, undefined);
    }
  });

  it("accepts only the unlinked identity shape on the bootstrap descriptor", () => {
    expect(LocalComputerBootstrapIdentitySchema.safeParse({ ownerId, runtimeSlot: "local" }).success).toBe(true);
    for (const fields of [{ runtimeSlot: "owned-12345678" }, { machineId: "enrolled_machine" }, { ownerId: "user_fake" }]) {
      expect(LocalComputerBootstrapIdentitySchema.safeParse({ ownerId, runtimeSlot: "local", ...fields }).success).toBe(false);
    }
  });
});
