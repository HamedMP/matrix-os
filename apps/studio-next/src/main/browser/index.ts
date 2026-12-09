// The native browser for Browser tabs (spec 2787 WS-9, ported from desktop/src/main/ws9-main.ts).
// Tabs render as `<webview>`: This Mac's pages use `persist:browser`; a Matrix computer's pages
// use a routed partition whose every request and DNS lookup goes through that computer, via a
// loopback proxy only that partition can authenticate to. Every webview is checked before it
// attaches: no Node, sandboxed, no preload, a known partition, an http(s) page or a gateway app.
import { app, session, webContents as allWebContents, type Session, type WebContents } from "electron";
import {
  BROWSER_CHANNELS, BrowserDevtoolsRequestSchema, BrowserNetworkLogRequestSchema, BrowserNetworkLogResponseSchema,
  BrowserPartitionRequestSchema, LOCAL_BROWSER_PARTITION,
} from "../../shared/browser";
import type { IpcMainLike } from "../local-terminals/ipc";
import { createBrowserRouter } from "./router";

export const BROWSER_OPEN_TAB_CHANNEL = "studio:browser-open-tab";
const PAGE_URL = /^https?:\/\//i;

export interface BrowserDeps {
  ipcMain: IpcMainLike;
  authorizeSender(event: unknown): boolean;
  getGatewayOrigin(): string;
  getToken(): string | null;
  getAccount(): string | null;
  /** The WebSocket token when the gateway origin has no /api/auth/ws-token (the dev door). */
  wsToken?: () => string | null;
  /** A computer's route changed state (idle, connecting, routed, route_lost). */
  onRouteState?(computer: string, state: "idle" | "connecting" | "routed" | "route_lost"): void;
  /** Gateway apps' partition and URL check (their bridge is served by the app protocol, no preload). */
  apps?: { partition: string; isAppUrl(url: string): boolean };
}

export function registerBrowser(deps: BrowserDeps) {
  const routedSessions = new WeakSet<Session>();
  const router = createBrowserRouter({
    getGatewayOrigin: deps.getGatewayOrigin,
    getToken: deps.getToken,
    getAccount: deps.getAccount,
    ...(deps.wsToken ? { wsToken: deps.wsToken } : {}),
    onState: (computer, state) => deps.onRouteState?.(computer, state),
    sessionFor: (partition) => {
      const routed = session.fromPartition(partition);
      routedSessions.add(routed);
      return routed;
    },
  });

  // The routed proxies ask for their run's credential; only our own loopback listeners get it.
  app.on("login", (event, _contents, _details, authInfo, callback) => {
    if (!authInfo.isProxy) return;
    const credential = router.credentialFor(authInfo.host, authInfo.port);
    if (!credential) return;
    event.preventDefault();
    callback(credential.username, credential.password);
  });

  const allowedPartition = (partition: string | undefined): boolean =>
    partition === LOCAL_BROWSER_PARTITION || partition === deps.apps?.partition || (partition !== undefined && router.isRoutedPartition(partition));

  // Pages inside webviews: popups become Browser tabs in the window that hosts them; routed
  // pages never leak UDP around their route.
  app.on("web-contents-created", (_event, contents) => {
    if (contents.getType() !== "webview") return;
    if (routedSessions.has(contents.session)) contents.setWebRTCIPHandlingPolicy("disable_non_proxied_udp");
    contents.setWindowOpenHandler(({ url }) => {
      const host = contents.hostWebContents;
      if (PAGE_URL.test(url) && host && !host.isDestroyed()) host.send(BROWSER_OPEN_TAB_CHANNEL, { url: url.slice(0, 4096) });
      return { action: "deny" };
    });
    contents.on("will-navigate", (event, url) => {
      if (!PAGE_URL.test(url) && !(deps.apps?.isAppUrl(url) ?? false)) event.preventDefault();
    });
  });

  deps.ipcMain.handle(BROWSER_CHANNELS.partition, async (event, payload) => {
    const request = BrowserPartitionRequestSchema.safeParse(payload ?? {});
    if (!request.success || !deps.authorizeSender(event)) throw new Error("invalid request");
    const computer = request.data.computer;
    if (!computer || computer === "this-mac") return { ok: true, partition: LOCAL_BROWSER_PARTITION };
    try {
      return { ok: true, partition: await router.partitionFor(computer) };
    } catch (error: unknown) {
      console.warn("[browser] routed partition unavailable:", error instanceof Error ? error.message.slice(0, 80) : "unknown");
      return { ok: false, message: "This computer can't route pages right now." };
    }
  });

  deps.ipcMain.handle(BROWSER_CHANNELS.networkLog, (event, payload) => {
    const request = BrowserNetworkLogRequestSchema.safeParse(payload);
    if (!request.success || !deps.authorizeSender(event)) throw new Error("invalid request");
    return BrowserNetworkLogResponseSchema.parse(router.networkLog(request.data.computer).slice(-500));
  });

  deps.ipcMain.handle(BROWSER_CHANNELS.devtools, (event, payload) => {
    const request = BrowserDevtoolsRequestSchema.safeParse(payload);
    if (!request.success || !deps.authorizeSender(event)) throw new Error("invalid request");
    const page = allWebContents.fromId(request.data.webContentsId);
    const sender = (event as { sender: WebContents }).sender;
    // Only a webview this window hosts.
    if (!page || page.isDestroyed() || page.getType() !== "webview" || page.hostWebContents !== sender) return false;
    page.openDevTools({ mode: request.data.mode ?? "bottom" });
    return true;
  });

  return {
    router,
    /** Checks every `<webview>` a window attaches. */
    guard(contents: WebContents): void {
      contents.on("will-attach-webview", (event, webPreferences, params) => {
        const src = params.src ?? "";
        const isApp = deps.apps !== undefined && params.partition === deps.apps.partition && deps.apps.isAppUrl(src);
        if (!allowedPartition(params.partition) || !(PAGE_URL.test(src) || isApp || src === "about:blank")) {
          console.warn("[browser] webview refused:", params.partition ?? "no partition");
          event.preventDefault();
          return;
        }
        // No webview ever gets a preload: pages and apps reach the app only through their own origin.
        delete webPreferences.preload;
        webPreferences.nodeIntegration = false;
        webPreferences.nodeIntegrationInSubFrames = false;
        webPreferences.contextIsolation = true;
        webPreferences.sandbox = true;
        webPreferences.webSecurity = true;
        webPreferences.allowRunningInsecureContent = false;
      });
    },
    async close(): Promise<void> {
      await router.close();
    },
  };
}
