"use client";

import { RemoteBrowserView } from "./RemoteBrowserView";
import { isSettingsDeepLink, parseSettingsConnectLink, remoteBrowserSurfaceForPath } from "@matrix-os/contracts";
import { BrowserLabView } from "./BrowserLabView";
import { resolveAppBridgeLaunch } from "@/lib/app-bridge-launch";
import { authorizeBridgeFetchRequest, resolveBridgeFetchUrl } from "./app-viewer-bridge-request";
import { readAppBridgeResponse, appBridgeTimeoutMs } from "./app-capability-request";
import {
  CollaborativeAppShareButton,
  SharedAppViewer,
  createSharedAppTransport,
} from "@matrix-os/ui/collaborative-app-sharing";
import { isShareableAppSlug } from "@matrix-os/ui/share";
import { shellApi } from "@/api/http";
import { useCollaborationOrganization } from "@/lib/collaboration-organization-state";
import { useOwnerCollaborationParticipant } from "@/lib/owner-collaboration-participant";

import { useState, useEffect, useMemo, useRef, useCallback } from "react";
import { useGatewayUrl } from "@/lib/use-gateway-url";
import { AppPublicationPending } from "./AppPublicationPending";
import { isPublicationPendingAnswer, useRetryWhilePublicationPending } from "./app-publication-pending";
import { AppPageBlocked } from "./AppPageBlocked";
import { useFileWatcher } from "@/hooks/useFileWatcher";
import { useSocket } from "@/hooks/useSocket";
import {
  handleBridgeMessage,
  type BridgeHandler,
  type ThemeVars,
} from "@/lib/os-bridge";
import { getGatewayUrl } from "@/lib/gateway";
import { openAppSession } from "@/lib/app-session";
import { capturePostHogEvent } from "@/lib/posthog-client";
import { createCoalescedBridgeDataHandler, type BridgeDataRequest } from "@/lib/app-data-write-queue";
import { MATRIX_TELEMETRY_EVENTS } from "@matrix-os/observability/events";
import { MAX_APP_KV_REQUEST_BYTES, type CollaborativeAppDirectoryItem, type CollaborativeAppParticipant } from "@matrix-os/contracts";
import { useBrowserOrigin } from "@/hooks/useBrowserOrigin";
import { APP_VIEWER_THEME_ATTRIBUTES, readAppViewerTheme } from "./desktop/app-viewer-studio-theme";
import { createShellCollaborationApi, releaseShellCollaborationApi } from "@/lib/collaboration";
import {
  createOwnerCollaborativeAppTransport,
  type OwnerCollaborativeAppTransport,
} from "@/lib/owner-collaborative-app-transport";
import { z } from "zod/v4";
import {
  APP_IFRAME_SANDBOX,
  extractSlug,
  appIdentityFromPath,
  appDataChangeMessageForIdentity,
  shouldRenderAppIframe,
  injectBridgeIntoAppHtml,
  appDocumentSource,
  isRunnableAppDocument,
} from "./app-viewer-helpers";

const GATEWAY_URL = getGatewayUrl();
const SESSION_REFRESH_DEBOUNCE_MS = 2000;
const BRIDGE_FETCH_TIMEOUT_MS = 10_000;
const OwnerCollaborationRequestSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("query"), action: z.unknown() }).strict(),
  z.object({ kind: z.literal("mutate"), action: z.unknown(), expectedRevision: z.string() }).strict(),
  z.object({ kind: z.literal("retry_mutation") }).strict(),
]);

interface AppViewerProps {
  path: string;
  sharedAppTarget?: CollaborativeAppDirectoryItem;
  active?: boolean;
  sessionId?: string;
  onOpenApp?: (name: string, path: string) => void;
  /**
   * Show organization sharing inside the app view. Only hosts without a title-bar
   * Share (Web Mobile) set this; Desktop and Canvas use the Share popover.
   */
  inlineShareControls?: boolean;
  visible?: boolean;
}

// D41/D47: the Appearance palette, or Studio tokens while a Studio view is active.
// swarm-stub: buildBridgeScript's 7th `studio` argument from WS-2 (6bdcc04801); until it lands the
// marker reaches the app through the os:theme-update posted on load and on every change.
function readCurrentTheme(): ThemeVars {
  if (typeof document === "undefined") return {};
  return readAppViewerTheme(document.documentElement).vars;
}

function postThemeUpdate(iframe: HTMLIFrameElement): void {
  try {
    const { vars, studio } = readAppViewerTheme(document.documentElement);
    iframe.contentWindow?.postMessage(
      { type: "os:theme-update", payload: vars, design: readCurrentDesign(), studio },
      "*",
    );
  } catch (err) {
    // Cross-origin postMessage can reject when the iframe is unloading.
    if (!(err instanceof DOMException)) {
      console.warn("[app-viewer] theme update failed:", err instanceof Error ? err.message : String(err));
    }
  }
}

function readCurrentDesign(): string {
  if (typeof document === "undefined") return "flat";
  return document.documentElement.dataset.themeStyle ?? "flat";
}

async function handleBridgeFetch(appName: string, payload: unknown, port: MessagePort, signal: AbortSignal): Promise<void> {
  try {
    const gatewayUrl = getGatewayUrl();
    const bound = await authorizeBridgeFetchRequest(appName, payload, { gatewayUrl, signal });
    const requestInit = bound.init;
    const response = await fetch(resolveBridgeFetchUrl(gatewayUrl, bound.url), {
      method: requestInit.method,
      headers: requestInit.headers,
      body: requestInit.body,
      signal: AbortSignal.any([signal, AbortSignal.timeout(appBridgeTimeoutMs(bound.url))]),
      redirect: "error",
    });
    // Even an empty or non-JSON refusal must retain its HTTP status across the frame boundary.
    if (!response.ok) {
      if (!signal.aborted) port.postMessage({ ok: false, status: response.status, body: null });
      void response.body?.cancel().catch((error: unknown) => console.warn("[app-viewer] response cleanup failed", error instanceof Error ? error.name : "UnknownError"));
      return;
    }
    const body = await readAppBridgeResponse(response, bound);
    if (!signal.aborted) port.postMessage({ ok: true, status: response.status, body });
  } catch (err: unknown) {
    console.warn("[app-viewer] bridge fetch unavailable", err instanceof Error ? err.name : "UnknownError");
    if (!signal.aborted) port.postMessage({ ok: false, error: "App request unavailable" });
  } finally {
    port.close();
  }
}

async function requestOwnerLegacyAppDatabase(action: unknown, signal?: AbortSignal): Promise<unknown> {
  const response = await fetch(`${GATEWAY_URL}/api/bridge/query`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(action),
    signal: signal
      ? AbortSignal.any([signal, AbortSignal.timeout(BRIDGE_FETCH_TIMEOUT_MS)])
      : AbortSignal.timeout(BRIDGE_FETCH_TIMEOUT_MS),
    redirect: "error",
  });
  const body = await readAppBridgeResponse(response, { url: "/api/bridge/query", init: {} });
  if (!response.ok) throw new Error("Collaboration unavailable");
  return body;
}

async function handleOwnerCollaborationRequest(
  payload: unknown,
  port: MessagePort,
  transport: OwnerCollaborativeAppTransport | null,
  signal: AbortSignal,
): Promise<void> {
  try {
    const request = OwnerCollaborationRequestSchema.parse(payload);
    if (!transport) throw new Error("Collaboration unavailable");
    const value = request.kind === "query"
      ? await transport.query(request.action, signal)
      : request.kind === "mutate"
        ? await transport.mutate(request.action, request.expectedRevision, signal)
        : await transport.retryMutation(signal);
    if (!signal.aborted) port.postMessage({ ok: true, value });
  } catch (error: unknown) {
    console.warn("[app-viewer] owner collaboration request unavailable", error instanceof Error ? error.name : "UnknownError");
    if (!signal.aborted) port.postMessage({ ok: false, error: "Collaboration unavailable" });
  } finally {
    port.close();
  }
}

const requestBridgeData: BridgeDataRequest = async (action, app, key, value) => {
  try {
    const requestBody = JSON.stringify({ action, app, key, value });
    if (new TextEncoder().encode(requestBody).length > MAX_APP_KV_REQUEST_BYTES) throw new Error("Bridge data request failed");
    const response = await fetch(`${GATEWAY_URL}/api/bridge/data`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: AbortSignal.timeout(BRIDGE_FETCH_TIMEOUT_MS),
      body: requestBody,
    });
    const body = await readAppBridgeResponse(response, { url: "/api/bridge/data", init: {} }) as { value?: unknown };
    if (!response.ok) return Promise.reject(new Error("Bridge data request failed"));
    return action === "read" ? body.value : undefined;
  } catch (err: unknown) {
    console.warn("[app-viewer] bridge data fetch failed:", err instanceof Error ? err.message : String(err));
    return Promise.reject(new Error("Bridge data request failed"));
  }
};

// App windows can be removed while their final writes are still draining.
// Keep one process-local queue so a newly opened viewer for the same app/key
// waits behind those writes instead of racing an independent component queue.
const bridgeDataHandler = createCoalescedBridgeDataHandler(requestBridgeData);

export function AppViewer(props: AppViewerProps) {
  const gatewayUrl = useGatewayUrl();
  if (props.sharedAppTarget) return <SharedAppWebViewer target={props.sharedAppTarget} />;
  const surface = remoteBrowserSurfaceForPath(props.path);
  if (surface) return <RemoteBrowserView key={`${gatewayUrl}:${surface}`} surface={surface} active={props.active ?? true}
    onOpenCloudDesktop={props.onOpenApp ? () => props.onOpenApp!("Cloud desktop", "__cloud-desktop__") : undefined}
    onOpenBrowser={props.onOpenApp ? () => props.onOpenApp!("Browser", "__browser__") : undefined} />;

  // This reserved diagnostic surface is compiled with Matrix. Owner HTML never
  // receives elevated iframe permissions; all other apps keep their sandbox.
  if (extractSlug(props.path) === "browser-lab") return <BrowserLabView key={gatewayUrl} />;
  return <SandboxedAppViewer {...props} />;
}

function SharedAppWebViewer({ target }: { target: CollaborativeAppDirectoryItem }) {
  const browserOrigin = useBrowserOrigin();
  const stableTarget = useMemo<CollaborativeAppDirectoryItem>(() => ({
    scopeId: target.scopeId,
    runtimeId: target.runtimeId,
    organizationId: target.organizationId,
    authorityGeneration: target.authorityGeneration,
    appId: target.appId,
    catalogId: target.catalogId,
    readinessId: target.readinessId,
    registrationIncarnation: target.registrationIncarnation,
    buildId: target.buildId,
    shareRevision: target.shareRevision,
    owner: { actorId: target.owner.actorId, displayName: target.owner.displayName },
  }), [
    target.scopeId, target.runtimeId, target.organizationId, target.authorityGeneration,
    target.appId, target.catalogId, target.readinessId, target.registrationIncarnation,
    target.buildId, target.shareRevision, target.owner.actorId, target.owner.displayName,
  ]);
  const [active, setActive] = useState<{
    origin: string;
    target: CollaborativeAppDirectoryItem;
    transport: ReturnType<typeof createSharedAppTransport>;
  } | null>(null);
  useEffect(() => {
    if (!browserOrigin) return;
    const api = createShellCollaborationApi(browserOrigin);
    const transport = createSharedAppTransport({ platform: api, direct: api.direct, target: stableTarget });
    let cancelled = false;
    queueMicrotask(() => {
      if (!cancelled) setActive({ origin: browserOrigin, target: stableTarget, transport });
    });
    return () => {
      cancelled = true;
      releaseShellCollaborationApi(api);
    };
  }, [browserOrigin, stableTarget]);
  const transport = active?.origin === browserOrigin && active.target === stableTarget ? active.transport : null;

  if (!transport) return <p role="status" className="p-8">Loading shared app…</p>;
  return <SharedAppViewer target={stableTarget} transport={transport} />;
}

// react-doctor-disable-next-line react-doctor/no-giant-component -- Legacy app-viewer orchestration remains one surface, while collaboration policy and transport are extracted into focused modules; this change only wires those bounded adapters.
function SandboxedAppViewer({ path, sessionId, onOpenApp, inlineShareControls = false }: AppViewerProps) {
  const [refreshKey, setRefreshKey] = useState(0);
  const [iframeHtml, setIframeHtml] = useState<string | null>(null);
  // The page whose answer said it is not the owner's own, so it can't run here.
  const [blockedUrl, setBlockedUrl] = useState<string | null>(null);
  // The app document the gateway refused because its install or update is still settling.
  const [pendingUrl, setPendingUrl] = useState<string | null>(null);
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const { send, subscribe } = useSocket();
  const browserOrigin = useBrowserOrigin();
  const ownerParticipant = useOwnerCollaborationParticipant();
  // react-doctor-disable-next-line react-doctor/no-event-handler -- pure derived value computed from the `path` prop during render, not a DOM event handler or effect-driven side effect.
  const appName = appIdentityFromPath(path);
  const slug = extractSlug(path);
  const notifyOwnerCollaborationChanged = useCallback(() => {
    try {
      iframeRef.current?.contentWindow?.postMessage({ type: "os:collaboration-change" }, "*");
    } catch (error: unknown) {
      if (!(error instanceof DOMException)) {
        console.warn("[app-viewer] collaboration change postMessage failed", error instanceof Error ? error.name : "UnknownError");
      }
    }
  }, []);
  const ownerCollaborationRef = useRef<OwnerCollaborativeAppTransport | null>(null);
  useEffect(() => {
    if (!browserOrigin || !slug) return;
    const collaborationApi = createShellCollaborationApi(browserOrigin);
    const ownerCollaboration = createOwnerCollaborativeAppTransport({
      appId: slug,
      api: { get: shellApi.get, direct: collaborationApi.direct },
      legacyRequest: requestOwnerLegacyAppDatabase,
      onChanged: notifyOwnerCollaborationChanged,
    });
    ownerCollaborationRef.current = ownerCollaboration;
    return () => {
      if (ownerCollaborationRef.current === ownerCollaboration) ownerCollaborationRef.current = null;
      ownerCollaboration.close();
      releaseShellCollaborationApi(collaborationApi);
    };
  }, [browserOrigin, slug, notifyOwnerCollaborationChanged]);

  useFileWatcher((changedPath: string, event: string) => {
    if (changedPath === path && event === "change") {
      setRefreshKey((k) => k + 1);
    }
  });

  // Runtime apps and legacy file apps (an HTML page of the owner's) both get the
  // bridge by srcdoc injection below, so the sandbox can omit allow-same-origin
  // and the frame is never pointed at a document the gateway would have to run.
  const source = useMemo(() => appDocumentSource(path, GATEWAY_URL), [path]);
  const documentUrl = source.kind === "file" ? null : source.url;
  const documentBaseHref = source.kind === "file" ? null : source.baseHref;

  // Observe theme changes and broadcast to iframe (T2071)
  useEffect(() => {
    const iframe = iframeRef.current;
    if (!iframe) return;

    const observer = new MutationObserver(() => postThemeUpdate(iframe));
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: [...APP_VIEWER_THEME_ATTRIBUTES],
    });
    // The bridge script carries the palette; this load-time update also delivers the Studio marker.
    const onLoad = () => postThemeUpdate(iframe);
    iframe.addEventListener("load", onLoad);

    return () => {
      observer.disconnect();
      iframe.removeEventListener("load", onLoad);
    };
  }, [refreshKey]);

  // Handle bridge messages from iframe
  // react-doctor-disable-next-line react-doctor/no-fetch-in-effect -- this effect only registers a window "message" listener; the fetch fires from the iframe bridge handler when a postMessage arrives (event-driven, not on mount/render) and already carries AbortSignal.timeout.
  useEffect(() => {
    const launches = new Set<AbortController>();
    const handler: BridgeHandler = {
      sendToKernel(text) {
        send({ type: "message", text, sessionId });
      },
      fetchData: bridgeDataHandler,
      openApp(name, requestedPath) {
        if (!onOpenApp || launches.size >= 8) return;
        // D29: a Settings link isn't an app; only the exact Connect Apps link goes to the launch router.
        if (isSettingsDeepLink(requestedPath)) {
          if (parseSettingsConnectLink(requestedPath)) onOpenApp(name, requestedPath);
          return;
        }
        const controller = new AbortController();
        launches.add(controller);
        void resolveAppBridgeLaunch(name, requestedPath, controller.signal)
          .then(target => { if (!controller.signal.aborted) onOpenApp(target.name, target.path); })
          .catch((error: unknown) => console.warn("[app-viewer] App launch unavailable", error instanceof Error ? error.name : "UnknownError"))
          .finally(() => launches.delete(controller));
      },
    };

    const pending = new Map<MessagePort, AbortController>();
    const onMessage = (event: MessageEvent) => {
      const data = event.data;
      if (data?.type === "os:bridge-dispose" && event.source === iframeRef.current?.contentWindow
        && (event.origin === window.location.origin || event.origin === "null") && data.app === appName) {
        for (const [port, controller] of pending) { controller.abort(); port.close(); }
        pending.clear();
        for (const controller of launches) controller.abort();
        launches.clear();
        return;
      }
      if (
        data?.type === "os:bridge-fetch"
        && event.source === iframeRef.current?.contentWindow
        && (event.origin === window.location.origin || event.origin === "null")
        && data.app === appName
        && event.ports[0]
      ) {
        const port = event.ports[0];
        if (pending.size >= 32) { port.postMessage({ ok: false, error: "App request unavailable" }); port.close(); return; }
        const controller = new AbortController();
        pending.set(port, controller);
        void handleBridgeFetch(appName, data.payload, port, controller.signal).finally(() => pending.delete(port));
        return;
      }
      if (
        data?.type === "os:collaboration-request"
        && event.source === iframeRef.current?.contentWindow
        && (event.origin === window.location.origin || event.origin === "null")
        && data.app === appName
        && event.ports[0]
      ) {
        const port = event.ports[0];
        if (pending.size >= 32) { port.postMessage({ ok: false, error: "Collaboration unavailable" }); port.close(); return; }
        const controller = new AbortController();
        pending.set(port, controller);
        void handleOwnerCollaborationRequest(data.payload, port, ownerCollaborationRef.current, controller.signal)
          .finally(() => pending.delete(port));
        return;
      }
      handleBridgeMessage(event, handler, {
        expectedSource: iframeRef.current?.contentWindow,
        expectedOrigins: new Set([window.location.origin, "null"]),
        expectedApp: appName,
      });
    };

    window.addEventListener("message", onMessage);
    return () => {
      window.removeEventListener("message", onMessage);
      for (const [port, controller] of pending) { controller.abort(); port.close(); }
      pending.clear();
      for (const controller of launches) controller.abort();
      launches.clear();
    };
  }, [send, sessionId, onOpenApp, appName, path, refreshKey]);

  // Forward data:change events to iframe for auto-update
  useEffect(() => {
    return subscribe((msg) => {
      if (msg.type === "data:change") {
        const iframe = iframeRef.current;
        if (!iframe) return;
        const msgApp = (msg as { app: string }).app;
        const msgKey = (msg as { key: string }).key;
        const change = appDataChangeMessageForIdentity(appName, msgApp, msgKey);
        if (change) {
          try {
            iframe.contentWindow?.postMessage(
              change,
              "*",
            );
          } catch (err) {
            if (!(err instanceof DOMException)) {
              console.warn("[app-viewer] data change postMessage failed:", err instanceof Error ? err.message : String(err));
            }
          }
        }
      }
    });
  }, [subscribe, appName]);

  const [sessionReady, setSessionReady] = useState(!slug);
  const lastRefreshAtRef = useRef(0);
  const refreshInFlightRef = useRef(false);

  useEffect(() => {
    capturePostHogEvent(MATRIX_TELEMETRY_EVENTS.SHELL_APP_OPENED, {
      app: slug ?? appName,
      runtime: slug ? "vite" : "file",
    });
  }, [appName, slug]);

  // Spec 063 session bootstrap: set the matrix_app_session__{slug} cookie
  // before the iframe ever navigates to /apps/{slug}/. Skipping this step
  // forces the browser to load the 401 interstitial first and recover via
  // postMessage, which races React's useEffect listener registration and
  // leaves the iframe stuck on "Refreshing session..." when the race loses.
  useEffect(() => {
    if (!slug) return;
    // react-doctor-disable-next-line react-hooks-js/set-state-in-effect -- async session bootstrap: reset the loading gate before the awaited openAppSession call, which flips sessionReady back true in .finally; guarded by the cancelled flag in cleanup.
    setSessionReady(false);
    let cancelled = false;
    openAppSession(slug, { gatewayUrl: GATEWAY_URL })
      .catch((err: unknown) => {
        // Log so failures are visible; the interstitial fallback path will
        // still retry via the session-expired postMessage handler below.
        console.warn("[app-viewer] session bootstrap failed:", slug, err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (!cancelled) setSessionReady(true);
      });
    return () => {
      cancelled = true;
    };
  }, [slug]);

  // react-doctor-disable-next-line react-doctor/no-cascading-set-state, react-doctor/no-fetch-in-effect -- guarded async app-HTML load: the setIframeHtml calls live in mutually-exclusive branches (clear-on-not-ready vs set-on-success), the fetch carries AbortSignal.timeout, and the cancelled flag in cleanup prevents post-unmount writes. The HTML is bootstrapped imperatively (srcdoc injection), not server-render-able here.
  useEffect(() => {
    if (!documentUrl || !documentBaseHref || !sessionReady) {
      // react-doctor-disable-next-line react-hooks-js/set-state-in-effect, react-doctor/no-adjust-state-on-prop-change -- clears the previously-loaded srcdoc when slug/session changes so a stale app's HTML is never shown while the new one loads; not derivable in render because the loaded HTML is the async result of the fetch below.
      setIframeHtml(null);
      return;
    }

    let cancelled = false;
    const baseHref = documentBaseHref;
    fetch(documentUrl, { signal: AbortSignal.timeout(BRIDGE_FETCH_TIMEOUT_MS) })
      // react-doctor-disable-next-line react-doctor/no-fetch-response-used-without-status-check -- the status is read right below: 409 pending, ok/404/410 settled, and a non-ok answer throws before response.text().
      .then((response) => {
        // A page, or the app gone (taken back), settles it; a passing failure such as a 503 is no
        // answer and keeps the window finishing and checking (Codex r12 P2-1).
        const pending = isPublicationPendingAnswer(source, response);
        const settled = response.ok || response.status === 404 || response.status === 410;
        if (!cancelled) setPendingUrl(current => (pending ? documentUrl : settled ? null : current));
        if (pending) throw new Error("Publication pending");
        // A file page runs only when the gateway marks it as the owner's own: Matrix
        // Store code read from a file route stays text and is never put in the frame.
        if (!isRunnableAppDocument(source, response)) {
          if (response.ok && !cancelled) setBlockedUrl(documentUrl);
          throw new Error(response.ok ? "Not an app page" : `HTTP ${response.status}`);
        }
        return response.text();
      })
      .then(async (html) => {
        let participant: CollaborativeAppParticipant | null = null;
        try {
          participant = await ownerCollaborationRef.current?.participant() ?? null;
        } catch (error: unknown) {
          console.warn("[app-viewer] owner collaboration context unavailable", error instanceof Error ? error.name : "UnknownError");
        }
        if (!cancelled) {
          // A runnable answer replaces an earlier refusal for the same page (it changed on disk).
          setBlockedUrl(null);
          setIframeHtml(injectBridgeIntoAppHtml(
            html, appName, readCurrentTheme(), baseHref, readCurrentDesign(), participant ?? ownerParticipant,
            // A legacy page's scripts and styles come from /files/, which answers no credentialed CORS request.
            source.kind === "page" ? "plain" : "credentialed",
          ));
        }
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        console.warn("[app-viewer] app html bootstrap failed:", slug ?? appName, err instanceof Error ? err.message : String(err));
        setIframeHtml(null);
      });

    return () => {
      cancelled = true;
    };
  }, [source, documentUrl, documentBaseHref, slug, sessionReady, appName, ownerParticipant, refreshKey]);

  // Cookie-expiry recovery: listen for matrix-os:session-expired from the
  // gateway's 401 interstitial HTML. Bumping refreshKey remounts the iframe
  // with a fresh DOM element so the browser issues a clean navigation that
  // picks up the new cookie (reassigning .src to the same URL is not reliable).
  useEffect(() => {
    if (!slug) return;

    const handler = async (event: MessageEvent) => {
      if (event.origin !== window.location.origin && event.origin !== "null") return;
      if (event.source !== iframeRef.current?.contentWindow) return;
      if (event.data?.type !== "matrix-os:session-expired") return;
      if (event.data?.slug !== slug) return;
      if (refreshInFlightRef.current) return;
      if (Date.now() - lastRefreshAtRef.current < SESSION_REFRESH_DEBOUNCE_MS) return;

      refreshInFlightRef.current = true;
      // Stamp the debounce BEFORE awaiting — otherwise a persistently failing
      // refresh (gateway down) would let every incoming session-expired event
      // through and flood the gateway with retries.
      lastRefreshAtRef.current = Date.now();
      // react-doctor-disable-next-line react-hooks-js/todo -- React Compiler cannot yet lower a try/finally (BuildHIR Todo: TryStatement with a finalizer); the finally block is required to clear refreshInFlightRef even when the session refresh throws, so the pattern is intentional and behavior-preserving.
      try {
        await openAppSession(slug, { gatewayUrl: GATEWAY_URL });
        setRefreshKey((k) => k + 1);
      } catch (err: unknown) {
        console.warn("[app-viewer] session refresh failed:", slug, err instanceof Error ? err.message : String(err));
      } finally {
        refreshInFlightRef.current = false;
      }
    };

    window.addEventListener("message", handler);
    return () => window.removeEventListener("message", handler);
  }, [slug]);

  const publicationPending = pendingUrl !== null && pendingUrl === documentUrl;
  const pendingRetry = useRetryWhilePublicationPending(slug, publicationPending ? pendingUrl : null, GATEWAY_URL, setRefreshKey);

  // Runtime (slug) apps MUST only ever load through the bridged srcDoc — loading
  // the raw /apps/{slug}/ document in the iframe runs the app in the sandboxed,
  // null-origin context WITHOUT window.MatrixOS injected, so the app's data layer
  // sees no bridge and falls back to localStorage (SecurityError) or a direct
  // fetch (CORS/CSP). Hold on about:blank until the injected srcDoc HTML is ready;
  // never expose the un-bridged document. A legacy file app (an HTML page) loads
  // the same way: the gateway serves /files/{page} inert to every request, frame
  // loads included. Only a file that is not a page keeps /files/{path}.
  const iframeSrc = source.kind === "file" ? source.src : "about:blank";

  if (!shouldRenderAppIframe(path)) {
    return null;
  }
  if (source.kind === "page" && blockedUrl === documentUrl) {
    return <AppPageBlocked path={path} />;
  }
  if (publicationPending) {
    return <AppPublicationPending stalled={pendingRetry.stalled} onCheckAgain={pendingRetry.checkAgain} />;
  }

  return (
    <div className="relative isolate flex h-full w-full flex-col overflow-hidden">
      {inlineShareControls && slug && isShareableAppSlug(slug) ? <OwnerCollaborativeAppSharingControls appId={slug} buildEpoch={refreshKey} onShareChanged={async () => {
        const participant = await ownerCollaborationRef.current?.refreshShare() ?? ownerParticipant;
        try {
          iframeRef.current?.contentWindow?.postMessage({ type: "os:collaboration-context", participant }, "*");
        } catch (error: unknown) {
          console.warn("[app-viewer] owner collaboration context update unavailable", error instanceof Error ? error.name : "UnknownError");
        }
      }} /> : null}
      <iframe
        ref={iframeRef}
        key={refreshKey}
        src={iframeSrc}
        srcDoc={source.kind !== "file" && iframeHtml ? iframeHtml : undefined}
        className="min-h-0 w-full flex-1 border-0"
        sandbox={APP_IFRAME_SANDBOX}
        title={path}
      />
    </div>
  );
}

function OwnerCollaborativeAppSharingControls({ appId, buildEpoch, onShareChanged }: {
  appId: string;
  buildEpoch: number;
  onShareChanged(): Promise<void>;
}) {
  const organization = useCollaborationOrganization();
  if (organization.status !== "member" || !organization.organizationId) return null;
  return <div className="flex items-start justify-end gap-2 border-b px-3 py-1.5">
    <CollaborativeAppShareButton appId={appId} api={shellApi} buildEpoch={buildEpoch}
      onShareChanged={onShareChanged}
      organizationId={organization.organizationId}
      organizationName={organization.organizationName ?? "your organization"} />
  </div>;
}
