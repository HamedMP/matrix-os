import { app, session, type Session } from "electron";
import { createBrowserRouter, type BrowserRouter } from "./browser-router/router";

/**
 * WS-9 main-process wiring (spec 2787), mounted with one line in `index.ts`:
 * the routed-browser router, its proxy credential (only for its own loopback
 * listeners), and the WebRTC policy that keeps routed pages from leaking UDP
 * around the route.
 */
export function registerWs9Main(deps: { getGatewayOrigin: () => string; getToken: () => string | null; getAccount: () => string | null }): BrowserRouter {
  const routedSessions = new WeakSet<Session>();
  const router = createBrowserRouter({
    getGatewayOrigin: deps.getGatewayOrigin,
    getToken: deps.getToken,
    getAccount: deps.getAccount,
    sessionFor: (partition) => {
      const routed = session.fromPartition(partition);
      routedSessions.add(routed);
      return routed;
    },
  });

  app.on("login", (event, _webContents, _details, authInfo, callback) => {
    if (!authInfo.isProxy) return;
    const credential = router.credentialFor(authInfo.host, authInfo.port);
    if (!credential) return;
    event.preventDefault();
    callback(credential.username, credential.password);
  });

  app.on("web-contents-created", (_event, contents) => {
    if (!routedSessions.has(contents.session)) return;
    contents.setWebRTCIPHandlingPolicy("disable_non_proxied_udp");
  });

  app.on("before-quit", () => {
    void router.close().catch((error: unknown) => {
      console.warn("[ws9] Browser router close failed:", error instanceof Error ? error.name : "UnknownError");
    });
  });

  return router;
}

/** For the main process's auth-change handler: routes and routed cookies never cross accounts. */
export function resetRoutedBrowser(router: BrowserRouter | undefined): void {
  void router?.authChanged().catch((error: unknown) => {
    console.warn("[ws9] Routed browser reset failed:", error instanceof Error ? error.name : "UnknownError");
  });
}
