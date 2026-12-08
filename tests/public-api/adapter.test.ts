import { Hono } from "hono";
import { afterEach, describe, expect, it, vi } from "vitest";
import { markAuthContextReady } from "../../packages/gateway/src/request-principal";
import { defineApiRoute, unbindPublicApi } from "../../packages/gateway/src/public-api/define-route";
import { registerPublicApi } from "../../packages/gateway/src/public-api/register";
import { PUBLIC_API_BODY_LIMIT_BYTES } from "../../packages/gateway/src/public-api/routes";

const ON = { NODE_ENV: "test", MATRIX_FLAGS: "studio_v2,studio_v2_api" };
const WS = `tws_${"a".repeat(32)}`;
const TAB = `tt_${"b".repeat(32)}`;
const workspace = {
  id: WS, scope: "main", status: "running", internalPath: "/home/matrix/secret",
  tabs: [{ id: TAB, name: "shell", status: "running", cwd: "/home/matrix/secret" }],
};

function gateway(env: Record<string, string> = ON, terminal: unknown = { listWorkspaces: async () => [workspace] }, ownerIds = ["default"]) {
  unbindPublicApi();
  const app = new Hono();
  app.use("*", async (c, next) => { markAuthContextReady(c); await next(); });
  const api = registerPublicApi(app, { env, version: "1.2.3", terminal: terminal as never, terminalOwnerIds: ownerIds });
  return { app, api };
}
const post = (app: Hono, path: string, body?: unknown, init: RequestInit = {}) => app.request(path, {
  method: "POST", headers: { "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }), ...init,
});

afterEach(() => { unbindPublicApi(); vi.restoreAllMocks(); });

describe("POST /api/v1/<operation>", () => {
  it("answers system.describe with flags, version and operations", async () => {
    const response = await post(gateway().app, "/api/v1/system.describe", {});
    expect(response.status).toBe(200);
    const { result } = await response.json() as { result: Record<string, unknown> };
    expect(result).toMatchObject({ apiVersion: 1, server: "gateway", version: "1.2.3", flagSource: "none" });
    expect((result.flags as Record<string, boolean>).studio_v2_api).toBe(true);
    expect(result.operations).toContainEqual({ name: "terminal.tabs.list", kind: "call" });
  });

  // Fault: an internal field (paths) leaks through the public API.
  it("projects output to the contract fields", async () => {
    const response = await post(gateway().app, "/api/v1/terminal.tabs.list", {});
    const text = await response.text();
    expect(response.status).toBe(200);
    expect(text).not.toContain("/home/matrix");
    expect(JSON.parse(text).result.workspaces[0].tabs[0].ref).toEqual({ workspaceId: WS, tabId: TAB });
  });

  it("rejects strict-input violations with a fixed message and no Zod issues", async () => {
    const response = await post(gateway().app, "/api/v1/terminal.tabs.list", { extra: 1 });
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ ok: false, error: { code: "invalid_request", message: "Invalid request" } });
  });

  it("answers 404 for an unknown, host-only or stream operation", async () => {
    const { app } = gateway();
    for (const name of ["made.up", "kernel.submit", "terminal.events"]) expect((await post(app, `/api/v1/${name}`, {})).status, name).toBe(404);
  });

  it("enforces the body limit with 413", async () => {
    const response = await post(gateway().app, "/api/v1/system.describe", { pad: "x".repeat(PUBLIC_API_BODY_LIMIT_BYTES) });
    expect(response.status).toBe(413);
    expect((await response.json()).error.code).toBe("too_large");
  });

  // Fault: a gateway with no terminal runtime answers "not found" as if data were missing.
  it("answers 503 for a missing dependency, not 404", async () => {
    const response = await post(gateway(ON, null).app, "/api/v1/terminal.tabs.list", {});
    expect(response.status).toBe(503);
  });

  it("answers 503 while studio_v2_api is off, and with the kill switch", async () => {
    expect((await post(gateway({ NODE_ENV: "test" }).app, "/api/v1/themes.list", {})).status).toBe(503);
    expect((await post(gateway({ ...ON, MATRIX_PUBLIC_API: "off" }).app, "/api/v1/themes.list", {})).status).toBe(503);
  });

  // Codex P1 (E14): the owner's renderer must still learn the flags to show the disabled state.
  it("still describes the computer to its owner while the API is off", async () => {
    const response = await post(gateway({ ...ON, MATRIX_PUBLIC_API: "off" }).app, "/api/v1/system.describe", {});
    expect(response.status).toBe(200);
    const body = await response.json() as { result: { flags: Record<string, boolean> } };
    expect(body.result.flags.studio_v2_api).toBe(false);
    expect(body.result.flags.studio_v2).toBe(true);
  });

  it("refuses a request a foreign page started", async () => {
    const response = await post(gateway().app, "/api/v1/system.describe", {}, { headers: { "content-type": "application/json", origin: "https://evil.example" } });
    expect(response.status).toBe(403);
  });

  it("serves an OpenAPI document with the bound paths", async () => {
    const response = await gateway().app.request("/api/v1/openapi.json");
    const doc = await response.json() as { openapi: string; paths: Record<string, unknown> };
    expect(doc.openapi).toBe("3.1.0");
    expect(Object.keys(doc.paths)).toEqual(expect.arrayContaining(["/api/v1/system.describe", "/api/v1/terminal.tabs.list", "/api/v1/stream/terminal.events"]));
  });
});

describe("defineApiRoute", () => {
  it("shares validation, gate and projection with /api/v1/<op> and lists the path in OpenAPI", async () => {
    const { app } = gateway();
    defineApiRoute(app, "terminal.tabs.list", { method: "post", path: "/api/terminal-tabs/list" });
    const bad = [await post(app, "/api/v1/terminal.tabs.list", { x: 1 }), await post(app, "/api/terminal-tabs/list", { x: 1 })];
    expect(bad.map((r) => r.status)).toEqual([400, 400]);
    expect(await bad[0]!.json()).toEqual(await bad[1]!.json());
    expect((await post(app, "/api/terminal-tabs/list", {})).status).toBe(200);
    const doc = await (await app.request("/api/v1/openapi.json")).json() as { paths: Record<string, Record<string, unknown>> };
    expect(doc.paths["/api/terminal-tabs/list"]?.post).toBeDefined();
  });

  it("refuses paths inside /api/v1 and operations without a binding", () => {
    const { app } = gateway();
    expect(() => defineApiRoute(app, "terminal.tabs.list", { method: "post", path: "/api/v1/x" })).toThrow();
    expect(() => defineApiRoute(app, "kernel.submit", { method: "post", path: "/api/x" })).toThrow();
  });

  it("fails loudly before the public API is bound", () => {
    unbindPublicApi();
    expect(() => defineApiRoute(new Hono(), "terminal.tabs.list", { method: "post", path: "/api/x" })).toThrow(/before the public API/);
  });
});
