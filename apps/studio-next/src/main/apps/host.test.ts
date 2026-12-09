import { describe, expect, it, vi } from "vitest";
import { appTargetFromHost, appUrl, isAppUrl } from "../../shared/apps";
import { appCsp, createAppHost, injectBridge } from "./host";

function host() {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const fetch = vi.fn(async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    if (url.includes("/apps/docs/") && !url.includes("assets")) {
      return new Response("<!doctype html><html><head><title>Docs</title></head><body></body></html>", {
        headers: { "content-type": "text/html", "content-security-policy": "default-src 'self'; script-src 'self'; frame-ancestors 'self', sandbox allow-scripts" },
      });
    }
    if (url.includes("/api/bridge/query")) return new Response(JSON.stringify({ rows: [] }), { headers: { "content-type": "application/json" } });
    if (url.includes("/api/bridge/data")) return new Response(JSON.stringify({ value: "v" }), { headers: { "content-type": "application/json" } });
    return new Response("nope", { status: 404 });
  });
  return { calls, app: createAppHost({ gatewayOrigin: () => "http://door", bearer: async () => "tok", fetch }) };
}

const post = (url: string, body: unknown) => new Request(url, { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } });

describe("app urls", () => {
  it("names one origin per app and computer", () => {
    expect(appUrl("docs", "primary", { path: "Documents/a.md" })).toBe("studio-app://docs.primary/apps/docs/?path=Documents%2Fa.md");
    expect(appTargetFromHost("docs.owned-9a7e0001")).toEqual({ slug: "docs", computer: "owned-9a7e0001" });
    expect(appUrl("../x", "primary")).toBeNull();
    expect(isAppUrl("studio-app://docs.primary/apps/docs/")).toBe(true);
    expect(isAppUrl("https://docs.primary/")).toBe(false);
  });
});

describe("app document", () => {
  it("puts the bridge first in <head> and drops sandbox/frame-ancestors from the app's CSP", () => {
    expect(injectBridge("<html><head><title>x</title>")).toBe('<html><head><script src="/__studio/bridge.js"></script><title>x</title>');
    expect(appCsp("default-src 'self'; frame-ancestors 'self', sandbox allow-scripts")).toBe("default-src 'self'");
  });

  it("serves the app from its computer with the bearer, bridge injected", async () => {
    const { app, calls } = host();
    const response = await app.handle(new Request("studio-app://docs.owned-9a7e0001/apps/docs/?path=a"));
    expect(await response.text()).toContain('<script src="/__studio/bridge.js"></script>');
    expect(response.headers.get("content-security-policy")).toBe("default-src 'self'; script-src 'self'");
    expect(calls[0]!.url).toBe("http://door/apps/docs/?path=a&runtime=owned-9a7e0001");
    expect(new Headers(calls[0]!.init.headers).get("authorization")).toBe("Bearer tok");
  });

  it("refuses other apps' paths and everything off the allowlist", async () => {
    const { app, calls } = host();
    expect((await app.handle(new Request("studio-app://docs.primary/apps/mail/"))).status).toBe(404);
    expect((await app.handle(new Request("studio-app://docs.primary/api/files/tree"))).status).toBe(404);
    expect((await app.handle(new Request("studio-app://docs.primary/apps/docs/", { method: "POST", body: "x" }))).status).toBe(405);
    expect(calls).toHaveLength(0);
  });

  it("serves the bridge script with window.MatrixOS", async () => {
    const { app } = host();
    const script = await (await app.handle(new Request("studio-app://docs.primary/__studio/bridge.js"))).text();
    expect(script).toContain("window.MatrixOS = {");
    expect(script).toContain("/__studio/bridge-fetch");
  });
});

describe("app intents", () => {
  it("passes open-app and generate to the host with the app named by the origin", async () => {
    const intents: unknown[] = [];
    const app = createAppHost({ gatewayOrigin: () => "http://door", bearer: async () => "tok", fetch: vi.fn(), onIntent: (intent) => intents.push(intent) });
    await app.handle(post("studio-app://docs.primary/__studio/intent", { type: "open-app", payload: { name: "Sheets", path: "apps/sheets/", app: "evil" } }));
    await app.handle(post("studio-app://mail.owned-1/__studio/intent", { type: "generate", payload: { context: "Draft a reply" } }));
    expect(intents).toEqual([
      { type: "open-app", app: "docs", computer: "primary", name: "Sheets", path: "apps/sheets/" },
      { type: "generate", app: "mail", computer: "owned-1", context: "Draft a reply" },
    ]);
    expect((await app.handle(post("studio-app://docs.primary/__studio/intent", { type: "shell", payload: {} }))).status).toBe(400);
  });
});

describe("bridge requests", () => {
  it("binds the app identity from the origin, not the request", async () => {
    const { app, calls } = host();
    const response = await app.handle(post("studio-app://docs.primary/__studio/bridge-fetch", {
      url: "/api/bridge/query",
      init: { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ app: "mail", action: "find", table: "inbox" }) },
    }));
    expect(await response.json()).toEqual({ ok: true, status: 200, body: { rows: [] } });
    expect(JSON.parse(String(calls[0]!.init.body))).toMatchObject({ app: "docs", action: "find" });
  });

  it("refuses bridge URLs outside the allowlist", async () => {
    const { app, calls } = host();
    const response = await app.handle(post("studio-app://docs.primary/__studio/bridge-fetch", { url: "/api/files/tree", init: {} }));
    expect(await response.json()).toEqual({ ok: false });
    expect(calls).toHaveLength(0);
  });

  it("reads and writes app data for this app only", async () => {
    const { app, calls } = host();
    expect(await (await app.handle(post("studio-app://docs.primary/__studio/bridge-data", { action: "read", key: "k" }))).json()).toEqual({ ok: true, value: "v" });
    expect(JSON.parse(String(calls[0]!.init.body))).toEqual({ action: "read", app: "docs", key: "k" });
    expect((await app.handle(post("studio-app://docs.primary/__studio/bridge-data", { action: "drop", key: "k" }))).status).toBe(400);
  });
});
