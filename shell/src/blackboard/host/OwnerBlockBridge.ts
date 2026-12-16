/**
 * The narrowed bridge of an owner-made block (spec 2797 → Owner-made blocks).
 * An app gets the whole `window.MatrixOS`; a block gets only `props` (its
 * bound data), `theme` and `emit(event)` for its manifest's events, plus the
 * plumbing its entry needs (`onProps`, `fail`). Each power the manifest asks
 * for (`db`, `data`, `service`, `integrations`, `proxyFetch`) is added only
 * once the owner approved it in a host-drawn grant prompt; a block imported
 * from the gallery starts with none.
 *
 * The parent side checks every message: it must come from this block's own
 * frame, an event must be one the manifest declares, and a bridge request
 * must map to a granted power before it is sent on with the app's identity.
 */
import { OWNER_BLOCK_CAPABILITIES, type OwnerBlockCapability } from "@matrix-os/contracts/blackboard";
import { readAppBridgeResponse, appBridgeTimeoutMs } from "../../components/app-capability-request";
import { prepareBridgeFetchRequest, resolveBridgeFetchUrl } from "../../components/app-viewer-bridge-request";
import type { ThemeVars } from "../../lib/os-bridge";

/** Narrower than an app frame: scripts only, no forms, popups, downloads or navigation of the shell. */
export const OWNER_BLOCK_SANDBOX = "allow-scripts";

/** What the block's component receives through `props`. */
export interface OwnerBlockFrameProps {
  props: Record<string, unknown>;
  data: Record<string, unknown>;
  width: number;
}

const MAX_EVENT_BYTES = 4 * 1024;
const EVENT_NAME = /^[A-Za-z][A-Za-z0-9_]{0,39}$/;

/** The bridge power a request uses, or null when it is not one a block can be granted. */
export function capabilityForRequest(url: string, init: { method?: unknown; body?: unknown } = {}): OwnerBlockCapability | null {
  if (url === "/api/bridge/query") return "db";
  if (url === "/api/bridge/data") return "data";
  if (url.startsWith("/api/bridge/proxy?url=")) return "proxyFetch";
  if (url !== "/api/bridge/capabilities" || typeof init.body !== "string") return null;
  let kind: unknown;
  try {
    kind = (JSON.parse(init.body) as { kind?: unknown }).kind;
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    return null;
  }
  if (kind === "integrations.call") return "service";
  if (kind === "integrations.list" || kind === "integrations.describe") return "integrations";
  return null;
}

function themeCss(theme: ThemeVars): string {
  const lines = Object.entries(theme)
    .filter(([name, value]) => /^--[A-Za-z0-9-]{1,64}$/.test(name) && typeof value === "string" && !/[;{}<>]/.test(value))
    .map(([name, value]) => `  ${name}: ${value};`);
  return lines.length ? `:root {\n${lines.join("\n")}\n}` : "";
}

/** How a granted power reaches the host: one bridge request per call, bounded and timed out. Absent without grants. */
const REQUESTS = `var pending = 0;
  function call(url, init) {
    return new Promise(function(resolve, reject) {
      if (pending >= 16) { reject(new Error("Request unavailable")); return; }
      pending += 1;
      var channel = new MessageChannel();
      var timer = setTimeout(function() { done(); reject(new Error("Request unavailable")); }, 15000);
      function done() { clearTimeout(timer); pending -= 1; channel.port1.close(); }
      channel.port1.onmessage = function(e) {
        done();
        if (e.data && e.data.ok) resolve(e.data.body); else reject(new Error("Request failed"));
      };
      window.parent.postMessage({ type: "os:bridge-fetch", block: block, app: app, payload: { url: url, init: init } }, "*", [channel.port2]);
    });
  }
  function post(url, body) { return call(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }); }`;

const json = (value: unknown) => JSON.stringify(value).replaceAll("<", "\\u003c");

/** Script source of each power, added only when granted. `call` posts one bridge request to the host. */
const GRANTED: Record<OwnerBlockCapability, string> = {
  db: `function query(body) { return post("/api/bridge/query", body); }
  api.db = {
    find: function(table, opts) { var b = { app: app, action: "find", table: table }; if (opts) { if (opts.where) b.filter = opts.where; if (opts.orderBy) b.orderBy = opts.orderBy; if (opts.limit) b.limit = opts.limit; } return query(b); },
    findOne: function(table, id) { return query({ app: app, action: "findOne", table: table, id: id }); },
    insert: function(table, data) { return query({ app: app, action: "insert", table: table, data: data }); },
    update: function(table, id, data) { return query({ app: app, action: "update", table: table, id: id, data: data }); },
    delete: function(table, id) { return query({ app: app, action: "delete", table: table, id: id }); },
    count: function(table, filter) { return query({ app: app, action: "count", table: table, filter: filter }).then(function(d) { return d.count; }); }
  };`,
  data: `api.readData = function(key) { return post("/api/bridge/data", { action: "read", app: app, key: key }).then(function(d) { return d.value; }); };
  api.writeData = function(key, value) { return post("/api/bridge/data", { action: "write", app: app, key: key, value: value }).then(function() {}); };`,
  service: `api.service = function(service, action, params, label) { return post("/api/bridge/capabilities", { kind: "integrations.call", service: service, action: action, params: params || {}, label: label }); };`,
  integrations: `api.integrations = function() { return post("/api/bridge/capabilities", { kind: "integrations.list" }).then(function(d) { return d.services || []; }); };
  api.describeService = function(service) { return post("/api/bridge/capabilities", { kind: "integrations.describe", service: service }); };`,
  proxyFetch: `api.proxyFetch = function(url) { return call("/api/bridge/proxy?url=" + encodeURIComponent(url), {}).then(function(d) { if (d && d.data !== undefined) return d.data; throw new Error("Request failed"); }); };`,
};

/**
 * The script injected into the block's document. Everything the block can
 * reach is on `api`; nothing of the app bridge exists unless granted.
 */
export function buildOwnerBlockBridgeScript(input: {
  type: string;
  appSlug: string;
  theme: ThemeVars;
  frame: OwnerBlockFrameProps;
  grants: readonly OwnerBlockCapability[];
}): string {
  const grants = OWNER_BLOCK_CAPABILITIES.filter((capability) => input.grants.includes(capability));
  return `(function() {
  var block = ${json(input.type)};
  var app = ${json(input.appSlug)};
  var listeners = [];
  var style = document.createElement("style");
  style.textContent = ${json(themeCss(input.theme))};
  document.head.appendChild(style);
  function send(type, extra) {
    var message = { type: type, block: block };
    for (var key in extra) message[key] = extra[key];
    window.parent.postMessage(message, "*");
  }
  ${grants.length > 0 ? REQUESTS : ""}
  var api = {
    props: ${json(input.frame)},
    theme: ${json(input.theme)},
    emit: function(event, payload) { send("bb:block-emit", { event: String(event), payload: payload === undefined ? {} : payload }); },
    onProps: function(listener) { if (typeof listener === "function" && listeners.length < 8) listeners.push(listener); },
    fail: function() { send("bb:block-fail", {}); }
  };
  ${grants.map((capability) => GRANTED[capability]).join("\n  ")}
  window.addEventListener("message", function(e) {
    if (e.source !== window.parent || !e.data || e.data.block !== block) return;
    if (e.data.type === "bb:block-props") {
      api.props = e.data.props;
      for (var i = 0; i < listeners.length; i++) {
        try { listeners[i](api.props); } catch (err) { send("bb:block-fail", {}); }
      }
    }
  });
  window.MatrixOS = api;
})();`;
}

export interface OwnerBlockMessageContext {
  /** The block's own frame: messages from anywhere else are ignored. */
  frame: MessageEventSource | null;
  type: string;
  appSlug: string;
  gatewayUrl: string;
  /** Event names the manifest declares. */
  events: readonly string[];
  grants: readonly OwnerBlockCapability[];
  onEmit(event: string, payload: unknown): void;
  onFail(): void;
  /** Sends a granted bridge request on (default: the app bridge routes with the block's app identity). */
  forward?(payload: { url: string; init: RequestInit }, port: MessagePort): void;
}

function byteLength(value: unknown): number {
  try {
    return new TextEncoder().encode(JSON.stringify(value) ?? "").length;
  } catch (error) {
    if (error instanceof TypeError || error instanceof RangeError) return Infinity;
    throw error;
  }
}

/** Handles one message from a block's frame. Returns true when it was this block's. */
export function handleOwnerBlockMessage(event: MessageEvent, context: OwnerBlockMessageContext): boolean {
  if (!context.frame || event.source !== context.frame) return false;
  const data = event.data as { type?: unknown; block?: unknown; event?: unknown; payload?: unknown } | null;
  if (!data || typeof data !== "object" || data.block !== context.type) return false;
  if (data.type === "bb:block-emit") {
    const name = data.event;
    if (typeof name !== "string" || !EVENT_NAME.test(name) || !context.events.includes(name)) return true;
    if (byteLength(data.payload) > MAX_EVENT_BYTES) return true;
    context.onEmit(name, data.payload);
    return true;
  }
  if (data.type === "bb:block-fail") {
    context.onFail();
    return true;
  }
  if (data.type === "os:bridge-fetch") {
    const port = event.ports[0];
    if (!port) return true;
    const payload = data.payload as { url?: unknown; init?: unknown } | null;
    const url = typeof payload?.url === "string" ? payload.url : "";
    const init = payload?.init && typeof payload.init === "object" ? payload.init as RequestInit : {};
    const capability = capabilityForRequest(url, init);
    if (!capability || !context.grants.includes(capability)) {
      port.postMessage({ ok: false });
      port.close();
      return true;
    }
    (context.forward ?? ((request, reply) => void forwardBridgeFetch(context.gatewayUrl, context.appSlug, request, reply)))({ url, init }, port);
    return true;
  }
  return true;
}

/** Sends a granted request through the same app bridge routes and identity binding an app uses. */
export async function forwardBridgeFetch(gatewayUrl: string, appSlug: string, payload: { url: string; init: RequestInit }, port: MessagePort): Promise<void> {
  try {
    const bound = prepareBridgeFetchRequest(appSlug, payload);
    const response = await fetch(resolveBridgeFetchUrl(gatewayUrl, bound.url), {
      method: bound.init.method,
      headers: bound.init.headers,
      body: bound.init.body,
      signal: AbortSignal.timeout(appBridgeTimeoutMs(bound.url)),
      redirect: "error",
    });
    const body = await readAppBridgeResponse(response, bound);
    port.postMessage({ ok: response.ok, body: response.ok ? body : null });
  } catch (error) {
    console.warn("[blackboard] block bridge request unavailable", error instanceof Error ? error.name : "UnknownError");
    port.postMessage({ ok: false });
  } finally {
    port.close();
  }
}
