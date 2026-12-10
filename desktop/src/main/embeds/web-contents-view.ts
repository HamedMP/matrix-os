// Electron WebContentsView adapter implementing EmbedViewLike. Each embed runs
// in its own isolated partition. Hosted-shell views have no preload/IPC
// exposure; app views may receive the narrow app-scoped preload. Navigation
// is gated by an origin allowlist; external links open in the system browser.
import { WebContentsView, shell, type BaseWindow, type NativeImage, type WebContents } from "electron";
import { isNavigationAllowed } from "./origin-policy";
import type { Bounds, EmbedViewLike } from "./embed-manager";
import { safeExternalHttpUrl } from "../external-url";
import type { RuntimeBrowserNavigationDecision } from "../../shared/runtime-browser-url";
import { resolveBrowserAddress } from "../../shared/runtime-browser-url";
import { isAppGalleryIdentity, isAppGalleryInventoryIdentity } from "@matrix-os/contracts/app-gallery-bridge-policy";
import { NATIVE_APP_GALLERY_BRIDGE_ARG, NATIVE_APP_INTEGRATIONS_BRIDGE_ARG, NATIVE_APP_ACTIVITY_BRIDGE_ARG, NATIVE_APP_BROWSER_BRIDGE_ARG, isNativeAppActivityIdentity } from "../../shared/native-app-gateway";
import { nativeBrowserProduct } from "../../shared/browser-products";
import { createBrowserProductLifecycle } from "./browser-product-lifecycle";
import type { CollaborativeAppDirectoryItem } from "@matrix-os/contracts";
import type { StudioPresentation } from "../../shared/studio-presentation";
import { attachStudioPresentation } from "./studio-presentation";

const MAX_PUBLIC_BROWSER_ORIGINS = 64;
const MAX_EMBED_SNAPSHOT_BYTES = 3_000_000;
const MAX_EMBED_SNAPSHOT_EDGE = 2_048;
const EMBED_SNAPSHOT_QUALITIES = [72, 54, 36, 24] as const;

export function shouldAuthorizeSharedAppRequest(input: {
  requestUrl: string;
  gatewayOrigin: string;
  scopeId: string;
  appId: string;
  method: string;
  mainFrame: boolean;
}): boolean {
  try {
    const request = new URL(input.requestUrl);
    const gateway = new URL(input.gatewayOrigin);
    const scope = encodeURIComponent(input.scopeId);
    const app = encodeURIComponent(input.appId);
    const websocketOrigin = `${gateway.protocol === "https:" ? "wss:" : "ws:"}//${gateway.host}`;
    if (request.protocol === "ws:" || request.protocol === "wss:") {
      return request.origin === websocketOrigin && input.method === "GET" && input.mainFrame
        && request.pathname === `/ws/collaboration/direct/scopes/${scope}/events`;
    }
    if (request.origin !== gateway.origin) return false;
    if (input.method === "GET" && input.mainFrame && request.pathname === `/shared/app/${scope}`) return true;
    if (input.method === "GET" && request.pathname === "/api/collaboration/shared-apps") return true;
    if (input.method === "GET" && input.mainFrame
      && request.pathname === `/api/collaboration/shared-apps/${scope}`) return true;
    if (input.method === "POST" && request.pathname === "/api/collaboration/connections") return true;
    if (input.method === "POST" && request.pathname === `/api/collaboration/shared-apps/${scope}/launch`) return true;
    if (input.method === "GET" && request.pathname.startsWith(`/api/collaboration/shared-apps/${scope}/runtime/`)) return true;
    if (input.method === "POST" && input.mainFrame
      && (request.pathname === `/api/collaboration/scopes/${scope}/apps/${app}/view`
        || request.pathname === `/api/collaboration/scopes/${scope}/apps/${app}/actions`)) return true;
    // A platform relay can be the exact home endpoint returned by the signed
    // ticket. Session ids are UUID capabilities and the renderer never sees
    // the bearer: Electron attaches it at the network boundary.
    if (input.method === "POST" && request.pathname === "/api/collaboration/direct-sessions") return true;
    const directSession = /^\/api\/collaboration\/direct-sessions\/[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}(\/renew)?$/.exec(request.pathname);
    if (directSession) return directSession[1] ? input.method === "POST" : input.method === "DELETE";
    return false;
  } catch (error: unknown) {
    console.warn("[shared-app-auth] invalid URL", error instanceof TypeError ? "TypeError" : "UnknownError");
    return false;
  }
}

function encodeBoundedSnapshot(source: NativeImage): string | null {
  const sourceSize = source.getSize();
  const longestEdge = Math.max(sourceSize.width, sourceSize.height);
  const initialScale = Math.min(1, MAX_EMBED_SNAPSHOT_EDGE / longestEdge);
  let image = initialScale < 1
    ? source.resize({
        width: Math.max(1, Math.round(sourceSize.width * initialScale)),
        height: Math.max(1, Math.round(sourceSize.height * initialScale)),
      })
    : source;
  for (let resizeAttempt = 0; resizeAttempt < 4; resizeAttempt += 1) {
    for (const quality of EMBED_SNAPSHOT_QUALITIES) {
      const jpeg = image.toJPEG(quality);
      if (jpeg.byteLength <= MAX_EMBED_SNAPSHOT_BYTES) {
        return `data:image/jpeg;base64,${jpeg.toString("base64")}`;
      }
    }
    const { width, height } = image.getSize();
    if (width <= 320 || height <= 200) break;
    image = image.resize({
      width: Math.max(320, Math.floor(width * 0.7)),
      height: Math.max(200, Math.floor(height * 0.7)),
    });
  }
  return null;
}

export function createWebContentsView(options: {
  registerViewerTransport?: (contents: WebContents) => () => void;
  browserProduct?: { origin: string; renew: () => Promise<unknown> };
  window: BaseWindow;
  partition: string;
  allowedOrigins: string[];
  resolveNavigation?: (url: string) => RuntimeBrowserNavigationDecision;
  allowPublicNavigation?: boolean;
  /** WS-9 routed tab: every http(s) destination goes through the computer's route, so all stay in the tab. */
  routedNavigation?: boolean;
  onState: (state: "loading" | "ready" | "failed") => void;
  denyPermissions?: boolean;
  /** Installed app windows run beside Matrix; they must not keep the machine awake. */
  disableWakeLocks?: boolean;
  sharedAppAuth?: {
    target: CollaborativeAppDirectoryItem;
    getGatewayOrigin: () => string;
    getToken: () => string | null;
  };
  appBridge?: {
    appIdentity: string;
    routeSlug: string;
    preloadPath: string;
    participant?: import("@matrix-os/contracts").CollaborativeAppParticipant | null;
    register: (senderId: number, appIdentity: string, routeSlug: string) => void;
    unregister: (senderId: number) => void;
  };
  /** Theme presentation for app views; ignored without the app preload. */
  presentation?: { read: () => StudioPresentation | undefined };
}): EmbedViewLike & { getScale(): number } {
  const view = new WebContentsView({
    webPreferences: {
      partition: options.partition,
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      ...(options.disableWakeLocks ? { disableWakeLocks: true } : {}),
      ...(options.appBridge ? {
        preload: options.appBridge.preloadPath,
        additionalArguments: [
          "--matrix-app-bridge",
          ...(options.appBridge.participant ? [`--matrix-app-participant=${encodeURIComponent(JSON.stringify(options.appBridge.participant))}`] : []),
          ...(nativeBrowserProduct(options.appBridge.appIdentity, options.appBridge.routeSlug) ? [NATIVE_APP_BROWSER_BRIDGE_ARG] : []),
          ...(isNativeAppActivityIdentity(options.appBridge.appIdentity, options.appBridge.routeSlug)
            ? [NATIVE_APP_ACTIVITY_BRIDGE_ARG] : []),
          ...(isAppGalleryIdentity(options.appBridge.appIdentity, options.appBridge.routeSlug) ? [NATIVE_APP_GALLERY_BRIDGE_ARG] : []),
          ...(isAppGalleryInventoryIdentity(options.appBridge.appIdentity, options.appBridge.routeSlug) ? [NATIVE_APP_INTEGRATIONS_BRIDGE_ARG] : []),
        ],
      } : {}),
    },
  });

  const contents = view.webContents;
  const sharedAppAuth = options.sharedAppAuth;
  if (sharedAppAuth) {
    contents.session.webRequest.onBeforeSendHeaders((details, callback) => {
      const token = sharedAppAuth.getToken();
      const gatewayOrigin = sharedAppAuth.getGatewayOrigin();
      if (token && gatewayOrigin && shouldAuthorizeSharedAppRequest({
        requestUrl: details.url,
        gatewayOrigin,
        scopeId: sharedAppAuth.target.scopeId,
        appId: sharedAppAuth.target.appId,
        method: details.method,
        mainFrame: details.frame?.parent === null,
      })) {
        details.requestHeaders.Authorization = `Bearer ${token}`;
      }
      callback({ requestHeaders: details.requestHeaders });
    });
  }
  let revokeViewerTransport = options.registerViewerTransport?.(contents);
  const product = options.browserProduct ? createBrowserProductLifecycle({
    contents, ...options.browserProduct,
    refreshAdmission: () => {
      revokeViewerTransport?.();
      revokeViewerTransport = options.registerViewerTransport?.(contents);
      if (options.appBridge) options.appBridge.register(contents.id, options.appBridge.appIdentity, options.appBridge.routeSlug);
    },
    revokeAdmission: () => { revokeViewerTransport?.(); },
  }) : undefined;
  let retainedSnapshotDataUrl: string | null = null;
  let snapshotContentGeneration = 0;
  let snapshotCaptureInFlight: {
    generation: number;
    promise: Promise<string | null>;
  } | null = null;
  const captureSnapshot = (): Promise<string | null> => {
    const generation = snapshotContentGeneration;
    if (snapshotCaptureInFlight?.generation === generation) {
      return snapshotCaptureInFlight.promise;
    }
    const capture = (async (): Promise<string | null> => {
      if (contents.isDestroyed()) return retainedSnapshotDataUrl;
      const image = await contents.capturePage();
      if (generation !== snapshotContentGeneration) return retainedSnapshotDataUrl;
      if (image.isEmpty()) return retainedSnapshotDataUrl;
      retainedSnapshotDataUrl = encodeBoundedSnapshot(image) ?? retainedSnapshotDataUrl;
      return retainedSnapshotDataUrl;
    })();
    const inFlight = { generation, promise: capture };
    snapshotCaptureInFlight = inFlight;
    void capture.then(
      () => {
        if (snapshotCaptureInFlight === inFlight) snapshotCaptureInFlight = null;
      },
      () => {
        if (snapshotCaptureInFlight === inFlight) snapshotCaptureInFlight = null;
      },
    );
    return capture;
  };
  const publicOrigins = new Map<string, true>();
  for (const origin of options.allowedOrigins) publicOrigins.set(origin, true);
  const rememberPublicOrigin = (origin: string) => {
    publicOrigins.delete(origin);
    publicOrigins.set(origin, true);
    while (publicOrigins.size > MAX_PUBLIC_BROWSER_ORIGINS) {
      const oldest = publicOrigins.keys().next().value as string | undefined;
      if (!oldest) break;
      publicOrigins.delete(oldest);
    }
  };
  const publicNavigationUrl = (rawUrl: string): string | null => {
    if (!options.allowPublicNavigation) return null;
    const resolved = resolveBrowserAddress(rawUrl);
    return resolved?.disposition === "public" ? resolved.url : null;
  };
  const isAllowedNavigation = (url: string): boolean => {
    if (isNavigationAllowed(url, options.allowedOrigins)) return true;
    if (options.routedNavigation) {
      try {
        const protocol = new URL(url).protocol;
        return protocol === "http:" || protocol === "https:";
      } catch (error: unknown) {
        if (error instanceof TypeError) return false;
        throw error;
      }
    }
    if (!options.allowPublicNavigation) return false;
    try {
      return publicOrigins.has(new URL(url).origin);
    } catch {
      return false;
    }
  };
  if (options.appBridge || options.sharedAppAuth || options.denyPermissions) {
    // App views receive only the explicit typed bridge. Browser capabilities
    // that could escape that permission model are denied by default.
    contents.session.setPermissionCheckHandler(() => false);
    contents.session.setPermissionRequestHandler((_webContents, _permission, callback) => {
      callback(false);
    });
  }
  if (options.appBridge) {
    options.appBridge.register(
      contents.id,
      options.appBridge.appIdentity,
      options.appBridge.routeSlug,
    );
  }
  const sendPresentation = options.appBridge && options.presentation
    ? attachStudioPresentation(contents, options.presentation.read)
    : undefined;

  const loadResolvedNavigation = (decision: RuntimeBrowserNavigationDecision): boolean => {
    if (decision.disposition === "block") return true;
    if (decision.disposition === "external") return false;
    if (!isNavigationAllowed(decision.url, options.allowedOrigins)) {
      options.onState("failed");
      return true;
    }
    void contents.loadURL(decision.url).catch(() => options.onState("failed"));
    return true;
  };

  // Block any navigation outside the allowlist. Browser embeds may rewrite
  // canonical runtime origins back through their ephemeral authenticated
  // tunnel; only explicitly public destinations reach the system browser.
  const blockExternalNavigation = (event: unknown, maybeUrl: unknown) => {
    const url = typeof maybeUrl === "string" ? maybeUrl : typeof event === "string" ? event : null;
    const preventDefault =
      event && typeof event === "object" && "preventDefault" in event
        ? (event as { preventDefault?: unknown }).preventDefault
        : null;
    if (!url || typeof preventDefault !== "function") return;
    if (!isAllowedNavigation(url)) {
      preventDefault.call(event);
      const decision = options.resolveNavigation?.(url);
      if (decision && loadResolvedNavigation(decision)) return;
      const publicUrl = publicNavigationUrl(url);
      if (publicUrl) {
        rememberPublicOrigin(new URL(publicUrl).origin);
        void contents.loadURL(publicUrl).catch(() => options.onState("failed"));
        return;
      }
      const externalUrl = safeExternalHttpUrl(url);
      if (externalUrl) void shell.openExternal(externalUrl);
    }
  };
  contents.on("will-navigate", blockExternalNavigation);
  contents.on("will-redirect", blockExternalNavigation);
  contents.setWindowOpenHandler(({ url }) => {
    if (isAllowedNavigation(url)) {
      void contents.loadURL(url).catch(() => options.onState("failed"));
      return { action: "deny" };
    }
    const decision = options.resolveNavigation?.(url);
    if (decision && loadResolvedNavigation(decision)) return { action: "deny" };
    const publicUrl = publicNavigationUrl(url);
    if (publicUrl) {
      rememberPublicOrigin(new URL(publicUrl).origin);
      void contents.loadURL(publicUrl).catch(() => options.onState("failed"));
      return { action: "deny" };
    }
    const externalUrl = safeExternalHttpUrl(url);
    if (externalUrl) void shell.openExternal(externalUrl);
    return { action: "deny" };
  });
  contents.on("did-start-loading", () => {
    snapshotContentGeneration += 1;
    retainedSnapshotDataUrl = null;
    options.onState("loading");
  });
  contents.on("did-finish-load", () => {
    product?.ready();
    options.onState("ready");
    // Warm the first retained frame while the view is definitely paintable so
    // an immediate z-order change can fall back if the next capture is late.
    void captureSnapshot().catch((error: unknown) => {
      console.warn(
        "[embeds] retained frame warm-up failed:",
        error instanceof Error ? error.name : "UnknownError",
      );
    });
  });
  contents.on("did-fail-load", (_e, errorCode, _description, _validatedUrl, isMainFrame) => {
    if (isMainFrame === false) return;
    // -3 is ERR_ABORTED (e.g. a redirect); not a real failure.
    if (errorCode !== -3) options.onState("failed");
  });

  let attached = false;
  const detachFromWindow = () => {
    if (!attached) return;
    attached = false;
    // BrowserWindow emits "closed" after Electron has destroyed its native
    // contentView. OTA quit-and-install can therefore reach embed cleanup
    // after the parent is already gone; the child view is detached as part of
    // that destruction, so there is nothing left to remove explicitly.
    if (options.window.isDestroyed()) return;
    options.window.contentView.removeChildView(view);
  };

  return {
    setBounds(bounds: Bounds) {
      const { cornerRadius = 0, ...rectangle } = bounds;
      view.setBounds(rectangle);
      // Native views paint above renderer clipping. Hit targets stay outside
      // their rectangle because even rounded cutouts still capture clicks.
      view.setBorderRadius(cornerRadius);
    },
    getScale: () => contents.getZoomFactor(),
    setScale(factor: number) {
      contents.setZoomFactor(factor);
    },
    async loadUrl(url: string) {
      if (product) await product.loadUrl(url);
      else await contents.loadURL(url);
    },
    captureSnapshot,
    ...(sendPresentation ? { sendPresentation } : {}),
    attach() {
      if (attached) return;
      options.window.contentView.addChildView(view);
      attached = true;
      product?.setActive(true);
    },
    detach() {
      product?.setActive(false);
      detachFromWindow();
    },
    destroy() {
      product?.close();
      revokeViewerTransport?.();
      options.appBridge?.unregister(contents.id);
      if (sharedAppAuth) contents.session.webRequest.onBeforeSendHeaders(null);
      detachFromWindow();
      // WebContentsView is GC'd once detached and dereferenced; closing the
      // contents releases the renderer process promptly.
      if (!contents.isDestroyed()) contents.close();
    },
  };
}
