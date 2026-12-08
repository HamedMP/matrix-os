import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Button } from "../../design/primitives";
import { invoke, onEvent } from "../../lib/operator";
import { useConnection } from "../../stores/connection";
import { useUi } from "../../stores/ui";
import { readNativeEmbedBounds } from "./embed-bounds";
import { clipToNativeViewport, registerNativeHost } from "./native-viewport";
import { parkEmbed, takeParkedEmbed } from "./embed-parking";
import { nativeBrowserProduct } from "../../../../shared/browser-products";
import { DesktopAppSiteButton } from "../app-sites/DesktopAppSiteButton";
import { useSurfaceChromeHost } from "../desktop-shell/SurfaceChrome";
import { InstalledAppWindowMenu } from "../installed-apps/InstalledAppWindowMenu";
import type { CollaborativeAppDirectoryItem } from "@matrix-os/contracts";

// Hosts a main-process WebContentsView positioned over this element's rect.
// The remote content renders in an isolated partition with no IPC access.
// A WebContentsView is a native overlay that always paints above the renderer,
// so when this host's tab is inactive the view is DETACHED from the window
// (embed:set-active false) rather than moved off-screen (lesson L14).
interface EmbedHostCommonProps {
  active?: boolean;
  visible?: boolean;
  refreshRequest?: number;
  layoutRevision?: string;
  visualScale?: number;
  /**
   * The tab this view belongs to. With it, an unmount while the tab is still
   * open (a Desktop ↔ Studio switch) parks the view instead of closing it, and
   * the next mount re-attaches it (#4137).
   */
  persistKey?: string;
  /** Whether the `persistKey` tab is still open; a closed tab's view closes at once. */
  isOpen?: () => boolean;
}

type EmbedHostProps = EmbedHostCommonProps & (
  | { kind: "hosted-shell" }
  | { kind: "code-editor" }
  | { kind: "app"; slug: string; appIdentity?: string }
  | { kind: "shared-app"; target: CollaborativeAppDirectoryItem }
  | { kind: "browser"; url: string; /** WS-9 routed tab: the runtime slot that routes it. */ route?: string }
);

// react-doctor-disable-next-line react-doctor/no-high-complexity-react-function -- Native embed lifecycle, fallback states, and window chrome share one host and must stay synchronized.
export default function EmbedHost({
  ...props
}: EmbedHostProps) {
  const {
    kind,
  active: requestedActive = true,
  visible = requestedActive,
  refreshRequest,
  layoutRevision,
  visualScale = 1,
  } = props;
  // Every native host observes overlay leases, including hosts outside the
  // desktop window tree. Releasing the final lease restores only active hosts.
  const overlayOpen = useUi((state) => state.rendererOverlayCount > 0);
  const active = requestedActive && !overlayOpen;
  const slug = props.kind === "app" ? props.slug : undefined;
  const appIdentity = props.kind === "app" ? props.appIdentity : undefined;
  const sharedAppTarget = props.kind === "shared-app" ? props.target : undefined;
  const url = props.kind === "browser" ? props.url : undefined;
  const route = props.kind === "browser" ? props.route : undefined;
  const runtimeSlot = useConnection((connection) => connection.runtimeSlot);
  const product = nativeBrowserProduct(appIdentity ?? "", slug ?? "");
  const authGeneration = useConnection((connection) => product ? connection.authGeneration : 0);
  const [portalContainer, setPortalContainer] = useState<HTMLDivElement | null>(null);
  const surfaceChromeHost = useSurfaceChromeHost();
  const hostRef = useRef<HTMLDivElement>(null);
  const embedIdRef = useRef<string | null>(null);
  const activeRef = useRef(active);
  const persistKey = props.persistKey;
  const isOpenRef = useRef(props.isOpen);
  useLayoutEffect(() => { isOpenRef.current = props.isOpen; }, [props.isOpen]);
  const stateRef = useRef<string>("loading");
  const lastRefreshRequestRef = useRef(refreshRequest);
  useLayoutEffect(() => { activeRef.current = active; }, [active]);
  const intendedActiveRef = useRef(requestedActive);
  useLayoutEffect(() => { intendedActiveRef.current = requestedActive; }, [requestedActive]);
  const [openedEmbedRevision, setOpenedEmbedRevision] = useState(0);
  const [retryRevision, setRetryRevision] = useState(0);
  const [state, setState] = useState<"loading" | "ready" | "auth-required" | "host-offline" | "access-ended" | "needs-recheck" | "failed">("loading");
  const [snapshotDataUrl, setSnapshotDataUrl] = useState<string | null>(null);
  useLayoutEffect(() => { stateRef.current = state; }, [state]);
  // Default apps keep the Share host: the button shows only while one is still shared.
  const publishingChrome = useMemo(() => slug && visible && !product ? ({
    rightActions: (
      <span className="flex items-center gap-1.5">
        <DesktopAppSiteButton
          key={`${runtimeSlot}:${authGeneration}:${slug}`}
          appSlug={slug}
          portalContainer={portalContainer}
          buildEpoch={openedEmbedRevision}
        />
        <InstalledAppWindowMenu slug={slug} portalContainer={portalContainer} />
      </span>
    ),
  }) : null, [authGeneration, openedEmbedRevision, portalContainer, product, runtimeSlot, slug, visible]);

  useLayoutEffect(() => {
    if (!surfaceChromeHost) return;
    surfaceChromeHost.setChrome(publishingChrome);
    return () => surfaceChromeHost.setChrome(null);
  }, [publishingChrome, surfaceChromeHost]);

  // D53: an intended-active view gets clipped bounds even while an overlay lease detaches it,
  // so reattaching never shows it over a reserved Talk footer. Resolves whether main accepted.
  const reportBounds = useCallback(async (): Promise<boolean> => {
    const id = embedIdRef.current;
    const host = hostRef.current;
    if (!id || !host || !intendedActiveRef.current) return true;
    const result = await invoke("embed:set-bounds", {
      embedId: id,
      bounds: clipToNativeViewport(readNativeEmbedBounds(host, visualScale)),
    });
    return result.ok;
  }, [visualScale]);

  useEffect(() => {
    if (!requestedActive) return;
    // Before the view exists, embed:open itself carries the clipped bounds.
    return registerNativeHost(() => reportBounds());
  }, [reportBounds, requestedActive]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    embedIdRef.current = null;
    setState("loading");
    setSnapshotDataUrl(null);
    let disposed = false;
    let offState: (() => void) | null = null;
    const pendingStates = new Map<string, typeof state>();

    offState = onEvent("embed:state", (payload) => {
      const currentId = embedIdRef.current;
      if (payload.embedId === currentId) {
        setState(payload.state);
        return;
      }
      pendingStates.set(payload.embedId, payload.state);
    });

    const bounds = clipToNativeViewport(readNativeEmbedBounds(host, visualScale));

    const openRequest = kind === "hosted-shell" || kind === "code-editor"
      ? { kind, bounds, active: activeRef.current }
      : kind === "browser"
        ? { kind, url: url!, ...(route ? { route } : {}), bounds, active: activeRef.current }
        : kind === "shared-app"
          ? { kind, target: sharedAppTarget!, bounds, active: activeRef.current }
        : {
            kind,
            slug: slug!,
            ...(appIdentity ? { appIdentity } : {}),
            bounds,
            active: activeRef.current,
          };

    const openKey = JSON.stringify({ openRequest: { ...openRequest, bounds: null, active: null }, runtimeSlot, authGeneration, retryRevision });
    const reused = persistKey ? takeParkedEmbed(persistKey, openKey) : null;
    const attach = ({ embedId, state: initialState }: { embedId: string; state: typeof state }) => {
      embedIdRef.current = embedId;
      setOpenedEmbedRevision((revision) => revision + 1);
      setState(pendingStates.get(embedId) ?? initialState);
      pendingStates.delete(embedId);
      // Bounds first, then the current active state (handles a tab switch mid-open), so a
      // view is never attached at stale bounds.
      void reportBounds();
      void invoke("embed:set-active", { embedId, active: activeRef.current });
    };
    if (reused) attach(reused);
    else void invoke("embed:open", openRequest)
      .then(({ embedId, state: initialState }) => {
        if (disposed) {
          void invoke("embed:close", { embedId });
          return;
        }
        attach({ embedId, state: initialState });
      })
      .catch(() => {
        if (!disposed) setState("failed");
      });

    // ResizeObserver catches size changes; window resize catches position
    // shifts that don't change this element's own box.
    const observer = new ResizeObserver(() => reportBounds());
    observer.observe(host);
    const onWindowResize = () => reportBounds();
    window.addEventListener("resize", onWindowResize);

    return () => {
      disposed = true;
      observer.disconnect();
      window.removeEventListener("resize", onWindowResize);
      offState?.();
      const id = embedIdRef.current;
      embedIdRef.current = null;
      if (!id) return;
      const keep = persistKey && stateRef.current === "ready" && (isOpenRef.current?.() ?? false);
      if (keep) {
        void invoke("embed:set-active", { embedId: id, active: false });
        parkEmbed(persistKey, id, openKey, "ready");
      } else {
        void invoke("embed:close", { embedId: id });
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [appIdentity, kind, persistKey, retryRevision, route, runtimeSlot, sharedAppTarget, slug, url, authGeneration]);

  // Native views always paint above renderer windows. Keep a bounded local
  // frame under the detached view so obscured Matrix windows do not go blank.
  useEffect(() => {
    const id = embedIdRef.current;
    // While embed:open is pending there is no native view to attach yet. The
    // open resolution path applies activeRef.current before reporting bounds.
    if (!id) return;
    if (active) {
      setSnapshotDataUrl(null);
      void reportBounds();
      void invoke("embed:set-active", { embedId: id, active: true });
      return;
    }
    void invoke("embed:deactivate", { embedId: id }).then((result) => {
      if (embedIdRef.current !== id || activeRef.current) return;
      if (result.snapshotDataUrl) setSnapshotDataUrl(result.snapshotDataUrl);
    }).catch((error: unknown) => {
      console.warn(
        "[embeds] retained frame request failed:",
        error instanceof Error ? error.name : "UnknownError",
      );
      if (embedIdRef.current !== id || activeRef.current) return;
      void invoke("embed:set-active", { embedId: id, active: false }).catch(
        (fallbackError: unknown) => {
          console.warn(
            "[embeds] fallback detach failed:",
            fallbackError instanceof Error ? fallbackError.name : "UnknownError",
          );
        },
      );
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active]);

  // Retained WebContentsViews survive transient failures, but native views
  // always paint above React. Detach the retained view while a recovery or
  // terminal-state overlay is visible so the user can actually use it.
  useEffect(() => {
    if (state !== "failed" && state !== "host-offline" && state !== "access-ended" && state !== "needs-recheck") return;
    const id = embedIdRef.current;
    if (id) void invoke("embed:set-active", { embedId: id, active: false });
  }, [state]);

  // ResizeObserver sees size changes but not a pure move of the renderer host.
  // Native desktop surfaces pass their layout identity so position-only drags
  // also synchronize the main-process WebContentsView bounds.
  useEffect(() => {
    if (layoutRevision === undefined) return;
    const id = embedIdRef.current;
    if (id) void invoke("embed:set-scale", { embedId: id, factor: visualScale });
    reportBounds();
  }, [layoutRevision, openedEmbedRevision, reportBounds, visualScale]);

  useEffect(() => {
    if (refreshRequest === undefined || refreshRequest === lastRefreshRequestRef.current) return;
    const id = embedIdRef.current;
    if (!id || !activeRef.current) return;
    lastRefreshRequestRef.current = refreshRequest;
    setState("loading");
    void invoke("embed:reload", { embedId: id })
      .then((result) => {
        if (embedIdRef.current !== id) return;
        if (result.ok) reportBounds();
        else setState("failed");
      })
      .catch(() => {
        if (embedIdRef.current === id) setState("failed");
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, openedEmbedRevision, refreshRequest]);

  return (
    <div ref={setPortalContainer} data-testid="created-app-surface" className="relative isolate flex min-h-0 flex-1 flex-col overflow-hidden">
      <div
        ref={hostRef}
        data-native-embed-host={active ? "active" : requestedActive ? "detached" : "inactive"}
        className="ph-no-capture relative min-h-0 flex-1"
        style={{ background: "var(--bg-app)" }}
      >
        {snapshotDataUrl ? (
          <img
            data-testid="embed-retained-frame"
            src={snapshotDataUrl}
            alt=""
            aria-hidden="true"
            draggable={false}
            className="pointer-events-none absolute inset-0 size-full object-fill"
          />
        ) : null}
        {state === "loading" ? (
          <div className="absolute inset-0 flex items-center justify-center">
            <span className="status-pulse text-sm" style={{ color: "var(--text-tertiary)" }}>
              Loading…
            </span>
          </div>
        ) : null}
        {state === "auth-required" ? (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-3">
            <p className="text-sm" style={{ color: "var(--text-secondary)" }}>
              This surface needs you to sign in again.
            </p>
            <Button
              variant="primary"
              onClick={() => {
                const id = embedIdRef.current;
                if (id) {
                  setState("loading");
                  void invoke("embed:retry-auth", { embedId: id })
                    .then((result) => {
                      if (embedIdRef.current !== id) return;
                      if (result.ok) reportBounds();
                      else setState((current) => current === "loading" ? "auth-required" : current);
                    })
                    .catch(() => {
                      if (embedIdRef.current === id) setState("auth-required");
                    });
                }
              }}
            >
              Retry sign-in
            </Button>
          </div>
        ) : null}
        {state === "failed" ? (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-3">
            <span className="text-sm" style={{ color: "var(--text-secondary)" }}>
              {product ? `${product.name} is unavailable on this computer.` : "Couldn't load this surface."}
            </span>
            <Button
              variant="primary"
              onClick={() => {
                setState("loading");
                setRetryRevision((revision) => revision + 1);
              }}
            >
              Try again
            </Button>
          </div>
        ) : null}
      {state === "host-offline" || state === "access-ended" || state === "needs-recheck" ? (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-[var(--bg-app)]">
          <span className="text-sm" style={{ color: "var(--text-secondary)" }}>
            {state === "host-offline"
              ? "The owner’s computer is offline. This app is still open."
              : state === "needs-recheck"
                ? "The owner needs to check this app again."
                : "Access to this shared app has ended."}
          </span>
          {state === "host-offline" ? <Button variant="primary" onClick={() => {
            const id = embedIdRef.current;
            if (!id) return;
            setState("loading");
            void invoke("embed:reload", { embedId: id }).then((result) => {
              if (embedIdRef.current !== id) return;
              if (result.ok) reportBounds();
              else setState("host-offline");
            }).catch(() => {
              if (embedIdRef.current === id) setState("host-offline");
            });
          }}>Try again</Button> : null}
        </div>
      ) : null}
      </div>
    </div>
  );
}
