"use client";

import { RemoteBrowserView } from "./RemoteBrowserView";
import { remoteBrowserSurfaceForPath } from "@matrix-os/contracts";
import { BrowserLabView } from "./BrowserLabView";
import { WhiteboardShareDialog } from "./WhiteboardShareDialog";
import { resolveAppBridgeLaunch } from "@/lib/app-bridge-launch";
import { prepareBridgeFetchRequest, resolveBridgeFetchUrl } from "./app-viewer-bridge-request";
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
import { useFileWatcher } from "@/hooks/useFileWatcher";
import { useSocket } from "@/hooks/useSocket";
import {
  handleBridgeMessage,
  buildBridgeScript,
  getThemeVariables,
  type BridgeHandler,
  type ThemeVars,
} from "@/lib/os-bridge";
import { getGatewayUrl } from "@/lib/gateway";
import { WHITEBOARD_DRAFT_PATH } from "@matrix-os/contracts/whiteboard-drafts";
import { parseWhiteboardDraftBridgePayload, requestWhiteboardDraft, whiteboardDraftScope } from "@/lib/whiteboard-draft-store";
import { openAppSession } from "@/lib/app-session";
import { capturePostHogEvent } from "@/lib/posthog-client";
import { createCoalescedBridgeDataHandler, type BridgeDataRequest } from "@/lib/app-data-write-queue";
import { MATRIX_TELEMETRY_EVENTS } from "@matrix-os/observability/events";
import { MAX_APP_KV_REQUEST_BYTES, type CollaborativeAppDirectoryItem, type CollaborativeAppParticipant } from "@matrix-os/contracts";
import { useBrowserOrigin } from "@/hooks/useBrowserOrigin";
import { createShellCollaborationApi, releaseShellCollaborationApi } from "@/lib/collaboration";
import {
  createOwnerCollaborativeAppTransport,
  type OwnerCollaborativeAppTransport,
} from "@/lib/owner-collaborative-app-transport";
import { z } from "zod/v4";
import {
  APP_IFRAME_SANDBOX,
  appIframePermissions,
  extractSlug,
  appIdentityFromPath,
  appDataChangeMessageForIdentity,
  shouldRenderAppIframe,
  injectBridgeIntoAppHtml,
} from "./app-viewer-helpers";

const GATEWAY_URL = getGatewayUrl();
const SESSION_REFRESH_DEBOUNCE_MS = 2000;
const BRIDGE_FETCH_TIMEOUT_MS = 10_000;
const WhiteboardShareMessage = z.strictObject({ type: z.literal("os:whiteboard-share"), boardId: z.uuid() });
const OwnerCollaborationRequestSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("query"), action: z.unknown() }).strict(),
  z.object({ kind: z.literal("mutate"), action: z.unknown(), expectedRevision: z.string() }).strict(),
  z.object({ kind: z.literal("retry_mutation") }).strict(),
]);

interface AppViewerProps {
  path: string;
  sharedAppTarget?: CollaborativeAppDirectoryItem;
  sharedWhiteboard?: {
    query(input: unknown, signal: AbortSignal): Promise<unknown>;
    subscribe(refresh: () => void): () => void;
  };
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

function readCurrentTheme(): ThemeVars {
  if (typeof document === "undefined") return {};
  const style = getComputedStyle(document.documentElement);
  return getThemeVariables(style);
}

function readCurrentDesign(): string {
  if (typeof document === "undefined") return "flat";
  return document.documentElement.dataset.themeStyle ?? "flat";
}

async function handleBridgeFetch(appName: string, payload: unknown, port: MessagePort, signal: AbortSignal): Promise<void> {
  try {
    const bound = prepareBridgeFetchRequest(appName, payload);
    const requestInit = bound.init;
    const response = await fetch(resolveBridgeFetchUrl(getGatewayUrl(), bound.url), {
      method: requestInit.method,
      headers: requestInit.headers,
      body: requestInit.body,
      signal: AbortSignal.any([signal, AbortSignal.timeout(appBridgeTimeoutMs(bound.url))]),
      redirect: "error",
    });
    const body = await readAppBridgeResponse(response, bound);
    if (!signal.aborted) port.postMessage({ ok: response.ok, status: response.status, body: response.ok ? body : null });
  } catch (err: unknown) {
    console.warn("[app-viewer] bridge fetch unavailable", err instanceof Error ? err.name : "UnknownError");
    if (!signal.aborted) port.postMessage({ ok: false, error: "App request unavailable" });
  } finally {
    port.close();
  }
}

async function handleSharedWhiteboardFetch(
  shared: NonNullable<AppViewerProps["sharedWhiteboard"]>,
  appName: string,
  payload: unknown,
  port: MessagePort,
  signal: AbortSignal,
): Promise<void> {
  try {
    const request = prepareBridgeFetchRequest(appName, payload);
    if (appName !== "whiteboard" || request.url !== "/api/bridge/query" || typeof request.init.body !== "string") {
      throw new Error("Shared Whiteboard operation unavailable");
    }
    const body = await shared.query(JSON.parse(request.init.body), signal);
    if (!signal.aborted) port.postMessage({ ok: true, body });
  } catch (error: unknown) {
    console.warn("[whiteboard] scoped query unavailable", error instanceof Error ? error.name : "UnknownError");
    if (!signal.aborted) port.postMessage({ ok: false });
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
  if (props.sharedAppTarget) return <SharedAppWebViewer target={props.sharedAppTarget} />;
  const surface = remoteBrowserSurfaceForPath(props.path);
  if (surface) return <RemoteBrowserView key={`${getGatewayUrl()}:${surface}`} surface={surface} active={props.active ?? true}
    onOpenCloudDesktop={props.onOpenApp ? () => props.onOpenApp!("Cloud desktop", "__cloud-desktop__") : undefined}
    onOpenBrowser={props.onOpenApp ? () => props.onOpenApp!("Browser", "__browser__") : undefined} />;

  // This reserved diagnostic surface is compiled with Matrix. Owner HTML never
  // receives elevated iframe permissions; all other apps keep their sandbox.
  if (extractSlug(props.path) === "browser-lab") return <BrowserLabView key={getGatewayUrl()} />;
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
function SandboxedAppViewer({ path, sessionId, onOpenApp, inlineShareControls = false, sharedWhiteboard }: AppViewerProps) {
  const [refreshKey, setRefreshKey] = useState(0);
  const [iframeHtml, setIframeHtml] = useState<string | null>(null);
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const { send, subscribe } = useSocket();
  const browserOrigin = useBrowserOrigin();
  const organization = useCollaborationOrganization();
  const [shareBoardId, setShareBoardId] = useState<string | null>(null);
  const ownerParticipant = useOwnerCollaborationParticipant();
  // react-doctor-disable-next-line react-doctor/no-event-handler -- pure derived value computed from the `path` prop during render, not a DOM event handler or effect-driven side effect.
  const appName = appIdentityFromPath(path);
  const actorId = ownerParticipant?.actorId;
  const slug = extractSlug(path);
  const canShareWhiteboard = slug === "whiteboard" && !sharedWhiteboard && organization.status === "member";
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

  // Legacy file paths can only receive the bridge when same-origin DOM access is
  // available. Runtime apps use srcdoc injection below so the sandbox can omit
  // allow-same-origin.
  useEffect(() => {
    const iframe = iframeRef.current;
    const slug = extractSlug(path);
    if (!iframe || slug) return;

    const onLoad = () => {
      try {
        const themeVars = readCurrentTheme();
        const script = buildBridgeScript(appName, themeVars, readCurrentDesign(), ownerParticipant);
        // Inject bridge directly into iframe DOM, then trigger reload.
        const doc = iframe.contentDocument;
        if (doc) {
          const el = doc.createElement("script");
          // Bridge + zoom forwarding in a single script injection.
          el.textContent = script
            + `\n;if(window.MatrixOS&&window.MatrixOS.db){useDb=true;}if(typeof loadData==="function"){loadData();}`
            + `\n;`;
          doc.head.appendChild(el);
        } else {
          console.warn("[app-viewer] bridge injection skipped: iframe document is not accessible");
        }
      } catch (err) {
        // Cross-origin iframe -- bridge injection isn't possible.
        // SecurityError is expected; anything else worth logging.
        if (!(err instanceof DOMException) || err.name !== "SecurityError") {
          console.warn("[app-viewer] bridge injection failed:", err instanceof Error ? err.message : String(err));
        }
      }
    };

    iframe.addEventListener("load", onLoad);
    return () => iframe.removeEventListener("load", onLoad);
  }, [appName, ownerParticipant, path, refreshKey]);

  // Observe theme changes and broadcast to iframe (T2071)
  useEffect(() => {
    const iframe = iframeRef.current;
    if (!iframe) return;

    const observer = new MutationObserver(() => {
      try {
        const themeVars = readCurrentTheme();
        iframe.contentWindow?.postMessage(
          { type: "os:theme-update", payload: themeVars, design: readCurrentDesign() },
          "*",
        );
      } catch (err) {
        // Cross-origin postMessage can reject when the iframe is unloading.
        if (!(err instanceof DOMException)) {
          console.warn("[app-viewer] theme update failed:", err instanceof Error ? err.message : String(err));
        }
      }
    });

    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["style", "class", "data-theme-style"],
    });

    return () => observer.disconnect();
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
        if (sharedWhiteboard) {
          void handleSharedWhiteboardFetch(sharedWhiteboard, appName, data.payload, port, controller.signal)
            .finally(() => pending.delete(port));
        } else if (data.payload?.url === WHITEBOARD_DRAFT_PATH && appName === "whiteboard") {
          void (async () => {
            try {
              const scope = whiteboardDraftScope(actorId, getGatewayUrl());
              if (!scope) throw new Error("Draft owner unavailable");
              const input: unknown = JSON.parse(parseWhiteboardDraftBridgePayload(data.payload));
              const body = await requestWhiteboardDraft(window.indexedDB, scope, input);
              if (!controller.signal.aborted) port.postMessage({ ok: true, body });
            } catch (cause: unknown) {
              console.warn("[whiteboard] draft request unavailable", cause instanceof Error ? cause.name : "UnknownError");
              if (!controller.signal.aborted) port.postMessage({ ok: false });
            } finally {
              pending.delete(port);
              port.close();
            }
          })();
        } else {
          void handleBridgeFetch(appName, data.payload, port, controller.signal).finally(() => pending.delete(port));
        }
        return;
      }
      if (sharedWhiteboard) return;
      if (canShareWhiteboard && data?.type === "os:whiteboard-share" && event.source === iframeRef.current?.contentWindow
        && (event.origin === window.location.origin || event.origin === "null")) {
        const message = WhiteboardShareMessage.safeParse(data);
        if (message.success) setShareBoardId(message.data.boardId);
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
  }, [send, sessionId, onOpenApp, appName, actorId, path, refreshKey, sharedWhiteboard, canShareWhiteboard]);

  // Forward data:change events to iframe for auto-update
  useEffect(() => {
    if (sharedWhiteboard) return sharedWhiteboard.subscribe(() => {
      iframeRef.current?.contentWindow?.postMessage({ type: "os:data-change", payload: { app: "whiteboard", key: "scenes" } }, "*");
    });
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
  }, [subscribe, appName, sharedWhiteboard]);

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
    if (!slug || !sessionReady) {
      // react-doctor-disable-next-line react-hooks-js/set-state-in-effect, react-doctor/no-adjust-state-on-prop-change -- clears the previously-loaded srcdoc when slug/session changes so a stale app's HTML is never shown while the new one loads; not derivable in render because the loaded HTML is the async result of the fetch below.
      setIframeHtml(null);
      return;
    }

    let cancelled = false;
    const baseHref = `${GATEWAY_URL}/apps/${slug}/`;
    fetch(baseHref, { signal: AbortSignal.timeout(BRIDGE_FETCH_TIMEOUT_MS) })
      .then((response) => {
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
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
          setIframeHtml(injectBridgeIntoAppHtml(
            html, appName, readCurrentTheme(), baseHref, readCurrentDesign(), participant ?? ownerParticipant,
            Boolean(sharedWhiteboard), canShareWhiteboard,
          ));
        }
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        console.warn("[app-viewer] app html bootstrap failed:", slug, err instanceof Error ? err.message : String(err));
        setIframeHtml(null);
      });

    return () => {
      cancelled = true;
    };
  }, [slug, sessionReady, appName, ownerParticipant, refreshKey, sharedWhiteboard, canShareWhiteboard]);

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

  // Runtime (slug) apps MUST only ever load through the bridged srcDoc — loading
  // the raw /apps/{slug}/ document in the iframe runs the app in the sandboxed,
  // null-origin context WITHOUT window.MatrixOS injected, so the app's data layer
  // sees no bridge and falls back to localStorage (SecurityError) or a direct
  // fetch (CORS/CSP). Hold on about:blank until the injected srcDoc HTML is ready;
  // never expose the un-bridged document. Legacy file paths keep /files/{path}.
  const iframeSrc = !slug ? `/files/${path}` : "about:blank";

  if (!shouldRenderAppIframe(path)) {
    return null;
  }

  return (
    <div className="relative isolate flex h-full w-full flex-col overflow-hidden">
      {canShareWhiteboard && browserOrigin && organization.organizationId && shareBoardId && <WhiteboardShareDialog
        key={`${organization.organizationId}/${shareBoardId}`} boardId={shareBoardId} organizationId={organization.organizationId}
        origin={browserOrigin} onClose={() => setShareBoardId(null)} />}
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
        srcDoc={slug && iframeHtml ? iframeHtml : undefined}
        className="min-h-0 w-full flex-1 border-0"
        sandbox={APP_IFRAME_SANDBOX}
        allow={iframeHtml ? appIframePermissions(slug) : undefined}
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
