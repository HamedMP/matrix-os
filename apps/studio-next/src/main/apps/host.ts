// Gateway apps (Docs, Sheets, Calendar, Mail, ...) inside Studio, with `window.MatrixOS`.
//
// Each app runs as the top document of a `<webview>` in its own origin,
// `studio-app://<slug>.<computer>/apps/<slug>/`, in the `persist:studio-apps` partition.
// This handler is the app's only way out:
//   /apps/<slug>/**          GET from that computer's gateway (bearer added here), HTML gets the bridge
//   /__studio/bridge.js      the web shell's bridge script, plus a shim that answers it in-page
//   /__studio/bridge-fetch   one bridge request: allowlisted, app identity bound from the origin
//   /__studio/bridge-data    readData / writeData
// Everything else is 404. The app never sees the bearer; the origin, not the request, names the app.
import { appTargetFromHost, type AppTarget } from "../../shared/apps";
import { AppIntentSchema, type AppIntent } from "../../shared/window-channels";
import { buildBridgeScript, prepareBridgeFetchRequest, appBridgeTimeoutMs, readAppBridgeResponse } from "./shell-bridge";

const MAX_BRIDGE_BODY = 12 * 1024 * 1024;
const MAX_DATA_BODY = 256 * 1024;

/** The app's own CSP minus `sandbox` (its origin already isolates it) and `frame-ancestors` (it is a top document). */
export function appCsp(header: string | null): string | null {
  if (!header) return null;
  const kept = header.split(";").map((part) => part.trim()).filter((part) => part && !/^(?:sandbox|frame-ancestors)(?:\s|$)/i.test(part));
  return kept.length > 0 ? kept.join("; ") : null;
}

/** Puts the bridge script first in <head>, so `window.MatrixOS` exists before the app's own scripts. */
export function injectBridge(html: string): string {
  const tag = '<script src="/__studio/bridge.js"></script>';
  const head = /<head(\s[^>]*)?>/i.exec(html);
  if (head) return `${html.slice(0, head.index + head[0].length)}${tag}${html.slice(head.index + head[0].length)}`;
  return `${tag}${html}`;
}

/**
 * The page-side shim: the shell's bridge posts its requests to `window.parent`, which for a top
 * document is the page itself. The shim answers them through this origin's `/__studio/` routes.
 */
export const BRIDGE_SHIM = String.raw`(function(){
  if (window.parent !== window) return;
  function post(path, body, timeoutMs) {
    return fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs) })
      .then(function(r) { return r.ok ? r.json() : { ok: false }; });
  }
  function reply(port, promise) {
    promise.then(function(value) { port.postMessage(value); }, function() { port.postMessage({ ok: false }); })
      .then(function() { port.close(); });
  }
  window.addEventListener("message", function(event) {
    var data = event.data;
    if (event.source !== window || !data || typeof data.type !== "string" || !event.ports || !event.ports[0]) return;
    var port = event.ports[0];
    if (data.type === "os:bridge-fetch") reply(port, post("/__studio/bridge-fetch", data.payload, 120000));
    else if (data.type === "os:read-data") reply(port, post("/__studio/bridge-data", { action: "read", key: data.payload && data.payload.key }, 15000));
    else if (data.type === "os:write-data") reply(port, post("/__studio/bridge-data", { action: "write", key: data.payload && data.payload.key, value: data.payload && data.payload.value }, 15000));
    else if (data.type === "os:collaboration-request") { port.postMessage({ ok: false }); port.close(); }
  });
  // Intents without a reply port: open another app, ask an agent, navigate.
  var intents = { "os:open-app": "open-app", "os:generate": "generate", "os:navigate": "navigate" };
  window.addEventListener("message", function(event) {
    var data = event.data;
    if (event.source !== window || !data || !intents[data.type] || !data.payload) return;
    fetch("/__studio/intent", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ type: intents[data.type], payload: data.payload }), signal: AbortSignal.timeout(5000) })
      .catch(function() { console.warn("[MatrixOS bridge] intent not delivered"); });
  });
})();
`;

/** An intent from the page, bounded; the app and computer come from the origin. */
export function appIntentFrom(target: AppTarget, input: unknown): AppIntent | null {
  const { type, payload } = (input ?? {}) as { type?: unknown; payload?: Record<string, unknown> };
  if (!payload || typeof payload !== "object") return null;
  const base = { app: target.slug, computer: target.computer };
  const candidate = type === "open-app" ? { ...base, type, name: payload.name, path: payload.path }
    : type === "generate" ? { ...base, type, context: payload.context }
      : type === "navigate" ? { ...base, type, route: payload.route, ...(payload.context === undefined ? {} : { context: payload.context }) }
        : null;
  const parsed = AppIntentSchema.safeParse(candidate);
  return parsed.success ? parsed.data : null;
}

export interface AppHostDeps {
  gatewayOrigin(): string;
  bearer(): Promise<string>;
  fetch(url: string, init: RequestInit): Promise<Response>;
  /** A page asked the host to open an app, ask an agent or navigate. */
  onIntent?(intent: AppIntent): void;
}

async function readLimited(request: Request, limit: number): Promise<unknown> {
  const text = await request.text();
  if (text.length > limit) throw new Error("request too large");
  return JSON.parse(text);
}

const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

export function createAppHost(deps: AppHostDeps) {
  const gatewayUrl = (computer: string, path: string): string => {
    const url = new URL(path, deps.gatewayOrigin());
    if (computer !== "primary") url.searchParams.set("runtime", computer);
    return url.toString();
  };
  const authorized = async (init: RequestInit = {}): Promise<RequestInit> => {
    const headers = new Headers(init.headers);
    headers.set("authorization", `Bearer ${await deps.bearer()}`);
    return { ...init, headers, redirect: "error" };
  };

  async function serveApp(target: AppTarget, url: URL, request: Request): Promise<Response> {
    if (request.method !== "GET" && request.method !== "HEAD") return new Response("Not allowed", { status: 405 });
    const upstream = await deps.fetch(gatewayUrl(target.computer, `${url.pathname}${url.search}`), await authorized({
      method: request.method, signal: AbortSignal.timeout(30_000), headers: { accept: request.headers.get("accept") ?? "*/*" },
    }));
    const headers = new Headers();
    for (const name of ["content-type", "cache-control", "etag", "last-modified"]) {
      const value = upstream.headers.get(name);
      if (value) headers.set(name, value);
    }
    const csp = appCsp(upstream.headers.get("content-security-policy"));
    if (csp) headers.set("content-security-policy", csp);
    if (!upstream.ok) return new Response(upstream.status === 404 ? "Not found" : "Unavailable", { status: upstream.status === 404 ? 404 : 502 });
    if ((headers.get("content-type") ?? "").includes("text/html") && request.method === "GET") {
      return new Response(injectBridge(await upstream.text()), { status: 200, headers });
    }
    return new Response(upstream.body, { status: upstream.status, headers });
  }

  async function bridgeFetch(target: AppTarget, request: Request): Promise<Response> {
    const payload = await readLimited(request, MAX_BRIDGE_BODY);
    const bound = prepareBridgeFetchRequest(target.slug, payload);
    if (bound.url === "/api/integrations") return json({ ok: false, status: 403, body: null });
    const response = await deps.fetch(gatewayUrl(target.computer, bound.url), await authorized({
      method: bound.init.method ?? "GET",
      ...(bound.init.headers ? { headers: bound.init.headers } : {}),
      ...(bound.init.body !== undefined && bound.init.body !== null ? { body: bound.init.body } : {}),
      signal: AbortSignal.timeout(appBridgeTimeoutMs(bound.url)),
    }));
    const body = await readAppBridgeResponse(response, bound);
    return json({ ok: response.ok, status: response.status, body: response.ok ? body : null });
  }

  async function bridgeData(target: AppTarget, request: Request): Promise<Response> {
    const input = await readLimited(request, MAX_DATA_BODY) as { action?: unknown; key?: unknown; value?: unknown };
    if ((input.action !== "read" && input.action !== "write") || typeof input.key !== "string" || input.key.length > 256) return json({ ok: false }, 400);
    if (input.action === "write" && typeof input.value !== "string") return json({ ok: false }, 400);
    const response = await deps.fetch(gatewayUrl(target.computer, "/api/bridge/data"), await authorized({
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: input.action, app: target.slug, key: input.key, ...(input.action === "write" ? { value: input.value } : {}) }),
      signal: AbortSignal.timeout(10_000),
    }));
    if (!response.ok) { await response.body?.cancel(); return json({ ok: false }); }
    const body = await readAppBridgeResponse(response, { url: "/api/bridge/data", init: {} }) as { value?: unknown };
    return json({ ok: true, value: input.action === "read" ? body?.value : undefined });
  }

  return {
    async handle(request: Request): Promise<Response> {
      const url = new URL(request.url);
      const target = appTargetFromHost(url.host);
      if (!target) return new Response("Not found", { status: 404 });
      try {
        if (url.pathname === "/__studio/bridge.js" && request.method === "GET") {
          const script = `${BRIDGE_SHIM}\n${buildBridgeScript(target.slug, undefined, undefined, null, {})}`;
          return new Response(script, { headers: { "content-type": "text/javascript", "cache-control": "no-store" } });
        }
        if (url.pathname === "/__studio/bridge-fetch" && request.method === "POST") return await bridgeFetch(target, request);
        if (url.pathname === "/__studio/bridge-data" && request.method === "POST") return await bridgeData(target, request);
        if (url.pathname === "/__studio/intent" && request.method === "POST") {
          const intent = appIntentFrom(target, await readLimited(request, 16 * 1024));
          if (!intent) return json({ ok: false }, 400);
          deps.onIntent?.(intent);
          return json({ ok: true });
        }
        if (url.pathname === `/apps/${target.slug}` || url.pathname.startsWith(`/apps/${target.slug}/`)) {
          if (url.pathname.includes("..") || url.pathname.includes("%2e") || url.pathname.includes("%2E")) return new Response("Not found", { status: 404 });
          return await serveApp(target, url, request);
        }
        return new Response("Not found", { status: 404 });
      } catch (error: unknown) {
        console.warn("[apps] request failed:", url.pathname.slice(0, 64), error instanceof Error ? error.name : "unknown");
        return url.pathname.startsWith("/__studio/bridge-") ? json({ ok: false }) : new Response("Unavailable", { status: 502 });
      }
    },
  };
}
