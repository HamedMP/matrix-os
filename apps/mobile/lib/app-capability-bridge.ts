import { AppAiInputSchema, AppCapabilityInputSchema, AppIdentitySchema, MAX_APP_CAPABILITY_BYTES, MAX_APP_BRIDGE_REPLY_BYTES, MAX_APP_DATABASE_REPLY_BYTES, MAX_APP_DATABASE_REQUEST_BYTES, appRuntimeSlugFromIdentity, appCapabilityReplyBytes } from "@matrix-os/contracts";
import type { MobileAppOsHost } from "./app-os-host";
import { APP_OS_PAGE_SOURCE, APP_OS_PAGE_TIMEOUT_MS, createAppOsPage, isAppOsKind, maxAppOsMessageBytes } from "./app-os-page";
import { appRuntimeNavigation } from "./app-runtime-navigation";
import { readBoundedJsonReply, untilAborted } from "./bounded-json-reply";

const MAX_BYTES = MAX_APP_DATABASE_REQUEST_BYTES + MAX_APP_CAPABILITY_BYTES;
const TIMEOUT_MS = 35_000;
/** Messages that may wait for the WebView to report the page they came from. */
const MAX_HELD_MESSAGES = 64;
// Matches the gateway and Electron app database name contract.
const SAFE_DATABASE_TABLE = /^[a-z][a-z0-9_-]{0,62}$/;
export type MobileAppBridgeRequest = (path: string, init: RequestInit) => Promise<Response>;

function bytes(value: string): number {
  // React Native does not guarantee TextEncoder on every supported device.
  return encodeURIComponent(value).replace(/%[A-F\d]{2}/gi, "x").length;
}

function requestFor(app: string, kind: unknown, input: unknown): { path: string; init: RequestInit } {
  if (kind === "capability") return { path: "/api/bridge/capabilities", init: { method: "POST", body: JSON.stringify({ app, input: AppCapabilityInputSchema.parse(input) }) } };
  if (kind === "ai") return { path: "/api/bridge/ai", init: { method: "POST", body: JSON.stringify({ app, ...AppAiInputSchema.parse(input) }) } };
  if (kind === "ai.routes") return { path: `/api/bridge/ai/routes?app=${encodeURIComponent(app)}`, init: { method: "GET" } };
  if (kind === "db" && input && typeof input === "object" && !Array.isArray(input)) {
    const value = input as Record<string, unknown>;
    if ((value.action !== "appInfo" && value.action !== "schema" && (typeof value.table !== "string" || !SAFE_DATABASE_TABLE.test(value.table))) || !["find", "findOne", "insert", "update", "delete", "bulkInsert", "bulkUpdate", "count", "appInfo", "schema"].includes(String(value.action))) throw new Error("Invalid app request");
    return { path: "/api/bridge/query", init: { method: "POST", body: JSON.stringify({ ...value, app }) } };
  }
  throw new Error("Invalid app request");
}

/** Gives a new key to `deliver`. Null, so no App OS, when either half fails. */
function issueAppOsKey(randomValues: (bytes: Uint8Array) => Uint8Array, deliver: (key: string) => void): string | null {
  try {
    const key = Array.from(randomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, "0")).join("");
    deliver(key);
    return key;
  } catch (error) {
    console.warn("[mobile-app-bridge] App OS unavailable", error instanceof Error ? error.name : "UnknownError");
    return null;
  }
}

/** Escaped so a value can never end or alter the injected script. */
function scriptJson(value: object): string {
  return JSON.stringify(value).replace(/</g, "\\u003c").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
}

/**
 * A broker is scoped to one launch; navigation/unmount destroys every pending request.
 *
 * What react-native-webview 14.0.1 verifies natively about a message is its
 * `url`, and nothing about its frame. On iOS that is the URL of the sending
 * frame. Android reports the URL of the top page, or with WEB_MESSAGE_LISTENER
 * only the origin of the sending frame. An origin is not a document, so a
 * document named by origin is accepted only against an app page that the
 * WebView itself reported through `navigated`.
 *
 * App OS messages must also carry the key of their document. It goes out
 * through `reply`, that is `injectJavaScript`, which names no frame: both
 * platforms run it in the main frame only. The bridge there keeps the key in
 * its closure, and takes it only when it is the document that was named.
 */
export function createMobileAppCapabilityBroker(options: {
  app: string; runtimeUrl: string; runtimeSlug?: string; launchId: string; request: MobileAppBridgeRequest; reply: (script: string) => void;
  /** `Platform.OS`. Only Android may name a document by origin. */
  platform?: string;
  appOs?: {
    /** Makes the App OS host of one document. The broker disposes it with that document. `present` is for the host. */
    createHost(present: () => Promise<void>): MobileAppOsHost;
    /** Fills the bytes of a document's key from a secure source. Injected, so this file loads without Expo. */
    randomValues(bytes: Uint8Array): Uint8Array;
  };
}) {
  AppIdentitySchema.parse(options.app);
  const routeApp = new URL(options.runtimeUrl).pathname.match(/\/apps\/([a-z0-9][a-z0-9_-]{0,63})(?:\/|$)/)?.[1];
  // Explicit aliases come only from the authenticated native catalog/session flow.
  const runtimeSlug = options.runtimeSlug ?? appRuntimeSlugFromIdentity(options.app);
  if (!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(runtimeSlug) || routeApp !== runtimeSlug || appRuntimeNavigation(options.runtimeUrl, options.runtimeUrl) !== "internal") throw new Error("App launch unavailable");
  const pending = new Map<number, AbortController>();
  let active = true;
  let documentId: string | null = null;
  let generation = 0;
  let appOsPage: ReturnType<typeof createAppOsPage> | null = null;
  let appOsKey: string | null = null;
  const runtimeOrigin = new URL(options.runtimeUrl).origin;
  /** The WebView reported an app page whose document has not announced itself. */
  let reported = false;
  let held: string[] = [];
  let heldChars = 0;
  function dropHeld(): string[] {
    const messages = held;
    held = [];
    heldChars = 0;
    return messages;
  }
  function hold(data: string): void {
    heldChars += data.length;
    if (held.push(data) <= MAX_HELD_MESSAGES && heldChars <= MAX_BYTES) return;
    console.warn("[mobile-app-bridge] too many messages before their page was reported");
    dropHeld();
  }
  function resetDocument() {
    reported = false;
    dropHeld();
    endDocument();
  }
  function endDocument() {
    generation++;
    documentId = null;
    appOsPage?.dispose();
    appOsPage = null;
    appOsKey = null;
    for (const controller of pending.values()) controller.abort();
    pending.clear();
  }
  function dispose() {
    active = false;
    resetDocument();
  }
  /** The WebView reported a top-level navigation to this URL. */
  function navigated(url: string): void {
    // Android reports a page once it is current, and every history change of a
    // page as well, in the same event. The app's own page is therefore asked
    // whether it is still there. iOS reports a page before it loads, and
    // history changes through another event.
    if (options.platform !== "android" || appRuntimeNavigation(options.runtimeUrl, url) !== "internal") { resetDocument(); return; }
    reported = true;
    appOsPage?.checkPresence();
    for (const data of dropHeld()) void accept(data, true);
  }
  async function receive(data: string, sourceUrl: string): Promise<void> {
    if (!active || typeof data !== "string" || data.length > MAX_BYTES) return;
    const byOrigin = options.platform === "android" && sourceUrl === runtimeOrigin;
    if (byOrigin || appRuntimeNavigation(options.runtimeUrl, sourceUrl) === "internal") await accept(data, byOrigin);
  }
  async function accept(data: string, byOrigin: boolean): Promise<void> {
    let frame: Record<string, unknown>;
    try {
      if (bytes(data) > MAX_BYTES) return;
      frame = JSON.parse(data);
    } catch (error) {
      console.warn("[mobile-app-bridge] invalid frame", error instanceof Error ? error.name : "UnknownError");
      return;
    }
    if (!frame || frame.launchId !== options.launchId || (frame.kind !== "db" && bytes(data) > (maxAppOsMessageBytes(frame) ?? MAX_APP_CAPABILITY_BYTES))) return;
    // Messages and navigation reports reach this code on separate paths, so a
    // document can announce itself first. Its later messages keep their order.
    if (byOrigin && (held.length > 0 || (frame.type === "matrix:app-ready" && !reported))) { hold(data); return; }
    if (frame.type === "matrix:app-ready" && typeof frame.documentId === "string" && /^[a-z0-9]{1,64}$/.test(frame.documentId)) {
      endDocument();
      reported = false;
      const currentDocument = documentId = frame.documentId;
      const { appOs } = options;
      if (!appOs) return;
      appOsKey = issueAppOsKey(appOs.randomValues, (key) => {
        options.reply(`window.__matrixAppOsKey&&window.__matrixAppOsKey(${scriptJson({ launchId: options.launchId, documentId: currentDocument, key })});true;`);
      });
      if (!appOsKey) return;
      appOsPage = createAppOsPage(appOs.createHost, (batch) => {
        options.reply(`window.__matrixAppStream&&window.__matrixAppStream(${scriptJson({ ...batch, launchId: options.launchId, documentId: currentDocument })});true;`);
      });
      return;
    }
    if (frame.documentId !== documentId || !documentId) return;
    if ((frame.type === "matrix:app-stream" || isAppOsKind(frame.kind)) && (!appOsKey || frame.key !== appOsKey)) {
      console.warn("[mobile-app-bridge] App OS message without its document's key");
      return;
    }
    if (frame.type === "matrix:app-stream") { appOsPage?.receive(frame); return; }
    const requestGeneration = generation;
    const requestDocument = documentId;
    if (frame.type !== "matrix:app-request" || frame.launchId !== options.launchId || !Number.isSafeInteger(frame.id) || Number(frame.id) <= 0) return;
    const id = Number(frame.id);
    if (pending.has(id)) return;
    const send = (result: unknown) => {
      if (!active || generation !== requestGeneration) return;
      options.reply(`window.__matrixAppReply&&window.__matrixAppReply(${scriptJson({ launchId: options.launchId, documentId: requestDocument, id, ...result as object })});true;`);
    };
    if (pending.size >= 32) { send({ ok: false }); return; }
    const controller = new AbortController();
    pending.set(id, controller);
    if (isAppOsKind(frame.kind)) {
      // The App OS host has its own deadlines: an approval can take minutes.
      await appOsPage?.request(id, { kind: frame.kind, input: frame.input });
      if (pending.get(id) === controller) pending.delete(id);
      return;
    }
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    try {
      const { path, init } = requestFor(options.app, frame.kind, frame.input);
      if (path === "/api/bridge/query" && (typeof init.body !== "string" || bytes(init.body) > MAX_APP_DATABASE_REQUEST_BYTES)) throw new Error("Invalid app request");
      const response = await untilAborted(options.request(path, { ...init, headers: { "content-type": "application/json" }, signal: controller.signal, redirect: "error" }), controller.signal);
      if (!response.ok) throw new Error("App request unavailable");
      const maxReply = frame.kind === "db" ? MAX_APP_DATABASE_REPLY_BYTES : frame.kind === "capability" ? appCapabilityReplyBytes(AppCapabilityInputSchema.parse(frame.input)) : MAX_APP_BRIDGE_REPLY_BYTES;
      const body = await readBoundedJsonReply(response, maxReply, controller.signal);
      if (!controller.signal.aborted) send({ ok: true, body });
    } catch (error) {
      console.warn("[mobile-app-bridge] request unavailable", error instanceof Error ? error.name : "UnknownError");
      send({ ok: false });
    } finally {
      clearTimeout(timer);
      if (pending.get(id) === controller) pending.delete(id);
    }
  }
  return { receive, navigated, dispose, resetDocument };
}

/** Installed before app scripts; only request metadata enters the page. */
export function buildMobileAppBridgeScript(app: string, launchId: string): string {
  return `(function(){
    if(window.top && window.top!==window)return;
    var app=${JSON.stringify(app)}, launch=${JSON.stringify(launchId)}, documentId=Math.random().toString(36).slice(2)+Date.now().toString(36), pending={}, count=0, seq=0, subscriptions=[];
    function utf8Bytes(value){return encodeURIComponent(value).replace(/%[A-F0-9]{2}/gi,"x").length;}
    function mutate(table,input){return call("db",input).then(function(result){subscriptions.slice().forEach(function(item){if(item.table===table){try{item.callback({table:table});}catch(error){console.warn("[mobile-app-bridge] data change callback failed",error&&error.name);}}});return result;});}
    function onChange(table,callback){if(typeof table!=="string"||!${SAFE_DATABASE_TABLE}.test(table)||typeof callback!=="function")throw new Error("Invalid database subscription");var item={table:table,callback:callback};subscriptions.push(item);if(subscriptions.length>64)subscriptions.shift();return function(){var index=subscriptions.indexOf(item);if(index>=0)subscriptions.splice(index,1);};}
    function call(kind,input){return new Promise(function(resolve,reject){
      var id=++seq, text=JSON.stringify({type:"matrix:app-request",launchId:launch,documentId:documentId,id:id,kind:kind,input:input,key:kind.indexOf("os.")===0?osKey:undefined});
      var maximum=kind==="db"?${MAX_APP_DATABASE_REQUEST_BYTES + MAX_APP_CAPABILITY_BYTES}:kind==="os.call"?${maxAppOsMessageBytes({ type: "matrix:app-request", kind: "os.call" })}:${MAX_APP_CAPABILITY_BYTES};
      if(count>=32||utf8Bytes(text)>maximum||(kind==="db"&&utf8Bytes(JSON.stringify(Object.assign({},input,{app:app})))>${MAX_APP_DATABASE_REQUEST_BYTES})){reject(new Error("App request unavailable"));return;}
      var timer=setTimeout(function(){delete pending[id];count--;reject(new Error("App request unavailable"));},kind.indexOf("os.")===0?${APP_OS_PAGE_TIMEOUT_MS}:35000);
      pending[id]={resolve:resolve,reject:reject,timer:timer,os:kind.indexOf("os.")===0};count++;
      window.ReactNativeWebView.postMessage(text);
    });}
    function takePending(id){var item=pending[id];if(!item)return null;clearTimeout(item.timer);delete pending[id];count--;return item;}
    function resolveReply(id,body){var item=takePending(id);if(item)item.resolve(body);}
    function rejectOsRequests(){Object.keys(pending).forEach(function(id){if(pending[id].os)takePending(id).reject(new Error("App request unavailable"));});}
    window.__matrixAppReply=function(reply){if(!reply||reply.launchId!==launch||reply.documentId!==documentId)return;if(reply.ok)resolveReply(reply.id,reply.body);else{var item=takePending(reply.id);if(item)item.reject(new Error("App request unavailable"));}};
    ${APP_OS_PAGE_SOURCE}
    window.addEventListener("pagehide",function(){Object.keys(pending).forEach(function(id){var item=pending[id];clearTimeout(item.timer);item.reject(new Error("App request unavailable"));});pending={};count=0;subscriptions=[];});
    window.ReactNativeWebView.postMessage(JSON.stringify({type:"matrix:app-ready",launchId:launch,documentId:documentId}));
    window.MatrixOS={app:{name:${JSON.stringify(app)}},os:appOs.os,terminal:appOs.terminal,
      capabilities:function(){return call("capability",{kind:"capabilities"});},
      integrations:function(){return call("capability",{kind:"integrations.list"}).then(function(d){return d.services||[];});},
      describeService:function(service){return call("capability",{kind:"integrations.describe",service:service});},
      service:function(service,action,params,label){return call("capability",{kind:"integrations.call",service:service,action:action,params:params||{},label:label});},
      ai:{generate:function(input){return call("ai",input);},routes:function(){return call("ai.routes",{});}},
      db:{find:function(table,opts){opts=opts||{};return call("db",{action:"find",table:table,filter:opts.where,orderBy:opts.orderBy,limit:opts.limit,offset:opts.offset});},
        findOne:function(table,id){return call("db",{action:"findOne",table:table,id:id});},
        appInfo:function(){return call("db",{action:"appInfo"});},
        schema:function(){return call("db",{action:"schema"});},onChange:onChange,
        bulkInsert:function(table,rows){return mutate(table,{action:"bulkInsert",table:table,rows:rows});},
        bulkUpdate:function(table,updates){return mutate(table,{action:"bulkUpdate",table:table,updates:updates});},
        count:function(table,filter){return call("db",{action:"count",table:table,filter:filter}).then(function(d){return d.count;});},
        insert:function(table,data){return mutate(table,{action:"insert",table:table,data:data});},
        update:function(table,id,data){return mutate(table,{action:"update",table:table,id:id,data:data});},
        delete:function(table,id){return mutate(table,{action:"delete",table:table,id:id});}}
    };
  })();true;`;
}
