"use client";

import { useCallback, useEffect, useEffectEvent, useReducer, useRef, useState } from "react";
import { getGatewayUrl, getGatewayWs } from "@/lib/gateway";
import { createSocketHealth } from "@/lib/socket-health";
import { useTerminalSettings } from "@/stores/terminal-settings";
import { buildAuthenticatedWebSocketUrl } from "@/lib/websocket-auth";
import { useVisualViewport } from "@/hooks/useVisualViewport";
import { ImageAddon } from "@xterm/addon-image";
import type { FitAddon } from "@xterm/addon-fit";
import type { Terminal } from "@xterm/xterm";
import { SHELL_Z_INDEX } from "@/lib/shell-layering";
import { createTerminalNativeHistory } from "@matrix-os/ui";
import { PaneControls } from "./PaneControls";
import { createTerminalKeyHandler } from "./terminal-key-handler";
import { useWebTerminalControls } from "./useWebTerminalControls";
import type { TerminalFontFamily, TerminalThemeId } from "@/stores/terminal-settings";
import { buildXtermTheme, getTerminalMinimumContrastRatio } from "./terminal-themes";
import { TerminalSearchBar } from "./TerminalSearchBar";
import { TerminalLinksTray } from "./TerminalLinksTray";
import { TerminalLinkContextMenu, type TerminalLinkMenuState } from "./TerminalLinkContextMenu";
import {
  INITIAL_TERMINAL_LINKS_STATE,
  activateTerminalLink,
  findTerminalLinkAtCell,
  mayContainTerminalLink,
  openTerminalLink,
  scanTerminalLinkOutput,
  terminalCellFromPointer,
  terminalLinksReducer,
} from "./terminal-links";
import { WebLinkProvider } from "./web-link-provider";
import { registerTerminalAddressLinks } from "./terminal-address-links";
import { watchTerminalLineReveal } from "./terminal-line-reveal";
import { cacheTerminal, removeCached, takeCached, type CachedTerminal } from "./terminal-cache";
import {
  closeStaleCachedSocket,
  discardStaleCachedTerminal,
  getCachedTerminalRestorePlan,
} from "./terminal-restore";
import { TERMINAL_INPUT_EVENT, type TerminalInputEventDetail } from "./terminal-input-event";
import { applyTerminalAppearance } from "./terminal-appearance";
import { ringTerminalBell } from "./terminal-bell";
import { buildTerminalFontStack } from "./terminal-fonts";
import { createCodexTuiCompatTransform, transformTerminalOutputForCompat, type CodexTuiCompatTransform } from "./codex-tui-compat";
import { createWebTerminalGridPresentation } from "./terminal-grid-presentation";
import { sendTerminalResize } from "./terminal-remote-resize";
import {
  correctTerminalPointerCoordinates,
  shouldCorrectTerminalPointerCoordinates,
} from "./terminal-soft-grid";
import {
  installTerminalPointerInterception,
  markTerminalZoomCorrected,
} from "./terminal-pointer-interception";
import {
  copyTerminalClipboardText,
  pasteClipboardIntoTerminal,
} from "./terminal-rich-paste";
import { sendTerminalInputFrame } from "./terminal-input-frame";
import {
  IMAGE_ADDON_OPTIONS,
  MAX_OSC52_BASE64_LENGTH,
  OSC52_ALLOWED_TARGETS,
  TERMINAL_FAST_SCROLL_SENSITIVITY,
  TERMINAL_LEGACY_LINE_HEIGHT,
  TERMINAL_LEGACY_OPTION_IS_META,
  TERMINAL_SCROLLBACK_LINES,
  TERMINAL_SCROLL_SENSITIVITY,
  applyXtermScrollOptions,
  applyXtermScrollSurface,
  applyXtermSurfaceBackground,
  describeReadyState,
  isAppleCommandPlatform,
  refreshTerminalRenderer,
  scrollTerminalViewportToBottom,
  shouldDisableWebglRenderer,
  suppressXtermNativeKeyboard,
  terminalDebug,
  terminalTelemetry,
  toDisposableWebglAddon,
  type CanonicalReplayRequest,
  type DisposableWebglAddon,
} from "./terminal-xterm-runtime";
import {
  isCanonicalShellSessionId,
  parseTerminalRefKey,
  terminalWebSocketPathForSession,
} from "./terminal-session-id";
import { createXtermLogger } from "./xterm-logger";
import { afterFirstPaint, terminalWebglPool, type WebglLease } from "@matrix-os/ui/terminal-webgl";
import { createTerminalCreditAcker, type TerminalCreditAcker } from "@matrix-os/ui/terminal-credit";
import { buildTerminalConnectionQuery } from "./terminal-connection-query";
import { createColdReplayVisibility, type ColdReplayVisibility } from "./cold-replay-visibility";
import { createTerminalReconnectPolicy } from "./terminal-reconnect-policy";
import { parseTerminalServerMessage, stripTerminalControls } from "./terminal-server-message";
import type { TerminalPaneProps } from "./terminal-pane-types";
import {
  terminalClipboardFailureFeedback,
  terminalClipboardSuccessFeedback,
  type TerminalClipboardFeedback,
} from "./terminal-clipboard-feedback";
import { useTerminalFocusRequest } from "./useTerminalFocusRequest";
import { useTerminalFilePaste } from "./useTerminalFilePaste";
import { TERMINAL_OVERLAY_BASE_STYLE, TerminalConnectionNotice, type ConnectionNotice } from "./TerminalConnectionNotice";
import type { TerminalCompatMode } from "@/stores/terminal-store";

const TERMINAL_INPUT_CHUNK_CHARS = 32_768;

function sendTerminalBinaryFrame(ws: WebSocket, terminalKey: string | null, data: string): boolean {
  const terminalRef = parseTerminalRefKey(terminalKey);
  if (!terminalRef || ws.readyState !== WebSocket.OPEN || data.length === 0) return false;
  for (const value of data) {
    if (value.charCodeAt(0) > 0xff) return false;
  }
  ws.send(JSON.stringify({ type: "binary", terminalRef, dataBase64: btoa(data) }));
  return true;
}

async function destroyCanonicalTerminalTab(
  terminalRef: NonNullable<ReturnType<typeof parseTerminalRefKey>>,
): Promise<void> {
  try {
    const response = await fetch(
      `${getGatewayUrl()}/api/terminal/workspaces/${encodeURIComponent(terminalRef.workspaceId)}/tabs/${encodeURIComponent(terminalRef.tabId)}`,
      {
        method: "DELETE",
        keepalive: true,
        signal: AbortSignal.timeout(10_000),
      },
    );
    if (!response.ok) {
      console.warn("[terminal] Failed to destroy explicitly closed terminal tab");
    }
  } catch (error: unknown) {
    console.warn(
      "[terminal] Failed to destroy explicitly closed terminal tab",
      error instanceof DOMException && error.name === "AbortError" ? "request timed out" : "request failed",
    );
  }
}
// react-doctor-disable-next-line react-doctor/no-giant-component, react-doctor/no-many-boolean-props -- cohesive xterm lifecycle owner: terminal creation, WS attach/replay, fit/resize, addon wiring, and caching are one tightly-coupled effect graph that cannot be split without leaking refs across components; the boolean props (isFocused, isClosing, allowRemoteResize, suppressNativeKeyboard) are independent terminal modes, not a hidden variant enum, so collapsing them into an options object would obscure call sites.
export function TerminalPane({
  paneId,
  cwd,
  theme,
  paneTheme,
  isFocused,
  focusRequestId = 0,
  sessionId: initialSessionId,
  chatId,
  claudeMode,
  startupCommand,
  compatMode,
  onFocus,
  onSessionAttached,
  onSessionEnded,
  isClosing,
  shouldCacheOnUnmount,
  shouldDestroyOnUnmount,
  allowRemoteResize = true,
  suppressNativeKeyboard = false,
  ownership,
  canvasZoom = 1,
}: TerminalPaneProps) {
  const observeFirst = ownership === "observe-first";
  const terminalThemeId = useTerminalSettings((s) => s.themeId);
  // The pane palette wins over the account palette. Font and input settings still come from the account.
  const accountXtermTheme = useTerminalSettings((s) => paneTheme ?? s.account?.xtermTheme ?? null);
  const terminalFontSize = useTerminalSettings((s) => s.account?.fontSize ?? s.fontSize);
  const terminalFontFamily = useTerminalSettings((s) => s.account?.fontFamily ?? s.fontFamily);
  const terminalLigatures = useTerminalSettings((s) => s.account?.ligatures ?? s.ligatures);
  const terminalCursorStyle = useTerminalSettings((s) => s.account?.cursorStyle ?? s.cursorStyle);
  const terminalSmoothScroll = useTerminalSettings((s) => s.smoothScroll);
  const cursorBlink = useTerminalSettings((s) => s.account?.cursorBlink ?? s.cursorBlink);
  const accountLineHeight = useTerminalSettings((s) => s.account?.lineHeight);
  const accountScrollback = useTerminalSettings((s) => s.account?.scrollback);
  const accountOptionAsMeta = useTerminalSettings((s) => s.account?.optionAsMeta);
  const accountPadding = useTerminalSettings((s) => s.account?.padding);
  const accountBell = useTerminalSettings((s) => s.account?.bell ?? "off");
  const terminalSurfaceTheme = buildXtermTheme(theme, terminalThemeId, accountXtermTheme);
  const terminalSurfaceBackground = terminalSurfaceTheme.background;
  // Visual-viewport state drives keyboard-aware re-fitting on mobile: when the
  // iOS soft keyboard opens the layout viewport doesn't shrink, so the terminal
  // host must re-fit to the visible band or the prompt hides behind the keyboard.
  const { height: viewportHeight, offsetTop: viewportOffsetTop, keyboardOpen } = useVisualViewport();
  const containerRef = useRef<HTMLDivElement>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const termRef = useRef<Terminal | null>(null);
  const fitAddonRef = useRef<unknown>(null);
  const searchAddonRef = useRef<unknown>(null);
  const sessionIdRef = useRef<string | null>(initialSessionId ?? null);
  const lastSeqRef = useRef<number>(0);
  const hasReplayCursorRef = useRef(false);
  // No presentation has been painted yet, even if attach announces a replay cursor.
  const lastPresentationRevisionRef = useRef(-1);
  const reconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingReconnectBannerTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const wsGenerationRef = useRef(0);
  const copyOperationGenerationRef = useRef(0);
  const pasteOperationGenerationRef = useRef(0);
  const clipboardOperationSequenceRef = useRef(0);
  const onSessionAttachedRef = useRef(onSessionAttached);
  const onSessionEndedRef = useRef(onSessionEnded);
  const shouldCacheOnUnmountRef = useRef(shouldCacheOnUnmount);
  const shouldDestroyOnUnmountRef = useRef(shouldDestroyOnUnmount);
  const webglAddonRef = useRef<DisposableWebglAddon | null>(null);
  const webglContextLossDisposableRef = useRef<{ dispose: () => void } | null>(null);
  const webglRecreateAttemptedRef = useRef(false);
  // One of the window's bounded WebGL contexts (spec 2772 P9); evicted, the pane draws with the DOM renderer.
  const webglLeaseRef = useRef<WebglLease | null>(null);
  // credit-v1 acks (spec 2772 P7); kept across cache restores that reuse the socket and its offer.
  const creditAckerRef = useRef<TerminalCreditAcker | null>(null);
  const onDataDisposableRef = useRef<{ dispose: () => void } | null>(null);
  const onBinaryDisposableRef = useRef<{ dispose: () => void } | null>(null);
  const binaryInputSupportedRef = useRef(false);
  const hasWriteOwnershipRef = useRef(false);
  const hasExclusiveOwnershipRef = useRef(false);
  const requestedOwnershipRef = useRef<"exclusive" | "observe" | null>(observeFirst ? "observe" : isFocused ? "exclusive" : null);
  const onResizeDisposableRef = useRef<{ dispose: () => void } | null>(null);
  const onBellDisposableRef = useRef<{ dispose: () => void } | null>(null);
  const bellModeRef = useRef(accountBell);
  // The account look can arrive while xterm is still loading; a terminal created
  // after that reads these and re-applies the latest look once it exists.
  const accountTerminalOptionsRef = useRef<{ lineHeight?: number; scrollback?: number; optionAsMeta?: boolean }>({});
  const applyAccountAppearanceRef = useRef<() => void>(() => undefined);
  const initialStartupCommandRef = useRef(startupCommand);
  const [searchOpen, setSearchOpen] = useState(false);
  const [terminalLinks, dispatchTerminalLinks] = useReducer(
    terminalLinksReducer,
    INITIAL_TERMINAL_LINKS_STATE,
  );
  const [linkContextMenu, setLinkContextMenu] = useState<TerminalLinkMenuState | null>(null);
  const [clipboardFeedback, setClipboardFeedback] = useState<TerminalClipboardFeedback | null>(null);
  const [connectionNotice, setConnectionNotice] = useState<ConnectionNotice | null>(null);
  const [controlsConnection, setControlsConnection] = useState<{ sessionName: string | null; connected: boolean }>({ sessionName: null, connected: false });
  const { controls, handleKeyEvent: handleControlKeyEvent, paneMenu } = useWebTerminalControls({
    paneId, sessionName: controlsConnection.sessionName,
    enabled: controlsConnection.connected && isFocused && !isClosing,
    wsRef, termRef,
  });
  const resumeLeaseRef = useRef<(reason?: "session-change") => void>(() => undefined);
  const wasFocusedRef = useRef(isFocused);
  const outputBufferRef = useRef("");
  const commandBlockBufferRef = useRef("");
  const activeCommandBlockRef = useRef(false);
  const linkDetectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isClosingRef = useRef(false);
  const heartbeatRef = useRef<ReturnType<typeof createSocketHealth> | null>(null);
  const isFocusedRef = useRef(isFocused);
  const allowRemoteResizeRef = useRef(allowRemoteResize);
  const compatModeRef = useRef<TerminalCompatMode | undefined>(compatMode);
  const codexCompatTransformRef = useRef<CodexTuiCompatTransform | null>(null);
  const softGridScaleRef = useRef(1);
  const softGridLayoutRef = useRef<(() => void) | null>(null);
  const viewportMeasureRef = useRef<(() => void) | null>(null);
  const terminalFontSizeRef = useRef(terminalFontSize);
  const collapseTerminalLinks = useCallback(() => {
    dispatchTerminalLinks({ type: "collapse" });
  }, []);
  const dismissTerminalLinks = useCallback(() => {
    dispatchTerminalLinks({ type: "dismiss" });
  }, []);
  const closeLinkContextMenu = useCallback(() => {
    setLinkContextMenu(null);
    (termRef.current as Terminal | null)?.focus();
  }, []);
  const reportClipboardFailure = useCallback((sequence: number, message: string) => {
    setClipboardFeedback((current) => terminalClipboardFailureFeedback(current, sequence, message));
  }, []);
  const reportClipboardSuccess = useCallback((sequence: number) => {
    setClipboardFeedback((current) => terminalClipboardSuccessFeedback(current, sequence));
  }, []);
  const copyTerminalSelection = useCallback((selection: string) => {
    const operation = ++copyOperationGenerationRef.current;
    const feedbackSequence = ++clipboardOperationSequenceRef.current;
    const initiatingSession = sessionIdRef.current;
    const canCommit = () => copyOperationGenerationRef.current === operation
      && sessionIdRef.current === initiatingSession;
    void copyTerminalClipboardText({
      clipboard: typeof navigator !== "undefined" ? navigator.clipboard : undefined,
      text: selection,
      canCommit,
    }).then((result) => {
      if (!canCommit() || result === "cancelled") return;
      if (result === "success") {
        reportClipboardSuccess(feedbackSequence);
      } else {
        reportClipboardFailure(feedbackSequence, "Clipboard copy failed. Try again.");
      }
    }).catch((error: unknown) => {
      console.warn("[terminal] clipboard copy unavailable", {
        category: error instanceof DOMException ? error.name : "clipboard-error",
      });
      if (canCommit()) reportClipboardFailure(feedbackSequence, "Clipboard copy failed. Try again.");
    });
  }, [reportClipboardFailure, reportClipboardSuccess]);
  const pasteTerminalClipboard = useCallback((submit = false) => {
    const operation = ++pasteOperationGenerationRef.current;
    const feedbackSequence = ++clipboardOperationSequenceRef.current;
    const initiatingSession = sessionIdRef.current;
    const initiatingSocket = wsRef.current;
    const initiatingSocketGeneration = wsGenerationRef.current;
    const canCommit = () => pasteOperationGenerationRef.current === operation
      && sessionIdRef.current === initiatingSession
      && wsRef.current === initiatingSocket
      && wsGenerationRef.current === initiatingSocketGeneration;
    void pasteClipboardIntoTerminal({
      clipboard: typeof navigator !== "undefined" ? navigator.clipboard : undefined,
      gatewayUrl: getGatewayUrl(),
      ws: initiatingSocket,
      terminalKey: initiatingSession,
      submit,
      canCommit,
    }).then((result) => {
      if (!canCommit() || result === "cancelled") return;
      if (result === "failed" || result === "unavailable") {
        reportClipboardFailure(feedbackSequence, "Clipboard paste failed. Try again or paste a saved file with `mos shell paste-file`.");
      } else if (result === "image" || result === "text") {
        reportClipboardSuccess(feedbackSequence);
      }
    }).catch((error: unknown) => {
      console.warn("[terminal] clipboard paste unavailable", {
        category: error instanceof DOMException ? error.name : "clipboard-error",
      });
      if (canCommit()) {
        reportClipboardFailure(feedbackSequence, "Clipboard paste failed. Try again or paste a saved file with `mos shell paste-file`.");
      }
    });
  }, [reportClipboardFailure, reportClipboardSuccess]);
  const pasteTerminalClipboardEvent = useEffectEvent(pasteTerminalClipboard);
  const selectAllTerminal = useCallback(() => {
    (termRef.current as Terminal | null)?.selectAll();
  }, []);

  // Latest-value refs kept in sync during render so the long-lived init effect
  // (and the cleanup it returns) read current prop values without re-running and
  // tearing down the WebSocket/xterm session on every prop change. Writing these
  // during render rather than in an effect is intentional: it guarantees the
  // values are current before any event handler or the cleanup closure reads them.
  // react-doctor-disable-next-line react-hooks-js/refs -- intentional latest-value ref sync (see comment above); moving to an effect would expose stale values to synchronous reads.
  onSessionAttachedRef.current = onSessionAttached;
  // react-doctor-disable-next-line react-hooks-js/refs, react-doctor/no-ref-current-in-render -- latest-value ref read by the long-lived WebSocket error handler without reconnecting when the callback changes.
  onSessionEndedRef.current = onSessionEnded;
  // react-doctor-disable-next-line react-hooks-js/refs -- intentional latest-value ref sync; see onSessionAttachedRef above.
  shouldCacheOnUnmountRef.current = shouldCacheOnUnmount;
  // react-doctor-disable-next-line react-hooks-js/refs -- intentional latest-value ref sync; see onSessionAttachedRef above.
  shouldDestroyOnUnmountRef.current = shouldDestroyOnUnmount;
  // react-doctor-disable-next-line react-hooks-js/refs -- intentional latest-value ref sync; see onSessionAttachedRef above.
  isFocusedRef.current = isFocused;
  // react-doctor-disable-next-line react-hooks-js/refs -- intentional latest-value ref sync; see onSessionAttachedRef above.
  allowRemoteResizeRef.current = allowRemoteResize;
  // react-doctor-disable-next-line react-hooks-js/refs, react-doctor/no-ref-current-in-render -- latest-value ref consumed by the long-lived WebSocket output handler without reconnecting on metadata changes.
  compatModeRef.current = compatMode;
  // react-doctor-disable-next-line react-hooks-js/refs, react-doctor/no-ref-current-in-render -- the long-lived terminal lifecycle reads the latest configured font size without reconnecting the WebSocket.
  terminalFontSizeRef.current = terminalFontSize;

  // Keep a stable ref to the current canvasZoom so the effect below can read
  // the latest value without being re-run (and re-registering listeners) on
  // every zoom change.
  // react-doctor-disable-next-line react-hooks-js/refs -- intentional latest-value ref sync; see onSessionAttachedRef above.
  const canvasZoomRef = useRef(canvasZoom);
  // react-doctor-disable-next-line react-hooks-js/refs, react-doctor/no-ref-current-in-render -- intentional latest-value ref sync; see onSessionAttachedRef above.
  canvasZoomRef.current = canvasZoom;

  // Canvas-zoom pointer correction.
  //
  // xterm maps pointer→cell as:
  //   col = (clientX − rect.left) / cssCellWidth
  // where rect = element.getBoundingClientRect() and cssCellWidth is measured
  // from the font at the unscaled element size.
  //
  // When a CSS `transform: scale(z)` is applied to a canvas ancestor the
  // element appears z× larger on screen. getBoundingClientRect() reflects the
  // scaled visual bounds, so `clientX − rect.left` is in *screen* pixels
  // (scaled by z). But cssCellWidth stays at the *unscaled* font metrics.
  // The division therefore gives col = truecol × z — off by the zoom factor.
  //
  // Fix: in capture phase, before xterm's own listeners see the event, emit a
  // synthetic MouseEvent whose clientX/Y are corrected to unscaled element
  // space: correctedClientX = rect.left + (clientX − rect.left) / zoom.
  // The original event is stopped so xterm never processes the scaled coords.
  //
  // Only active when zoom ≠ 1; at 1 no events are intercepted.
  // react-doctor-disable-next-line react-doctor/effect-needs-cleanup -- cleanup is returned explicitly at the end of the effect body
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const correct = (e: MouseEvent) => {
      const visualScale = canvasZoomRef.current * softGridScaleRef.current;
      if (visualScale === 1) return;

      // Find the actual xterm element — it is the direct child element that
      // xterm appended inside our container div (has class "xterm" or is the
      // first child element). Use the event target's closest xterm root.
      const xtermEl = container.querySelector(".xterm") as HTMLElement | null;
      const el = xtermEl ?? container;
      const rect = el.getBoundingClientRect();

      // Unscale: move the pointer back into element-space coordinates.
      const corrected = correctTerminalPointerCoordinates({
        clientX: e.clientX,
        clientY: e.clientY,
        rectLeft: rect.left,
        rectTop: rect.top,
        canvasZoom: canvasZoomRef.current,
        gridScale: softGridScaleRef.current,
      });

      // Stop xterm from processing the original (scaled) event.
      e.stopImmediatePropagation();

      // Dispatch a corrected synthetic event on the same target so xterm's
      // own capture listener (registered on the element, not window) sees it.
      // We must use `bubbles: false` + dispatch on the exact target xterm
      // registered on, which is the element the pointer landed on.
      const target = e.target instanceof Element ? e.target : el;
      const synthetic = new MouseEvent(e.type, {
        bubbles: e.bubbles,
        cancelable: e.cancelable,
        composed: e.composed,
        detail: e.detail,
        screenX: e.screenX,
        screenY: e.screenY,
        clientX: corrected.clientX,
        clientY: corrected.clientY,
        ctrlKey: e.ctrlKey,
        altKey: e.altKey,
        shiftKey: e.shiftKey,
        metaKey: e.metaKey,
        button: e.button,
        buttons: e.buttons,
        relatedTarget: e.relatedTarget,
        movementX: e.movementX,
        movementY: e.movementY,
      });
      // Mark the event so our own handler ignores it and does not re-correct.
      markTerminalZoomCorrected(synthetic);
      target.dispatchEvent(synthetic);
      // Preserve xterm's suppression of native DOM selection on the real event.
      if (synthetic.defaultPrevented) e.preventDefault();
    };

    return installTerminalPointerInterception({
      container,
      getTerminal: () => termRef.current as Terminal | null,
      getVisualScale: () => canvasZoomRef.current * softGridScaleRef.current,
      shouldCorrectPointer: (event) => shouldCorrectTerminalPointerCoordinates({
        type: event.type as "mousedown" | "mousemove" | "mouseup",
        alreadyCorrected: false,
        visualScale: canvasZoomRef.current * softGridScaleRef.current,
      }),
      correctPointer: correct,
    });
  // Effect wires once and reads zoom through the ref — no dependency on
  // canvasZoom directly, which avoids tearing down/re-registering listeners
  // on every zoom change while the user is actively zooming the canvas.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleFocus = () => {
    onFocus?.(paneId);
    (termRef.current as { focus?: () => void } | null)?.focus?.();
  };

  const attachFiles = useTerminalFilePaste({
    containerRef,
    cwd,
    feedbackSequenceRef: clipboardOperationSequenceRef,
    operationGenerationRef: pasteOperationGenerationRef,
    reportPasteFailure: reportClipboardFailure,
    reportPasteSuccess: reportClipboardSuccess,
    sessionIdRef,
    socketGenerationRef: wsGenerationRef,
    wsRef,
  });

  useEffect(() => {
    isClosingRef.current = !!isClosing;
  }, [isClosing]);

  useEffect(() => {
    // react-doctor-disable-next-line react-doctor/no-event-handler -- syncs the initialSessionId prop into a mutable ref consumed by the imperative WebSocket/PTY layer; this is prop->ref mirroring, not a DOM event handler, and has no parent handler to hoist into
    if (initialSessionId && initialSessionId !== sessionIdRef.current) {
      copyOperationGenerationRef.current += 1;
      pasteOperationGenerationRef.current += 1;
      sessionIdRef.current = initialSessionId;
      lastSeqRef.current = 0;
      hasReplayCursorRef.current = false;
      lastPresentationRevisionRef.current = -1;
      setControlsConnection({ sessionName: null, connected: false });
      resumeLeaseRef.current("session-change");
    }
  }, [initialSessionId]);

  useEffect(() => () => {
    copyOperationGenerationRef.current += 1;
    pasteOperationGenerationRef.current += 1;
  }, []);

  // Bridge for the mobile accessory key bar. TerminalApp dispatches a custom
  // window event with the target paneId; we forward to this pane's PTY if it
  // matches.
  useEffect(() => {
    const onKey = (e: Event) => {
      const detail = (e as CustomEvent<TerminalInputEventDetail>).detail;
      if (!detail || detail.paneId !== paneId) return;
      if (detail.action === "search") {
        setSearchOpen((prev) => !prev);
        return;
      }
      if (detail.action === "clear") { termRef.current?.clear(); return; }
      if (detail.action === "paste") {
        pasteTerminalClipboardEvent(detail.submit === true);
        return;
      }
      if (!detail.data) return;
      const ws = wsRef.current;
      if (ws && hasWriteOwnershipRef.current) {
        sendTerminalInputFrame(ws, sessionIdRef.current, detail.data);
      }
    };
    window.addEventListener(TERMINAL_INPUT_EVENT, onKey as EventListener);
    return () => window.removeEventListener(TERMINAL_INPUT_EVENT, onKey as EventListener);
  }, [paneId]);

  // This effect owns the terminal's full lifecycle (WebSocket connect, xterm
  // bootstrap, reconnect timers, heartbeat). init() returns the real cleanup,
  // which is awaited and invoked in the outer return below — react-doctor's
  // cleanup heuristic does not see through the async indirection. The heartbeat
  // is intentionally stopped via the live heartbeatRef.current in cleanup so the
  // currently-running heartbeat (replaced on each reconnect) is the one stopped.
  // react-doctor-disable-next-line react-doctor/effect-needs-cleanup, react-doctor/exhaustive-deps -- cleanup is returned via init()'s awaited promise (see outer return), and reading the live heartbeatRef.current in cleanup is required to stop the most recent heartbeat instance.
  useEffect(() => {
    let disposed = false;
    // The server said this terminal is gone for good (session_not_found):
    // the pane keeps what it shows and stops reconnecting.
    let sessionEnded = false;
    const reconnect = createTerminalReconnectPolicy();
    let lastRevision = -1;
    let lastWorkspaceRevision = -1;
    let destroyRequested = false;
    const destroyIfRequested = (): boolean => {
      const destroyDecision = shouldDestroyOnUnmountRef.current?.(paneId) ?? false;
      if (destroyRequested || !destroyDecision) {
        return destroyRequested;
      }
      const terminalRef = parseTerminalRefKey(
        typeof destroyDecision === "string" ? destroyDecision : sessionIdRef.current,
      );
      if (!terminalRef) return false;
      destroyRequested = true;
      void destroyCanonicalTerminalTab(terminalRef);
      return true;
    };

    async function init() {
      const log = (event: string, details: Record<string, unknown> = {}) => {
        terminalDebug(event, {
          paneId,
          cwd,
          sessionId: sessionIdRef.current,
          lastSeq: lastSeqRef.current,
          hasReplayCursor: hasReplayCursorRef.current,
          wsState: describeReadyState(wsRef.current),
          ...details,
        });
      };

      const track = (event: string, details: Record<string, string | number | boolean | undefined> = {}) => {
        terminalTelemetry(event, {
          paneId,
          hasSession: Boolean(sessionIdRef.current),
          wsState: describeReadyState(wsRef.current),
          reconnectAttempt: reconnect.attempt,
          ...details,
        });
      };

      const webglDisabled = shouldDisableWebglRenderer(suppressNativeKeyboard);

      const clearLinkDetectTimer = () => {
        if (linkDetectTimerRef.current) {
          clearTimeout(linkDetectTimerRef.current);
          linkDetectTimerRef.current = null;
        }
      };

      const clearReconnectTimer = () => {
        if (reconnectTimerRef.current) {
          clearTimeout(reconnectTimerRef.current);
          reconnectTimerRef.current = null;
        }
      };

      const clearPendingReconnectBanner = () => {
        if (pendingReconnectBannerTimerRef.current) {
          clearTimeout(pendingReconnectBannerTimerRef.current);
          pendingReconnectBannerTimerRef.current = null;
        }
      };

      // Tears down only the context-loss subscription (the closure that drives
      // DOM-renderer fallback). Cache paths dispose WebGL before detaching the
      // xterm element; destroy paths let term.dispose() dispose loaded addons.
      const teardownWebglSubscription = () => {
        webglContextLossDisposableRef.current?.dispose();
        webglContextLossDisposableRef.current = null;
      };

      // Fully disposes the WebGL renderer, dropping back to xterm's DOM
      // renderer (the default once no WebGL addon is loaded).
      const disposeWebgl = () => {
        teardownWebglSubscription();
        webglLeaseRef.current?.release();
        webglLeaseRef.current = null;
        const addon = webglAddonRef.current;
        webglAddonRef.current = null;
        if (addon) {
          try {
            addon.dispose();
          } catch (err: unknown) {
            console.warn("WebGL addon dispose failed:", err instanceof Error ? err.message : err);
          }
        }
      };

      const container = containerRef.current;
      if (!container) {
        return;
      }

      // Check cache first — instant tab switch
      const cachedRestore = getCachedTerminalRestorePlan(takeCached(paneId));
      const cached = cachedRestore.cached;
      const canReuseCachedTerminal = cachedRestore.reuseTerminal;
      const canReuseCachedSocket = !observeFirst && cachedRestore.reuseSocket;
      if (observeFirst) requestedOwnershipRef.current = "observe";
      if (cached && !canReuseCachedTerminal) {
        sessionIdRef.current = cachedRestore.sessionId;
        lastSeqRef.current = cachedRestore.lastSeq;
        hasReplayCursorRef.current = cachedRestore.hasReplayCursor;
        lastPresentationRevisionRef.current = -1;
      }
      log("init", {
        cached: !!cached,
        reuseTerminal: canReuseCachedTerminal,
        reuseSocket: canReuseCachedSocket,
        cachedSessionId: cachedRestore.sessionId,
        cachedLastSeq: cachedRestore.lastSeq,
        cachedHasReplayCursor: cachedRestore.hasReplayCursor,
      });

      let term: Terminal;
      let fitAddon: FitAddon;
      let searchAddon: unknown = null;
      let webglAddon: unknown = null;
      let cancelWebglAfterPaint: (() => void) | null = null;
      // Acks ride the pane's current socket; a gateway without credit-v1 never gets one.
      const creditAcker = creditAckerRef.current ??= createTerminalCreditAcker({
        send: (ack) => {
          const ref = parseTerminalRefKey(sessionIdRef.current);
          if (ref && wsRef.current?.readyState === WebSocket.OPEN) {
            wsRef.current.send(JSON.stringify({ type: "credit", terminalRef: ref, ...ack }));
          }
        },
      });
      let coldReplayVisibility: ColdReplayVisibility | null = null;
      let webSocketConnectPending = false;
      const xtermTheme = buildXtermTheme(theme, terminalThemeId, accountXtermTheme);
      codexCompatTransformRef.current = createCodexTuiCompatTransform(xtermTheme);

      const nativeHistory = createTerminalNativeHistory({
        canWrite: () => hasWriteOwnershipRef.current,
        send: (frame) => {
          const ref = parseTerminalRefKey(sessionIdRef.current);
          if (ref && wsRef.current?.readyState === WebSocket.OPEN) {
            wsRef.current.send(JSON.stringify({ ...frame, terminalRef: ref }));
          }
        },
        onState: () => scheduleSoftGridLayout(),
      });
      const gridPresentation = createWebTerminalGridPresentation({
        container, nativeHistory, getTerm: () => term, getFitAddon: () => fitAddon,
        getSessionId: () => sessionIdRef.current, getSocket: () => wsRef.current,
        getFontSize: () => terminalFontSizeRef.current, isDisposed: () => disposed,
        allowRemoteResize: () => allowRemoteResizeRef.current,
        hasWriteOwnership: () => hasWriteOwnershipRef.current, suppressNativeKeyboard,
        connectWs, onScale: (scale) => { softGridScaleRef.current = scale; },
        getParentScale: () => canvasZoomRef.current, log,
      });
      const {
        usesCanonicalGrid, declaresViewportSize, proposeViewportDimensions,
        rememberViewportDeclaration, scheduleSoftGridLayout, scheduleViewportMeasurement,
        applyCanonicalGridSize, resetViewportDeclaration,
      } = gridPresentation;

      const focusIfAllowed = () => {
        if (isFocusedRef.current && !suppressNativeKeyboard) {
          term.focus();
        }
      };

      const refitOnly = () => {
        if (disposed) {
          return;
        }
        try {
          if (usesCanonicalGrid()) {
            scheduleSoftGridLayout();
            focusIfAllowed();
            return;
          }
          fitAddon.fit();
          sendTerminalResize(wsRef.current, term, allowRemoteResizeRef.current, sessionIdRef.current);
          focusIfAllowed();
        } catch (err: unknown) {
          log("fit-failed", { message: err instanceof Error ? err.message : String(err) });
        }
      };

      const scheduleStableFit = () => {
        requestAnimationFrame(refitOnly);
        window.setTimeout(refitOnly, 80);
        window.setTimeout(refitOnly, 250);
      };

      // Subscribe to GPU context loss (common on mobile Safari, which drops GL
      // contexts under memory pressure / backgrounding). On loss: dispose the
      // WebGL renderer so xterm falls back to its DOM renderer, then attempt a
      // single re-create. We never leave a blank pane — the DOM renderer keeps
      // working even if re-creation fails.
      const wireWebglContextLoss = (addon: {
        onContextLoss: (cb: () => void) => { dispose: () => void };
      }) => {
        teardownWebglSubscription();
        webglContextLossDisposableRef.current = addon.onContextLoss(() => {
          log("webgl-context-loss", { recreateAttempted: webglRecreateAttemptedRef.current });
          disposeWebgl();
          if (!webglRecreateAttemptedRef.current && !disposed) {
            webglRecreateAttemptedRef.current = true;
            void enableWebgl();
          }
        });
      };

      // Instantiates and loads the WebGL renderer. Must run only after
      // term.open() + an initial fit(), and only client-side (browser-only
      // addon). Returns the addon, or null when WebGL is unavailable / fails —
      // in which case xterm keeps using the DOM renderer.
      const enableWebgl = async (): Promise<unknown> => {
        if (disposed || webglDisabled) {
          return null;
        }
        try {
          // react-doctor-disable-next-line react-hooks-js/todo -- React Compiler cannot lower dynamic import() expressions; lazy-loading the WebGL addon this way is intentional code-splitting, not a defect.
          const { WebglAddon } = await import("@xterm/addon-webgl");
          if (disposed) {
            return null;
          }
          const addon = new WebglAddon();
          term.loadAddon(addon);
          webglAddonRef.current = addon;
          webglLeaseRef.current?.release();
          webglLeaseRef.current = terminalWebglPool.acquire(() => {
            log("webgl-evicted");
            webglLeaseRef.current = null;
            disposeWebgl();
          });
          wireWebglContextLoss(addon);
          log("webgl-enabled");
          return addon;
        } catch (err: unknown) {
          log("webgl-unavailable", { message: err instanceof Error ? err.message : String(err) });
          console.warn("WebGL renderer unavailable, using DOM renderer:", err instanceof Error ? err.message : err);
          disposeWebgl();
          return null;
        }
      };

      // Each init run starts with a fresh re-create budget (one retry).
      webglRecreateAttemptedRef.current = false;

      if (canReuseCachedTerminal && cached) {
        const termElement = (cached.terminal as { element?: HTMLElement }).element;
        if (termElement) {
          container.appendChild(termElement);
          applyXtermScrollSurface(termElement, xtermTheme.background);
          if (suppressNativeKeyboard) {
            suppressXtermNativeKeyboard(container);
          }
        }
        term = cached.terminal;
        applyXtermScrollOptions(term);
        fitAddon = cached.fitAddon;
        searchAddon = cached.searchAddon;
        webglAddon = null;
        // Cached terminals intentionally never retain WebGL. Restore starts on
        // the DOM renderer, then re-enables WebGL after attach + fit.
        webglAddonRef.current = null;
        termRef.current = cached.terminal;
        fitAddonRef.current = cached.fitAddon;
        searchAddonRef.current = cached.searchAddon;
        wsRef.current = cached.ws;
        sessionIdRef.current = cachedRestore.sessionId;
        lastSeqRef.current = cachedRestore.lastSeq;
        hasReplayCursorRef.current = cachedRestore.hasReplayCursor;
        lastPresentationRevisionRef.current = cached.presentationRevision ?? 0;
        let restoredFitSucceeded = true;
        if (usesCanonicalGrid()) {
          scheduleSoftGridLayout();
        } else {
          try {
            fitAddon.fit();
            sendTerminalResize(wsRef.current, term, allowRemoteResizeRef.current, sessionIdRef.current);
          } catch (err: unknown) {
            restoredFitSucceeded = false;
            log("fit-failed", { message: err instanceof Error ? err.message : String(err) });
          }
        }
        refreshTerminalRenderer(term);
        scheduleStableFit();
        if (!webglDisabled && restoredFitSucceeded) {
          void enableWebgl().then((addon) => {
            webglAddon = addon;
          });
        }
      } else {
        // Cache miss — create fresh terminal
        // react-doctor-disable-next-line react-hooks-js/todo -- React Compiler cannot lower dynamic import() expressions; lazy-loading xterm this way is intentional code-splitting, not a defect.
        const { Terminal: XTerm } = await import("@xterm/xterm");
        // react-doctor-disable-next-line react-hooks-js/todo -- React Compiler cannot lower dynamic import() expressions; lazy-loading the fit addon this way is intentional code-splitting, not a defect.
        const { FitAddon } = await import("@xterm/addon-fit");

        if (disposed) return;

        const accountTerminalOptions = accountTerminalOptionsRef.current;
        const xterm = new XTerm({
          cursorBlink,
          cursorStyle: terminalCursorStyle,
          smoothScrollDuration: terminalSmoothScroll ? 125 : 0,
          scrollback: accountTerminalOptions.scrollback ?? TERMINAL_SCROLLBACK_LINES,
          ...(accountTerminalOptions.lineHeight !== undefined ? { lineHeight: accountTerminalOptions.lineHeight } : {}),
          scrollSensitivity: TERMINAL_SCROLL_SENSITIVITY,
          fastScrollSensitivity: TERMINAL_FAST_SCROLL_SENSITIVITY,
          scrollOnUserInput: true,
          rightClickSelectsWord: false,
          allowProposedApi: true,
          logger: createXtermLogger(),
          fontSize: terminalFontSize,
          fontFamily: buildTerminalFontStack(terminalFontFamily, theme.fonts?.mono),
          minimumContrastRatio: getTerminalMinimumContrastRatio(xtermTheme),
          theme: xtermTheme,
          linkHandler: { activate: activateTerminalLink },
          // Make ⌥ (Option) on macOS act as Meta — without this, Option+Left/Right
          // never reaches the shell as ESC-b / ESC-f, so word-jump is broken.
          macOptionIsMeta: accountTerminalOptions.optionAsMeta ?? TERMINAL_LEGACY_OPTION_IS_META,
          // Send a Unicode bullet for Option+key combos that fall through to the
          // browser instead of producing accented characters.
          macOptionClickForcesSelection: true,
        });

        const nextFitAddon = new FitAddon();
        xterm.loadAddon(nextFitAddon);
        xterm.open(container);
        if (suppressNativeKeyboard) {
          suppressXtermNativeKeyboard(container);
        }
        const xtermElement = (xterm as { element?: HTMLElement }).element;
        if (xtermElement) {
          applyXtermScrollSurface(xtermElement, xtermTheme.background);
          xtermElement.style.fontVariantLigatures = terminalLigatures ? "normal" : "none";
        }
        if (!usesCanonicalGrid()) {
          nextFitAddon.fit();
        }

        term = xterm;
        fitAddon = nextFitAddon;
        termRef.current = xterm;
        fitAddonRef.current = nextFitAddon;
        // The options effect ran before this terminal existed; apply the latest account look now.
        applyAccountAppearanceRef.current();
        scheduleStableFit();

        // GPU renderer — after open(), the initial fit() and the first paint,
        // so it never delays a terminal opening (spec 2772 P9). Falls back to
        // the DOM renderer if WebGL is unavailable, evicted from the pool or
        // its context is lost (see enableWebgl / wireWebglContextLoss).
        if (!webglDisabled) {
          cancelWebglAfterPaint = afterFirstPaint(() => {
            void enableWebgl().then((addon) => {
              webglAddon = addon;
            });
          });
        }

        // Search addon
        try {
          // react-doctor-disable-next-line react-hooks-js/todo -- React Compiler cannot lower dynamic import() expressions; lazy-loading the search addon this way is intentional code-splitting, not a defect.
          const { SearchAddon } = await import("@xterm/addon-search");
          const addon = new SearchAddon();
          xterm.loadAddon(addon);
          searchAddon = addon;
          searchAddonRef.current = addon;
        } catch (_e: unknown) { /* unavailable */ }

        // Image protocol addon (sixel/iTerm2) with bounded client-side storage.
        try {
          xterm.loadAddon(new ImageAddon(IMAGE_ADDON_OPTIONS));
        } catch (err: unknown) {
          console.warn("Image addon initialization failed:", err instanceof Error ? err.message : err);
        }

        // Serialize addon
        try {
          // react-doctor-disable-next-line react-hooks-js/todo -- React Compiler cannot lower dynamic import() expressions; lazy-loading the serialize addon this way is intentional code-splitting, not a defect.
          const { SerializeAddon } = await import("@xterm/addon-serialize");
          xterm.loadAddon(new SerializeAddon());
        } catch (_e: unknown) { /* unavailable */ }

        // Link provider
        xterm.registerLinkProvider(new WebLinkProvider(xterm));
        registerTerminalAddressLinks(xterm);
        watchTerminalLineReveal(xterm, () => sessionIdRef.current);

        // OSC 52 clipboard handler — used by TUIs (Claude Code, tmux, neovim, ...)
        // to copy text to the host clipboard. Format: "<Pc>;<Pd>" where Pc is the
        // selection target ("c", "p", "s", "0"-"7") and Pd is base64 or "?".
        try {
          xterm.parser.registerOscHandler(52, (data: string) => {
            const semi = data.indexOf(";");
            if (semi < 0) return false;
            const target = data.slice(0, semi);
            if (!OSC52_ALLOWED_TARGETS.has(target)) return false;
            const payload = data.slice(semi + 1);
            if (payload === "" || payload === "?") {
              // Query for current clipboard contents — we don't expose this.
              return true;
            }
            if (payload.length > MAX_OSC52_BASE64_LENGTH || !/^[A-Za-z0-9+/=]+$/.test(payload)) {
              return false;
            }
            let text: string;
            try {
              const bytes = Uint8Array.from(atob(payload), (ch) => ch.charCodeAt(0));
              text = new TextDecoder().decode(bytes);
            } catch (_err: unknown) {
              return false;
            }
            const fallbackCopy = () => {
              // react-doctor-disable-next-line react-hooks-js/todo -- React Compiler cannot lower try/finally; the finally clause guarantees the temporary textarea is removed regardless of copy outcome, which is the correct shape here.
              try {
                const ta = document.createElement("textarea");
                ta.value = text;
                ta.style.position = "fixed";
                ta.style.opacity = "0";
                ta.setAttribute("data-osc52-fallback", "true");
                document.body.appendChild(ta);
                ta.select();
                document.execCommand("copy");
              } catch (err: unknown) {
                console.warn("OSC 52 fallback copy failed:", err instanceof Error ? err.message : err);
              } finally {
                document.querySelectorAll("textarea[data-osc52-fallback='true']").forEach((node) => node.remove());
              }
            };
            if (typeof navigator !== "undefined" && navigator.clipboard) {
              navigator.clipboard.writeText(text).catch((err: unknown) => {
                console.warn("OSC 52 clipboard write failed, using fallback:", err instanceof Error ? err.message : err);
                fallbackCopy();
              });
            } else {
              fallbackCopy();
            }
            return true;
          });
        } catch (err: unknown) {
          console.warn("Failed to register OSC 52 handler:", err instanceof Error ? err.message : err);
        }

        if (disposed) {
          xterm.dispose();
          return;
        }
      }

      softGridLayoutRef.current = scheduleSoftGridLayout;
      viewportMeasureRef.current = scheduleViewportMeasurement;

      if (isFocusedRef.current && !suppressNativeKeyboard) {
        requestAnimationFrame(() => {
          if (!disposed) {
            term.focus();
          }
        });
      }

      function bindWs(
        ws: WebSocket,
        attachOnOpen: boolean,
        options: {
          alreadyAttached?: boolean;
          generation?: number;
          replayRequest?: CanonicalReplayRequest;
        } = {},
      ) {
        const generation = options.generation ?? wsGenerationRef.current + 1;
        wsGenerationRef.current = generation;
        wsRef.current = ws;
        hasWriteOwnershipRef.current = options.alreadyAttached === true;
        hasExclusiveOwnershipRef.current = false;
        // Revisions are connection-scoped watermarks. A replacement runtime
        // may start its authoritative stream below the previous socket's last
        // revision, so carrying that value across reconnects would reject the
        // new attached/snapshot/output stream indefinitely.
        lastRevision = -1;
        lastWorkspaceRevision = -1;
        const alreadyAttached = options.alreadyAttached === true;
        setControlsConnection({
          sessionName: alreadyAttached && sessionIdRef.current && isCanonicalShellSessionId(sessionIdRef.current) ? sessionIdRef.current : null,
          connected: alreadyAttached && ws.readyState === WebSocket.OPEN,
        });
        const isColdReplay = options.replayRequest?.mode === "cold-replay";
        const isCurrentWs = () => (
          wsRef.current === ws
          && wsGenerationRef.current === generation
          && !disposed
          && !isClosingRef.current
        );
        coldReplayVisibility?.dispose();
        const replayVisibility = createColdReplayVisibility({
          terminal: term,
          coldReplay: isColdReplay,
          isCurrent: isCurrentWs,
          onVisible: () => track("cold-replay-visible", {
            requestedSeq: options.replayRequest?.requestedSeq,
          }),
          onTimeout: () => {
            log("cold-replay-timeout");
            track("cold-replay-timeout", { requestedSeq: options.replayRequest?.requestedSeq });
            lastSeqRef.current = 0;
            hasReplayCursorRef.current = false;
            lastPresentationRevisionRef.current = -1;
            term.reset();
            setConnectionNotice("reconnecting");
            ws.close();
          },
        });
        coldReplayVisibility = replayVisibility;
        log("bind-ws", {
          attachOnOpen,
          alreadyAttached,
          boundWsState: describeReadyState(ws),
        });
        track("bind", { attachOnOpen, alreadyAttached, boundWsState: describeReadyState(ws) });

        const sendAttach = () => {
          if (!isCurrentWs() || ws.readyState !== WebSocket.OPEN) {
            return;
          }
          const currentSessionId = sessionIdRef.current;
          const isCanonicalShellSession = Boolean(currentSessionId && isCanonicalShellSessionId(currentSessionId));
          const attachMode = isCanonicalShellSession ? "terminal-tab" : "unavailable";
          log("send-attach", {
            attachMode,
            attachSessionId: currentSessionId,
            fromSeq: lastSeqRef.current,
          });
          sendTerminalResize(ws, term, allowRemoteResizeRef.current, sessionIdRef.current);

          const startup = sessionIdRef.current
            ? null
            : initialStartupCommandRef.current?.trim() || (claudeMode ? "claude" : null);
          if (startup) {
            setTimeout(() => {
              if (isCurrentWs() && ws.readyState === WebSocket.OPEN) {
                sendTerminalInputFrame(ws, sessionIdRef.current, `${startup}\r`);
              }
            }, 100);
          }
        };

        ws.onopen = () => {
          if (!isCurrentWs()) {
            return;
          }
          reconnect.opened();
          clearReconnectTimer();
          clearPendingReconnectBanner();
          setConnectionNotice(null);
          log("ws-open", { attachOnOpen });
          track("open", { attachOnOpen });

          // Start heartbeat
          if (heartbeatRef.current) heartbeatRef.current.stop();
          heartbeatRef.current = createSocketHealth({
            pingIntervalMs: 10_000,
            pongTimeoutMs: 5_000,
            send: () => {
              const terminalRef = parseTerminalRefKey(sessionIdRef.current);
              if (terminalRef && isCurrentWs() && ws.readyState === WebSocket.OPEN) {
                ws.send(JSON.stringify({ type: "ping", terminalRef }));
              }
            },
            onDead: () => {
              if (isCurrentWs()) {
                ws.close(); // triggers onclose -> reconnect
              }
            },
          });
          heartbeatRef.current.start();

          if (attachOnOpen) {
            sendAttach();
          }
          if (declaresViewportSize()) {
            scheduleViewportMeasurement();
          }
        };

        ws.onerror = () => {
          if (!isCurrentWs()) {
            return;
          }
          log("ws-error");
          track("error");
          if (!sessionIdRef.current) {
            term.write("\r\n\x1b[31mConnection error. Is the gateway running?\x1b[0m\r\n");
          }
        };

        ws.onclose = (event) => {
          replayVisibility.dispose();
          if (!isCurrentWs()) {
            return;
          }
          wsRef.current = null;
          hasWriteOwnershipRef.current = false;
          hasExclusiveOwnershipRef.current = false;
          if (observeFirst) requestedOwnershipRef.current = "observe";
          setControlsConnection({ sessionName: null, connected: false });
          heartbeatRef.current?.stop();
          nativeHistory.attach(false);
          log("ws-close", {
            disposed,
            isClosing: isClosingRef.current,
            reconnectAttempt: reconnect.attempt,
          });
          track("close", {
            disposed,
            isClosing: isClosingRef.current,
          });
          if (disposed || isClosingRef.current) return;
          if (sessionEnded) {
            setConnectionNotice(null);
            return;
          }

          // Backoff with jitter; stop on a definitive refusal; wait while the page is hidden.
          const decision = sessionIdRef.current ? reconnect.closed(event?.code) : { kind: "stop" as const };
          const delayMs = decision.kind === "retry" ? decision.delayMs : undefined;
          log("schedule-reconnect", { decision: decision.kind, closeCode: event?.code, delayMs, nextAttempt: reconnect.attempt });
          track("schedule-reconnect", { decision: decision.kind, closeCode: event?.code, delayMs, nextAttempt: reconnect.attempt });
          clearReconnectTimer();
          clearPendingReconnectBanner();
          setConnectionNotice(decision.kind === "stop" ? "disconnected" : null);
          if (decision.kind !== "retry") return;
          if (decision.attempt > 0) {
            pendingReconnectBannerTimerRef.current = setTimeout(() => {
              pendingReconnectBannerTimerRef.current = null;
              if (isCurrentWs() || (
                wsGenerationRef.current === generation
                && !disposed
                && !isClosingRef.current
                && wsRef.current === null
              )) {
                setConnectionNotice("reconnecting");
              }
            }, 750);
          }
          reconnectTimerRef.current = setTimeout(() => {
            reconnectTimerRef.current = null;
            if (!disposed && !isClosingRef.current && reconnect.due()) {
              log("run-reconnect");
              connectWs();
            }
          }, decision.delayMs);
        };

        ws.onmessage = (evt) => {
          const raw = typeof evt.data === "string" ? evt.data : "";
          if (!isCurrentWs()) {
            // Output this pane no longer shows still counts as taken under credit-v1;
            // otherwise a socket kept across a cache restore would stall at its window.
            if (wsRef.current === ws && raw.includes("\"end\"")) {
              const dropped = parseTerminalServerMessage(raw);
              if (dropped?.type === "output" && dropped.end !== null) creditAcker.written(dropped.end, creditAcker.token());
            }
            return;
          }
          const msg = parseTerminalServerMessage(raw);
          if (!msg) {
            return;
          }
          if ("sessionId" in msg && msg.sessionId && msg.sessionId !== sessionIdRef.current) return;
          if ("revision" in msg) {
            // Workspace geometry and tab output have independent revision streams.
            if (msg.type === "canonical-size") {
              if (msg.revision < lastWorkspaceRevision) return;
              lastWorkspaceRevision = msg.revision;
            } else {
              if (msg.revision < lastRevision) return;
              lastRevision = msg.revision;
            }
          }

          switch (msg.type) {
            case "attached":
              resetViewportDeclaration();
              binaryInputSupportedRef.current = msg.capabilities.includes("binary-input-v1");
              hasWriteOwnershipRef.current = msg.ownership === "writer";
              nativeHistory.attach(msg.capabilities.includes("native-scroll-v1"));
              creditAcker.offer(msg.credit);
              hasExclusiveOwnershipRef.current = msg.leaseEpoch !== null;
              requestedOwnershipRef.current = hasExclusiveOwnershipRef.current
                ? "exclusive"
                : msg.ownership === "observer"
                  ? "observe"
                  : null;
              setConnectionNotice(msg.ownership === "observer" ? (observeFirst ? "watching" : "elsewhere") : null);
              log("attached", {
                attachedSessionId: msg.sessionId,
                state: msg.state,
                exitCode: msg.exitCode ?? null,
                replayMode: options.replayRequest?.mode,
                requestedSeq: options.replayRequest?.requestedSeq,
                acceptedSeq: msg.fromSeq,
              });
              track("attached", {
                state: msg.state,
                hasExitCode: msg.exitCode != null,
                replayMode: options.replayRequest?.mode,
                requestedSeq: options.replayRequest?.requestedSeq,
                acceptedSeq: msg.fromSeq ?? undefined,
              });
              sessionIdRef.current = msg.sessionId;
              setControlsConnection({
                sessionName: isCanonicalShellSessionId(msg.sessionId) ? msg.sessionId : null,
                connected: msg.state === "running" && msg.ownership === "writer",
              });
              if (msg.canonicalSize) {
                applyCanonicalGridSize(msg.canonicalSize);
              }
              if (msg.fromSeq !== null) {
                lastSeqRef.current = Math.max(lastSeqRef.current, msg.fromSeq);
                hasReplayCursorRef.current = true;
              }
              onSessionAttachedRef.current?.(paneId, msg.sessionId);
              break;

            case "lease-revoked":
              hasWriteOwnershipRef.current = false;
              hasExclusiveOwnershipRef.current = false;
              requestedOwnershipRef.current = "observe";
              setControlsConnection((current) => ({ ...current, connected: false }));
              setConnectionNotice("elsewhere");
              resetViewportDeclaration();
              scheduleSoftGridLayout();
              break;

            case "scroll-state":
              nativeHistory.update(msg.state);
              break;

            case "canonical-size":
              applyCanonicalGridSize(msg);
              break;

            case "output": {
              const outputText = transformTerminalOutputForCompat(
                msg.data,
                compatModeRef.current,
                codexCompatTransformRef.current ?? createCodexTuiCompatTransform(buildXtermTheme(theme, terminalThemeId, accountXtermTheme)),
              );
              const creditEnd = msg.end;
              if (creditEnd === null) {
                term.write(outputText);
              } else {
                // credit-v1: the bytes count as consumed once xterm has parsed them.
                const creditToken = creditAcker.token();
                term.write(outputText, () => creditAcker.written(creditEnd, creditToken));
              }
              if (msg.seq !== null) {
                lastSeqRef.current = Math.max(lastSeqRef.current, msg.seq + 1);
                hasReplayCursorRef.current = true;
              }
              outputBufferRef.current += msg.data;
              if (outputBufferRef.current.length > 8192) {
                outputBufferRef.current = outputBufferRef.current.slice(-4096);
              }
              if (mayContainTerminalLink(outputBufferRef.current)) {
                clearLinkDetectTimer();
                linkDetectTimerRef.current = setTimeout(() => {
                  linkDetectTimerRef.current = null;
                  if (disposed) {
                    outputBufferRef.current = "";
                    return;
                  }
                  const scan = scanTerminalLinkOutput(outputBufferRef.current);
                  outputBufferRef.current = scan.bufferedOutput;
                  if (scan.entries.length > 0) {
                    dispatchTerminalLinks({ type: "linksDetected", entries: scan.entries });
                  }
                }, 300);
              }
              if (activeCommandBlockRef.current) {
                commandBlockBufferRef.current += msg.data;
                if (commandBlockBufferRef.current.length > 1_000_000) {
                  commandBlockBufferRef.current = commandBlockBufferRef.current.slice(-1_000_000);
                }
              }
              break;
            }

            case "resync":
              // credit-v1: this viewer fell behind; an authoritative screen follows and replaces it.
              log("credit-resync", { reason: msg.reason, generation: msg.generation });
              creditAcker.resync(msg.generation);
              hasReplayCursorRef.current = false;
              clearLinkDetectTimer();
              outputBufferRef.current = "";
              break;

            case "snapshot":
              {
                const snapshotNextSeq = msg.seq + 1;
                const presentationRevision = msg.presentationRevision ?? 0;
                const replacesPresentation = presentationRevision > lastPresentationRevisionRef.current;
                const isCursorResume = options.replayRequest?.mode === "cursor-resume";
                if (hasReplayCursorRef.current && snapshotNextSeq <= lastSeqRef.current
                  && !replacesPresentation && !isCursorResume) break;
                const needsReplayReconnect = hasReplayCursorRef.current
                  && snapshotNextSeq < lastSeqRef.current
                  && replacesPresentation
                  && !isCursorResume;
              if (msg.canonicalSize) applyCanonicalGridSize(msg.canonicalSize);
              // A snapshot is a complete authoritative presentation, not an
              // incremental output frame. Replace retained xterm state so a
              // reconnect cannot append a duplicate screen and scrollback.
              term.reset();
              term.write(msg.data);
                lastSeqRef.current = isCursorResume
                  ? Math.max(lastSeqRef.current, snapshotNextSeq)
                  : snapshotNextSeq;
                hasReplayCursorRef.current = true;
                lastPresentationRevisionRef.current = Math.max(lastPresentationRevisionRef.current, presentationRevision);
                if (needsReplayReconnect) ws.close();
              }
              break;

            case "replay-start":
              clearLinkDetectTimer();
              outputBufferRef.current = "";
              break;
            case "replay-end":
              replayVisibility.revealAfterWrites();
              break;
            case "pong":
              heartbeatRef.current?.receivedPong();
              break;

            case "exit": {
              setControlsConnection({ sessionName: null, connected: false });
              const code = msg.code ?? "unknown";
              term.write(`\r\n[Process exited with code ${code}]\r\n`);
              break;
            }

            case "error": {
              const safeMsg = stripTerminalControls(msg.message);
              log("server-error", { message: safeMsg });
              track("server-error", {
                sessionNotFound: safeMsg === "Session not found",
              });
              term.write(`\r\n\x1b[31m[Error: ${safeMsg}]\x1b[0m\r\n`);
              replayVisibility.revealAfterWrites();
              reconnect.noteServerError(msg.code);
              if (msg.code === "session_not_found" && !sessionEnded) {
                sessionEnded = true;
                if (sessionIdRef.current) onSessionEndedRef.current?.(sessionIdRef.current);
              }
              break;
            }
          }
        };

        if (!attachOnOpen && ws.readyState === WebSocket.OPEN) {
          if (alreadyAttached) {
            if (usesCanonicalGrid()) {
              scheduleSoftGridLayout();
            } else {
              sendTerminalResize(ws, term, allowRemoteResizeRef.current, sessionIdRef.current);
            }
            return;
          }
          sendAttach();
        }
      }

      function getCanonicalReplayRequest(): CanonicalReplayRequest | undefined {
        const currentSessionId = sessionIdRef.current;
        return currentSessionId && isCanonicalShellSessionId(currentSessionId)
          ? {
              mode: hasReplayCursorRef.current ? "cursor-resume" : "cold-replay",
              requestedSeq: hasReplayCursorRef.current ? lastSeqRef.current : 0,
            }
          : undefined;
      }

      function connectWs() {
        if (
          disposed
          || isClosingRef.current
          || sessionEnded
          || !reconnect.mayConnect()
          || webSocketConnectPending
          || wsRef.current?.readyState === WebSocket.CONNECTING
          || wsRef.current?.readyState === WebSocket.OPEN
        ) {
          return;
        }
        const currentSessionId = sessionIdRef.current;
        const terminalRef = parseTerminalRefKey(currentSessionId);
        if (!terminalRef) return;
        const wsPath = terminalWebSocketPathForSession(currentSessionId);
        const replayRequest = getCanonicalReplayRequest();
        const declaredSize = declaresViewportSize() ? proposeViewportDimensions() : null;
        // Defer an initially hidden pane until its viewport can be measured.
        // The handshake is a proposal; only the acknowledged writer sends a hard resize.
        if (declaresViewportSize() && !declaredSize) {
          return;
        }
        if (declaredSize) {
          rememberViewportDeclaration(declaredSize);
        }
        webSocketConnectPending = true;
        const generation = wsGenerationRef.current + 1;
        wsGenerationRef.current = generation;
        const query = buildTerminalConnectionQuery({
          terminalRef,
          fromSeq: replayRequest?.requestedSeq ?? 0,
          mobile: suppressNativeKeyboard,
          chatId,
          lease: requestedOwnershipRef.current,
          size: declaredSize,
        });
        log("connect-ws", {
          wsPath,
          replayMode: replayRequest?.mode,
          requestedSeq: replayRequest?.requestedSeq,
          reconnectAttempt: reconnect.attempt,
        });

        void buildAuthenticatedWebSocketUrl(wsPath, query)
          .catch((err: unknown) => {
            console.warn(
              "[terminal] Falling back to unauthenticated terminal websocket URL:",
              err instanceof Error ? err.message : err,
            );
            const baseWs = getGatewayWs().replace("/ws", wsPath);
            const url = new URL(baseWs);
            for (const [key, value] of Object.entries(query ?? {})) {
              if (value) url.searchParams.set(key, value);
            }
            return url.toString();
          })
          .then((wsUrl) => {
            if (generation === wsGenerationRef.current) {
              webSocketConnectPending = false;
            }
            if (generation !== wsGenerationRef.current || disposed || isClosingRef.current) {
              const reason = generation !== wsGenerationRef.current
                ? "stale"
                : disposed
                  ? "disposed"
                  : "closing";
              log("connect-ws-abort", { reason });
              track("connect-abort", { reason });
              return;
            }
            log("connect-ws-url", {
              urlIncludesWorkspace: wsUrl.includes("workspaceId="),
              urlIncludesToken: wsUrl.includes("token="),
            });
            track("connect", {
              urlIncludesToken: wsUrl.includes("token="),
              hasWorkspaceQuery: wsUrl.includes("workspaceId="),
            });
            const previousWs = wsRef.current;
            if (previousWs && previousWs.readyState !== WebSocket.CLOSED) {
              previousWs.onopen = null;
              previousWs.onclose = null;
              previousWs.onerror = null;
              previousWs.onmessage = null;
              previousWs.close();
            }
            const ws = new WebSocket(wsUrl);
            bindWs(ws, true, { generation, replayRequest });
          });
      }

      resumeLeaseRef.current = (reason) => {
        if (disposed || isClosingRef.current) return;
        const switchingObservedSession = observeFirst && reason === "session-change";
        if (hasExclusiveOwnershipRef.current && !switchingObservedSession) return;
        requestedOwnershipRef.current = switchingObservedSession ? "observe" : "exclusive";
        if (webSocketConnectPending) {
          // The pending URL was built with the focus state captured when the
          // request started. Invalidate it before reconnecting so a pane that
          // becomes active mid-request cannot finish as a non-exclusive
          // observer and retain the session's stale canonical grid.
          wsGenerationRef.current += 1;
          webSocketConnectPending = false;
        }
        const existing = wsRef.current;
        if (existing && existing.readyState !== WebSocket.CLOSED) {
          existing.onopen = null;
          existing.onclose = null;
          existing.onerror = null;
          existing.onmessage = null;
          existing.close();
          wsRef.current = null;
          hasWriteOwnershipRef.current = false;
          hasExclusiveOwnershipRef.current = false;
          setControlsConnection({ sessionName: null, connected: false });
          heartbeatRef.current?.stop();
        }
        reconnect.resume();
        setConnectionNotice(null);
        connectWs();
      };

      if (cached && canReuseCachedSocket) {
        bindWs(cached.ws, cached.ws.readyState === WebSocket.CONNECTING, {
          alreadyAttached: cached.ws.readyState === WebSocket.OPEN,
          replayRequest: getCanonicalReplayRequest(),
        });
      } else {
        if (cached) {
          if (canReuseCachedTerminal) {
            closeStaleCachedSocket(cached);
          } else {
            discardStaleCachedTerminal(cached);
          }
          if (wsRef.current === cached.ws) {
            wsRef.current = null;
          }
        }
        connectWs();
      }

      const onVisibilityChange = () => {
        log("visibilitychange", { visibilityState: document.visibilityState });
        if (document.visibilityState === "visible") {
          const ws = wsRef.current;
          if (ws?.readyState === WebSocket.OPEN) {
            log("visibility-ping-now");
            heartbeatRef.current?.pingNow();
          } else if (!disposed && !isClosingRef.current && sessionIdRef.current) {
            // Disconnected while hidden, reconnect now
            reconnect.resume();
            clearReconnectTimer();
            clearPendingReconnectBanner();
            setConnectionNotice(null);
            log("visibility-reconnect-now");
            connectWs();
          }
        }
      };

      document.addEventListener("visibilitychange", onVisibilityChange);

      const onLinkContextMenu = (event: MouseEvent) => {
        if (paneMenu) return; // Studio: the pane menu (Figma 19.5) owns right-click.
        const cell = terminalCellFromPointer(term, event.clientX, event.clientY);
        const link = cell ? findTerminalLinkAtCell(term, cell) : null;
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();
        setLinkContextMenu({
          x: event.clientX,
          y: event.clientY,
          link,
          selection: term.getSelection(),
        });
      };
      container.addEventListener("contextmenu", onLinkContextMenu, true);

      onDataDisposableRef.current?.dispose();
      onDataDisposableRef.current = term.onData((data: string) => {
        const ws = wsRef.current;
        if (hasWriteOwnershipRef.current && ws && ws.readyState === WebSocket.OPEN) {
          sendTerminalInputFrame(ws, sessionIdRef.current, data);
        }
      });

      onBinaryDisposableRef.current?.dispose();
      onBinaryDisposableRef.current = term.onBinary((data: string) => {
        const ws = wsRef.current;
        if (!hasWriteOwnershipRef.current || !ws || ws.readyState !== WebSocket.OPEN) return;
        if ([...data].some((value) => value.charCodeAt(0) > 0xff)) {
          console.warn("[terminal] Rejected invalid binary terminal input");
          return;
        }
        for (let offset = 0; offset < data.length; offset += TERMINAL_INPUT_CHUNK_CHARS) {
          const chunk = data.slice(offset, offset + TERMINAL_INPUT_CHUNK_CHARS);
          const sent = binaryInputSupportedRef.current
            ? sendTerminalBinaryFrame(ws, sessionIdRef.current, chunk)
            : sendTerminalInputFrame(ws, sessionIdRef.current, chunk);
          if (!sent) {
            console.warn("[terminal] Rejected invalid binary terminal input");
            return;
          }
        }
      });

      onBellDisposableRef.current?.dispose();
      onBellDisposableRef.current = term.onBell(() => {
        ringTerminalBell(bellModeRef.current, containerRef.current);
      });

      onResizeDisposableRef.current?.dispose();
      onResizeDisposableRef.current = term.onResize(({ cols, rows }: { cols: number; rows: number }) => {
        if (usesCanonicalGrid()) {
          scheduleSoftGridLayout();
          return;
        }
        sendTerminalResize(wsRef.current, { cols, rows }, allowRemoteResizeRef.current, sessionIdRef.current);
      });

      term.attachCustomKeyEventHandler(createTerminalKeyHandler({
        isMac: isAppleCommandPlatform(navigator.platform),
        getSelection: () => term.getSelection(),
        getCommandBlock: () => commandBlockBufferRef.current,
        copy: copyTerminalSelection,
        paste: pasteTerminalClipboard,
        selectAll: () => term.selectAll(),
        toggleSearch: () => setSearchOpen((open) => !open),
        handleControls: handleControlKeyEvent,
      }));

      // react-doctor-disable-next-line react-doctor/effect-observer-needs-disconnect -- the async init lifecycle returns a cleanup below that disconnects this observer before terminal teardown.
      const resizeObserver = new ResizeObserver(() => {
        if (usesCanonicalGrid()) {
          scheduleSoftGridLayout();
        } else {
          requestAnimationFrame(refitOnly);
        }
      });
      resizeObserver.observe(container);
      const fontSet = document.fonts;
      const onFontMetricsChange = () => requestAnimationFrame(refitOnly);
      fontSet?.addEventListener("loadingdone", onFontMetricsChange);
      void fontSet?.ready.then(() => {
        if (!disposed) {
          onFontMetricsChange();
        }
      });

      return () => {
        document.removeEventListener("visibilitychange", onVisibilityChange);
        container.removeEventListener("contextmenu", onLinkContextMenu, true);
        fontSet?.removeEventListener("loadingdone", onFontMetricsChange);
        resizeObserver.disconnect();
        nativeHistory.dispose();
        gridPresentation.dispose();
        if (softGridLayoutRef.current === scheduleSoftGridLayout) {
          softGridLayoutRef.current = null;
        }
        if (viewportMeasureRef.current === scheduleViewportMeasurement) {
          viewportMeasureRef.current = null;
        }
        softGridScaleRef.current = 1;
        clearLinkDetectTimer();
        clearReconnectTimer();
        clearPendingReconnectBanner();
        coldReplayVisibility?.dispose();
        heartbeatRef.current?.stop();
        // Drop the context-loss subscription on every path. Cache paths dispose
        // the live WebGL renderer before detaching the retained xterm element;
        // destroy paths let term.dispose() dispose loaded addons.
        cancelWebglAfterPaint?.();
        teardownWebglSubscription();
        // Every path gives the pool slot back; the addon itself goes with the terminal or below.
        webglLeaseRef.current?.release();
        webglLeaseRef.current = null;
        onDataDisposableRef.current?.dispose();
        onDataDisposableRef.current = null;
        onBinaryDisposableRef.current?.dispose();
        onBinaryDisposableRef.current = null;
        binaryInputSupportedRef.current = false;
        onResizeDisposableRef.current?.dispose();
        onResizeDisposableRef.current = null;
        onBellDisposableRef.current?.dispose();
        onBellDisposableRef.current = null;
        const shouldCache = !isClosingRef.current && (shouldCacheOnUnmountRef.current?.(paneId) ?? true);
        const shouldDestroy = shouldDestroyOnUnmountRef.current?.(paneId) ?? false;
        log("cleanup", {
          shouldCache,
          shouldDestroy,
          isClosing: isClosingRef.current,
          paneStillInTree: shouldCacheOnUnmountRef.current?.(paneId) ?? true,
        });

        if (!shouldCache) {
          // Plain unmounts should not destroy the session. Explicit pane/tab close
          // may still need to destroy a just-created session before layout state
          // has been updated with its session id.
          const ws = wsRef.current;
          if (shouldDestroy) {
            log("cleanup-destroy-via-http");
            destroyIfRequested();
          } else if (ws && ws.readyState === WebSocket.OPEN) {
            log("cleanup-detach-via-ws");
            ws.send(JSON.stringify({ type: "detach", terminalRef: parseTerminalRefKey(sessionIdRef.current) }));
          }
          ws?.close();
          removeCached(paneId);
          term.dispose(); // disposes loaded addons, including the WebGL renderer
          webglAddonRef.current = null;
        } else if (wsRef.current) {
          // Tab switch — cache the terminal for instant restore
          log("cleanup-cache-terminal");
          const retainedWebglAddon = webglAddonRef.current ?? toDisposableWebglAddon(webglAddon);
          if (retainedWebglAddon && !webglAddonRef.current) {
            webglAddonRef.current = retainedWebglAddon;
          }
          log("webgl-disposed-before-cache", { hadWebgl: Boolean(retainedWebglAddon) });
          disposeWebgl();
          webglAddon = null;
          const termElement = (term as { element?: HTMLElement }).element;
          if (termElement?.parentNode) {
            termElement.parentNode.removeChild(termElement);
          }

          const cachedSessionId = sessionIdRef.current ?? "";
          const retainSocket = !observeFirst && !isCanonicalShellSessionId(cachedSessionId);
          cacheTerminal(paneId, {
            terminal: term,
            fitAddon,
            webglAddon: null,
            searchAddon,
            ws: wsRef.current,
            lastSeq: lastSeqRef.current,
            hasReplayCursor: hasReplayCursorRef.current,
            presentationRevision: lastPresentationRevisionRef.current,
            sessionId: cachedSessionId,
          }, { retainSocket });
        } else {
          // WS never established — dispose, don't cache
          log("cleanup-dispose-no-ws");
          term.dispose(); // disposes loaded addons, including the WebGL renderer
          webglAddonRef.current = null;
        }
      };
    }

    const cleanup = init();

    return () => {
      disposed = true;
      destroyIfRequested();
      cleanup.then((fn) => fn?.());
    };
    // react-doctor-disable-next-line react-doctor/exhaustive-deps -- theme/font/cursor settings are deliberately excluded: re-running this effect would tear down and rebuild the WebSocket and xterm session. Those settings are applied live by the separate options-sync effect below, and live prop values are read through latest-value refs.
  }, [
    chatId,
    claudeMode,
    cwd,
    allowRemoteResize,
    observeFirst,
    paneId,
    suppressNativeKeyboard,
  ]);

  useEffect(() => {
    bellModeRef.current = accountBell;
  }, [accountBell]);

  useEffect(() => {
    const xtermTheme = buildXtermTheme(theme, terminalThemeId, accountXtermTheme);
    codexCompatTransformRef.current = createCodexTuiCompatTransform(xtermTheme);
    accountTerminalOptionsRef.current = {
      ...(accountLineHeight !== undefined ? { lineHeight: accountLineHeight } : {}),
      ...(accountScrollback !== undefined ? { scrollback: accountScrollback } : {}),
      ...(accountOptionAsMeta !== undefined ? { optionAsMeta: accountOptionAsMeta } : {}),
    };

    const apply = () => {
      if (!termRef.current || !fitAddonRef.current) return;
      applyXtermSurfaceBackground(
        (termRef.current as { element?: HTMLElement }).element,
        xtermTheme.background,
      );
      applyTerminalAppearance(
        termRef.current as Parameters<typeof applyTerminalAppearance>[0],
        fitAddonRef.current as Parameters<typeof applyTerminalAppearance>[1],
        {
          theme: xtermTheme,
          minimumContrastRatio: getTerminalMinimumContrastRatio(xtermTheme),
          fontFamily: buildTerminalFontStack(terminalFontFamily, theme.fonts?.mono),
          fontSize: terminalFontSize,
          cursorBlink,
          cursorStyle: terminalCursorStyle,
          smoothScrollDuration: terminalSmoothScroll ? 125 : 0,
          ligatures: terminalLigatures,
          fit: !Boolean(sessionIdRef.current && isCanonicalShellSessionId(sessionIdRef.current)),
          // Without the account look a reused terminal returns to the local values, not the last account ones.
          lineHeight: accountLineHeight ?? TERMINAL_LEGACY_LINE_HEIGHT,
          scrollback: accountScrollback ?? TERMINAL_SCROLLBACK_LINES,
          macOptionIsMeta: accountOptionAsMeta ?? TERMINAL_LEGACY_OPTION_IS_META,
          // Without the account look the xterm element has no padding (the container keeps its gutter).
          padding: accountPadding ?? 0,
        },
      );
      softGridLayoutRef.current?.();
      viewportMeasureRef.current?.();
    };
    // Only the account look needs a late re-apply; local settings are read at creation.
    applyAccountAppearanceRef.current = accountXtermTheme ? apply : () => undefined;
    apply();
  }, [
    accountLineHeight,
    accountOptionAsMeta,
    accountPadding,
    accountScrollback,
    accountXtermTheme,
    cursorBlink,
    terminalCursorStyle,
    terminalFontFamily,
    terminalFontSize,
    terminalLigatures,
    terminalSmoothScroll,
    terminalThemeId,
    theme,
  ]);

  useTerminalFocusRequest(termRef, focusRequestId, isFocused, suppressNativeKeyboard);

  useEffect(() => {
    const becameFocused = isFocused && !wasFocusedRef.current;
    wasFocusedRef.current = isFocused;
    if (becameFocused && !observeFirst) resumeLeaseRef.current();
  }, [isFocused, observeFirst]);

  // Re-fit the terminal whenever the visual viewport changes (soft keyboard
  // open/close, URL-bar collapse, orientation). The document viewport is
  // resized by `interactiveWidget: "resizes-content"`; the terminal host does
  // not subtract a keyboard CSS var, so these passes only recompute rows/cols
  // and keep the prompt visible after mobile keyboard transitions settle.
  useEffect(() => {
    const currentSessionId = sessionIdRef.current;
    if (currentSessionId && isCanonicalShellSessionId(currentSessionId)) {
      const id = requestAnimationFrame(() => {
        softGridLayoutRef.current?.();
        viewportMeasureRef.current?.();
      });
      return () => cancelAnimationFrame(id);
    }
    const fit = fitAddonRef.current as { fit?: () => void } | null;
    if (!fit?.fit) return;
    const refit = () => {
      try {
        fit.fit?.();
        sendTerminalResize(
          wsRef.current,
          termRef.current as Parameters<typeof sendTerminalResize>[1],
          allowRemoteResizeRef.current,
          sessionIdRef.current,
        );
        if (suppressNativeKeyboard) {
          scrollTerminalViewportToBottom(termRef.current as Terminal | null);
        }
        if (isFocusedRef.current && !suppressNativeKeyboard) {
          (termRef.current as { focus?: () => void } | null)?.focus?.();
        }
      } catch (err: unknown) {
        console.warn("Terminal viewport re-fit failed:", err instanceof Error ? err.message : err);
      }
    };
    const id = requestAnimationFrame(refit);
    const settleId = suppressNativeKeyboard ? window.setTimeout(refit, 220) : null;
    return () => {
      cancelAnimationFrame(id);
      if (settleId !== null) {
        window.clearTimeout(settleId);
      }
    };
  }, [viewportHeight, viewportOffsetTop, keyboardOpen, suppressNativeKeyboard]);

  useEffect(() => {
    if (!clipboardFeedback) return;
    const timer = window.setTimeout(() => setClipboardFeedback(null), 5_000);
    return () => window.clearTimeout(timer);
  }, [clipboardFeedback]);

  return (
    <div className="ph-no-capture flex h-full w-full min-h-0 min-w-0 flex-col" style={{ backgroundColor: terminalSurfaceBackground }}>
      <PaneControls layers={{ popover: SHELL_Z_INDEX.popover, dialog: SHELL_Z_INDEX.appDialog }} controls={controls} theme={terminalSurfaceTheme}
        attachment={{ enabled: controls.enabled, onSelectFiles: attachFiles }} />
    {/* react-doctor-disable-next-line react-doctor/no-static-element-interactions, react-doctor/click-events-have-key-events -- presentational click-to-focus wrapper: clicking anywhere in the pane forwards focus to the embedded xterm terminal, which is itself the keyboard-interactive element (its textarea is in natural tab order). This div is not a control, so a role/tabIndex would be misleading; keyboard users interact with the terminal directly. */}
    <div
      ref={containerRef}
      data-terminal-viewport
      // ph-no-capture: terminal output can contain secrets (env vars, tokens,
      // file contents); PostHog session replay blocks this element natively.
      className="ph-no-capture flex-1 w-full min-h-0 min-w-0 relative overflow-hidden"
      style={{
        outline: isFocused ? "1px solid var(--primary)" : "none",
        outlineOffset: "-1px",
        // Left gutter so the prompt isn't jammed against the window edge; the
        // account look pads the xterm element itself instead (fit subtracts it).
        paddingLeft: accountPadding !== undefined ? 0 : 12,
        backgroundColor: terminalSurfaceBackground,
      }}
      onPointerDown={handleFocus}
      onClick={handleFocus}
    >
      {clipboardFeedback && (
        <div
          role="status"
          aria-live="polite"
          style={{
            ...TERMINAL_OVERLAY_BASE_STYLE,
            top: terminalLinks.presentation === "expanded" ? 76 : 8,
            background: "rgba(127, 29, 29, 0.95)",
          }}
        >
          <div style={{ flex: 1, minWidth: 0 }}>{clipboardFeedback.message}</div>
          <button
            type="button"
            onClick={() => setClipboardFeedback(null)}
            style={{
              background: "none",
              border: "none",
              color: "rgba(255,255,255,0.78)",
              cursor: "pointer",
              fontSize: 16,
              padding: "0 4px",
              lineHeight: 1,
            }}
          >x</button>
        </div>
      )}
      {connectionNotice && !clipboardFeedback && (
        <TerminalConnectionNotice
          notice={connectionNotice}
          top={terminalLinks.presentation === "expanded" ? 76 : 8}
          observeFirst={observeFirst}
          onClaim={() => resumeLeaseRef.current()}
        />
      )}
      <TerminalLinksTray
        state={terminalLinks}
        onCollapse={collapseTerminalLinks}
        onDismiss={dismissTerminalLinks}
        onOpen={openTerminalLink}
        onCopy={(link) => copyTerminalSelection(link.url)}
      />
      <TerminalLinkContextMenu
        menu={linkContextMenu}
        onClose={closeLinkContextMenu}
        onOpen={openTerminalLink}
        onCopy={(link) => copyTerminalSelection(link.url)}
        onCopySelection={copyTerminalSelection}
        onSelectAll={selectAllTerminal}
        onPaste={() => pasteTerminalClipboard()}
      />
      {/* Reading the imperative xterm search-addon handle during render is
          intentional: the addon is created inside the init effect and is stable
          thereafter; searchOpen state (not the ref) drives re-render, so these
          reads only gate whether the overlay mounts and supply its handle. */}
      {/* react-doctor-disable-next-line react-hooks-js/refs -- intentional stable imperative-handle read during render; see comment above. */}
      {searchOpen && !!searchAddonRef.current && (
        <TerminalSearchBar
          // react-doctor-disable-next-line react-hooks-js/refs -- intentional stable imperative-handle read during render; see comment above.
          searchAddon={searchAddonRef.current as Parameters<typeof TerminalSearchBar>[0]["searchAddon"]}
          isOpen={searchOpen}
          onClose={() => setSearchOpen(false)}
          theme={theme}
        />
      )}
    </div>
    </div>
  );
}
