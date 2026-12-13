import { Terminal } from "@xterm/xterm";
import { TERMINAL_CLEAR_SCROLLBACK } from "./terminal-clear";
import { DESKTOP_Z_INDEX } from "../../design/layering";
import { createPortal } from "react-dom";
import { TerminalControls, captureTerminalFileDrag, terminalDropFiles, terminalDropMimeType, MAX_TERMINAL_DROP_FILES, createTerminalNativeHistory, createTerminalGridPresentation, measureTerminalGridDimensions } from "@matrix-os/ui";
import type { XtermThemeOptions } from "@matrix-os/terminal-themes";
import {
  resolveTerminalClipboardKeyEvent,
  classifyTerminalPointerEvent,
} from "@matrix-os/contracts";
import { FitAddon } from "@xterm/addon-fit";
import { SearchAddon } from "@xterm/addon-search";
import { SerializeAddon } from "@xterm/addon-serialize";
import { WebglAddon } from "@xterm/addon-webgl";
import { afterFirstPaint, setTerminalRendererStatus, terminalWebglPool, type TerminalRendererReason, type WebglLease } from "@matrix-os/ui/terminal-webgl";
import { terminalScrollOptions } from "@matrix-os/ui/terminal-scroll-options";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import "@xterm/xterm/css/xterm.css";
import { Button } from "../../design/primitives";
import { useAppearance } from "../../stores/appearance";
import { useConnection } from "../../stores/connection";
import { useTerminalAppearance } from "../../stores/terminal-appearance";
import { buildTerminalFontStack } from "../../lib/terminal/terminal-fonts";
import type { ActiveAttachment } from "./attach-manager";
import type { ShellSocketState } from "../../lib/shell-socket";
import { LOCAL_TERMINAL_PUT_MAX_BYTES } from "../../../../shared/local-terminals";
import { putTerminalPasteFile } from "./terminal-paste-transport";
import { getAttachManager } from "./terminal-runtime";
import type { AttachManager } from "./attach-manager";
import TerminalLinkContextMenu, { type DesktopTerminalMenuState } from "./TerminalLinkContextMenu";
import {
  DesktopWebLinkProvider,
  activateDesktopTerminalLink,
  copyDesktopTerminalText,
  findDesktopTerminalLinkAtPointer,
  openDesktopTerminalLink,
  resolveDesktopTerminalLink,
  type TerminalLinkEntry,
} from "./terminal-link-actions";
import {
  bracketTerminalPaths,
  MAX_TERMINAL_PASTE_FILE_BYTES,
  readTerminalClipboardFiles,
  terminalPasteFiles,
} from "./terminal-rich-paste";
import { applyDesktopTerminalLook, DESKTOP_TERMINAL_DEFAULTS, getDesktopTerminalXtermTheme } from "./terminal-appearance";
import { terminalDisplayFacts } from "./terminal-display-facts";
import { installMouseTrackingSelection } from "./terminal-mouse-selection";
import { decodeOsc52Clipboard } from "./terminal-osc52";
import { useDesktopTerminalControls } from "./use-desktop-terminal-controls";
import { useTerminalShortcutClaims } from "./use-terminal-shortcut-claims";
import { NativeTerminalClipboardError, readNativeTerminalClipboardFiles } from "./terminal-native-clipboard";
import { TerminalFindBar } from "./TerminalFindBar";
import type { TerminalPaneAction } from "@matrix-os/contracts";

const GAP_MARKER = "\r\n\x1b[2m── output gap ──\x1b[0m\r\n";

function proposedTerminalDimensions(fit: FitAddon | null, terminal: Terminal, host: HTMLElement | null): { cols: number; rows: number } {
  // The production add-on exposes proposeDimensions(). Keep a safe fallback
  // for a temporarily unmeasurable host (and lightweight renderer test mocks).
  if (fit && typeof fit.proposeDimensions === "function") {
    return (host ? measureTerminalGridDimensions(host, terminal, 13, () => fit.proposeDimensions()) : fit.proposeDimensions())
      ?? { cols: terminal.cols, rows: terminal.rows };
  }
  return { cols: terminal.cols, rows: terminal.rows };
}

function applyTerminalSurfaceTheme(element: HTMLElement | undefined, background: string): void {
  if (!element) return;
  element.style.width = "100%";
  element.style.height = "100%";
  element.style.backgroundColor = background;
  for (const selector of [".xterm-viewport", ".xterm-scrollable-element"]) {
    const surface = element.querySelector<HTMLElement>(selector);
    if (surface) {
      surface.style.backgroundColor = background;
      surface.style.overscrollBehavior = "none";
    }
  }
}

function readOwnedDomSelection(host: HTMLElement): string {
  const selection = host.ownerDocument.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return "";
  for (let index = 0; index < selection.rangeCount; index += 1) {
    const range = selection.getRangeAt(index);
    if (
      !host.contains(range.startContainer)
      || !host.contains(range.endContainer)
      || !host.contains(range.commonAncestorContainer)
    ) {
      return "";
    }
  }
  return selection.toString().replaceAll("\u00a0", " ");
}

function ownedDomSelectionUsesAccessibilityTree(host: HTMLElement): boolean {
  const selection = host.ownerDocument.getSelection();
  if (!selection || selection.rangeCount === 0) return false;
  for (let index = 0; index < selection.rangeCount; index += 1) {
    const range = selection.getRangeAt(index);
    const start = range.startContainer instanceof Element
      ? range.startContainer
      : range.startContainer.parentElement;
    const end = range.endContainer instanceof Element
      ? range.endContainer
      : range.endContainer.parentElement;
    if (!start?.closest(".xterm-accessibility-tree") || !end?.closest(".xterm-accessibility-tree")) {
      return false;
    }
  }
  return true;
}

interface TerminalViewProps {
  sessionName: string;
  chatId?: string;
  // When false, the xterm stays mounted (buffer preserved) but the live socket
  // is released so only the focused terminal holds a VPS attachment.
  active?: boolean;
  visualScale?: number;
  onRecreate?: () => void;
  controlsHost?: HTMLElement | null;
  showPrimaryPaneActions?: boolean;
  /** Changes each time the person asks to find text (Cmd+F in the Terminal window). */
  findRequest?: number;
  /** The Terminal window's own panes take the pane buttons and keys instead of Zellij (spec 2706). */
  onPaneAction?: (action: TerminalPaneAction) => void;
  /**
   * Its own attachment manager, so this view stays live beside others (each
   * pane of the Terminal window). Without it, the app-wide one is used, which
   * keeps one live terminal at a time.
   */
  attachManager?: AttachManager;
  /**
   * Where this view's saved screen is kept, when the session name alone does not
   * identify the terminal: a Herdr terminal has the same name on every computer.
   * Defaults to the session name; the socket always addresses `sessionName`.
   */
  snapshotKey?: string;
  /** Takes keyboard focus when it attaches or becomes focused. Defaults to `active`. */
  focused?: boolean;
  /** Uses the app's color mode when the pane has no account look. */
  followAppTheme?: boolean;
  paneTheme?: XtermThemeOptions;
  /**
   * Keys the surrounding window's menu owns: the terminal neither sends them
   * to its program nor cancels them, so the menu accelerator still fires.
   */
  reservedKeys?: (event: KeyboardEvent) => boolean;
}

type ClipboardFeedback = {
  sequence: number;
  message: string;
};

function clipboardFailureFeedback(
  current: ClipboardFeedback | null,
  sequence: number,
  message: string,
): ClipboardFeedback {
  return current && current.sequence > sequence ? current : { sequence, message };
}

function clipboardSuccessFeedback(
  current: ClipboardFeedback | null,
  sequence: number,
): ClipboardFeedback | null {
  // Copy and paste execute independently. A success may clear feedback that
  // was already visible when the operation began, but it must not silence a
  // still-running operation that reports its own failure afterward.
  return current && current.sequence > sequence ? current : null;
}

async function terminalPasteFileBase64(file: File): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 32_768) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 32_768));
  }
  return btoa(binary);
}

// react-doctor-disable-next-line react-doctor/no-giant-component -- This component owns one xterm instance and its coupled attach, resize, link, paste, and teardown lifecycle. Splitting those effects across child components would obscure single-resource ownership; visual theme helpers and menus remain extracted.
export default function TerminalView({
  sessionName,
  chatId,
  active = true,
  visualScale = 1,
  onRecreate,
  controlsHost,
  showPrimaryPaneActions,
  findRequest = 0,
  onPaneAction,
  attachManager: attachManagerProp,
  snapshotKey: snapshotKeyProp,
  focused,
  followAppTheme,
  paneTheme,
  reservedKeys,
}: TerminalViewProps) {
  const snapshotKey = snapshotKeyProp ?? sessionName;
  // The size last sent to the attachment: a pixel change that keeps the grid, or a focus change, sends nothing,
  // so the program never gets a resize (and redraws its prompt) for nothing.
  const sentSizeRef = useRef<{ cols: number; rows: number } | null>(null);
  const sendSize = useCallback((size: { cols: number; rows: number }) => {
    const sent = sentSizeRef.current;
    if (sent && sent.cols === size.cols && sent.rows === size.rows) return;
    const attachment = attachmentRef.current;
    if (!attachment) return;
    attachment.resize(size.cols, size.rows);
    sentSizeRef.current = { ...size };
  }, []);
  const reservedKeysRef = useRef(reservedKeys);
  useEffect(() => { reservedKeysRef.current = reservedKeys; }, [reservedKeys]);
  const takesFocus = focused ?? active;
  const api = useConnection((state) => state.api);
  const pasteApi = sessionName.startsWith("local:") ? null : api;
  const terminalThemeId = useTerminalAppearance((state) => state.themeId);
  const accountXtermTheme = useTerminalAppearance((state) => state.account?.xtermTheme ?? null);
  const accountFont = useTerminalAppearance((state) => state.account?.font ?? null);
  const accountCursor = useTerminalAppearance((state) => state.account?.cursor ?? null);
  const accountScrollback = useTerminalAppearance((state) => state.account?.scrollback ?? null);
  const accountOptionAsMeta = useTerminalAppearance((state) => state.account?.optionAsMeta ?? null);
  const appMode = useAppearance((state) => followAppTheme ? state.resolvedMode : undefined);
  const terminalTheme = useMemo(() => paneTheme ?? getDesktopTerminalXtermTheme(terminalThemeId, accountXtermTheme, appMode),
    [paneTheme, terminalThemeId, accountXtermTheme, appMode]);
  const terminalThemeRef = useRef(terminalTheme);
  useLayoutEffect(() => { terminalThemeRef.current = terminalTheme; }, [terminalTheme]);
  // Read by a terminal created later (session switch) and by the grid's configured font size.
  // A layout effect: it runs before the passive effect that creates the terminal.
  const latestAccountLookRef = useRef({ font: accountFont, cursor: accountCursor, scrollback: accountScrollback, optionAsMeta: accountOptionAsMeta });
  useLayoutEffect(() => {
    latestAccountLookRef.current = { font: accountFont, cursor: accountCursor, scrollback: accountScrollback, optionAsMeta: accountOptionAsMeta };
  }, [accountFont, accountCursor, accountScrollback, accountOptionAsMeta]);
  const hostRef = useRef<HTMLDivElement>(null);
  const [stateSessionName, setStateSessionName] = useState(sessionName);
  const termRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const [search, setSearch] = useState<SearchAddon | null>(null);
  // A request made before this view mounted was for another terminal.
  // react-doctor-disable-next-line react-doctor/no-derived-useState -- seeds the last handled request; later requests are compared against it
  const [findOpenFor, setFindOpenFor] = useState(findRequest);
  const nativeHistoryRef = useRef<ReturnType<typeof createTerminalNativeHistory> | null>(null);
  const nativeHistoryWriterRef = useRef(false);
  const gridPresentationRef = useRef<ReturnType<typeof createTerminalGridPresentation> | null>(null);
  const gridScaleRef = useRef(1);
  const gridWriterRef = useRef(false);
  const serializeRef = useRef<SerializeAddon | null>(null);
  const attachmentRef = useRef<ActiveAttachment | null>(null);
  // The display facts the attachment was last told, so only changes are sent.
  const sentFactsRef = useRef("");
  const sendDisplayFacts = useCallback(() => {
    const terminal = termRef.current;
    const attachment = attachmentRef.current;
    if (!terminal || !attachment) return;
    const facts = terminalDisplayFacts(terminal, terminalThemeRef.current);
    const key = JSON.stringify(facts);
    if (key === sentFactsRef.current) return;
    sentFactsRef.current = key;
    attachment.facts(facts);
  }, []);
  const pasteClipboardRef = useRef<() => Promise<void>>(async () => undefined);
  const fileSelectionRef = useRef<(files: File[]) => void>(() => undefined);
  const selectFiles = useCallback((files: File[]) => fileSelectionRef.current(files), []);
  const copyOperationGenerationRef = useRef(0);
  const pasteOperationGenerationRef = useRef(0);
  const clipboardOperationSequenceRef = useRef(0);
  const confirmedSelectionRef = useRef("");
  const confirmedDomSelectionRef = useRef("");
  const extendedSelectionRef = useRef("");
  const visualScaleRef = useRef(visualScale);
  // react-doctor-disable-next-line react-hooks-js/refs, react-doctor/no-ref-current-in-render -- the long-lived xterm pointer listener must read Canvas zoom changes without recreating the terminal instance.
  visualScaleRef.current = visualScale;
  const endedRef = useRef(false);
  const hoveredLinkRef = useRef<TerminalLinkEntry | null>(null);
  const [socketState, setSocketState] = useState<ShellSocketState>("connecting");
  const [liveOwnership, setLiveOwnership] = useState<"writer" | "observer">("writer");
  const [leaseAttempt, setLeaseAttempt] = useState(0);
  const [exitCode, setExitCode] = useState<number | null>(null);
  const [terminalContextMenu, setTerminalContextMenu] = useState<DesktopTerminalMenuState | null>(null);
  const closeTerminalContextMenu = useCallback(() => {
    setTerminalContextMenu(null);
    window.requestAnimationFrame(() => termRef.current?.focus());
  }, []);
  const [clipboardFeedback, setClipboardFeedback] = useState<ClipboardFeedback | null>(null);
  const reportClipboardFailure = useCallback((sequence: number, message: string) => {
    setClipboardFeedback((current) => clipboardFailureFeedback(current, sequence, message));
  }, []);
  const reportClipboardSuccess = useCallback((sequence: number) => {
    setClipboardFeedback((current) => clipboardSuccessFeedback(current, sequence));
  }, []);
  const copyTerminalTextWithFeedback = useCallback(async (text: string) => {
    const operation = ++copyOperationGenerationRef.current;
    const feedbackSequence = ++clipboardOperationSequenceRef.current;
    const result = await copyDesktopTerminalText(text);
    if (copyOperationGenerationRef.current !== operation) return result;
    if (result === "success") {
      reportClipboardSuccess(feedbackSequence);
    } else {
      reportClipboardFailure(feedbackSequence, "Clipboard copy failed. Try again.");
    }
    return result;
  }, [reportClipboardFailure, reportClipboardSuccess]);

  useEffect(() => () => {
    copyOperationGenerationRef.current += 1;
    pasteOperationGenerationRef.current += 1;
  }, []);

  if (stateSessionName !== sessionName) {
    setStateSessionName(sessionName);
    confirmedSelectionRef.current = "";
    confirmedDomSelectionRef.current = "";
    extendedSelectionRef.current = "";
    endedRef.current = false;
    setSocketState("connecting");
    setLiveOwnership("writer");
    setLeaseAttempt(0);
    setExitCode(null);
  }

  const isMac = navigator.platform.startsWith("Mac");
  const controls = useDesktopTerminalControls({
    api, sessionName, chatId, active, focused: takesFocus, socketState,
    writable: liveOwnership === "writer",
    isMac,
    attachmentRef, termRef, onPaneAction,
  });
  // The main and Terminal windows both host this view; either way, a focused
  // Terminal keeps the keys its profile binds.
  useTerminalShortcutClaims(hostRef, { preferences: controls.preferences, isMac, enabled: controls.enabled });
  const controlsRef = useRef(controls);
  useLayoutEffect(() => {
    controlsRef.current = controls;
  }, [controls]);

  // xterm lifecycle — mount once, dispose only on real unmount (tab close).
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const theme = terminalThemeRef.current;
    const screenReaderMode = navigator.webdriver === true;
    const terminal = new Terminal({
      allowProposedApi: true,
      ...terminalScrollOptions(),
      cursorBlink: DESKTOP_TERMINAL_DEFAULTS.cursorBlink,
      // Playwright needs readable terminal text while WebGL is active.
      screenReaderMode,
      fontSize: DESKTOP_TERMINAL_DEFAULTS.fontSize,
      fontFamily: buildTerminalFontStack(DESKTOP_TERMINAL_DEFAULTS.fontFamily, undefined),
      lineHeight: DESKTOP_TERMINAL_DEFAULTS.lineHeight,
      scrollback: DESKTOP_TERMINAL_DEFAULTS.scrollback,
      macOptionClickForcesSelection: true,
      rightClickSelectsWord: false,
      theme,
      linkHandler: {
        activate: activateDesktopTerminalLink,
        hover: (_event, text) => {
          hoveredLinkRef.current = resolveDesktopTerminalLink(text);
        },
        leave: () => {
          hoveredLinkRef.current = null;
        },
      },
    });
    const fit = new FitAddon();
    const serialize = new SerializeAddon();
    terminal.loadAddon(fit);
    terminal.loadAddon(serialize);
    const searchAddon = new SearchAddon();
    terminal.loadAddon(searchAddon);
    setSearch(searchAddon);
    terminal.open(host);
    setTerminalRendererStatus(terminal, "dom", "pending");
    // A terminal created after the account look loaded (a session switch) takes it now.
    applyDesktopTerminalLook(terminal, latestAccountLookRef.current);
    confirmedSelectionRef.current = "";
    confirmedDomSelectionRef.current = "";
    extendedSelectionRef.current = "";
    const readTerminalSelection = () => {
      if (extendedSelectionRef.current) return extendedSelectionRef.current;
      const xtermSelection = terminal.getSelection();
      const domSelection = readOwnedDomSelection(host);
      if (xtermSelection && domSelection) {
        const withoutVisualWraps = (selection: string) => selection.replace(/[\r\n]/g, "");
        return ownedDomSelectionUsesAccessibilityTree(host)
          || withoutVisualWraps(xtermSelection) === withoutVisualWraps(domSelection)
          ? xtermSelection
          : domSelection;
      }
      return xtermSelection
        || domSelection
        || confirmedSelectionRef.current
        || confirmedDomSelectionRef.current;
    };
    const selectionDisposable = terminal.onSelectionChange(() => {
      const selection = terminal.getSelection();
      if (selection) confirmedSelectionRef.current = selection;
    });
    const osc52Disposable = terminal.parser.registerOscHandler(52, (data) => {
      const decoded = decodeOsc52Clipboard(data);
      if (!decoded.handled) return false;
      if (decoded.text !== null) {
        extendedSelectionRef.current = decoded.text;
        confirmedSelectionRef.current = decoded.text;
        void copyTerminalTextWithFeedback(decoded.text);
      }
      return true;
    });
    const onDocumentSelectionChange = () => {
      const selection = readOwnedDomSelection(host);
      if (selection) {
        confirmedDomSelectionRef.current = selection;
        return;
      }
      const documentSelection = host.ownerDocument.getSelection();
      if (documentSelection && !documentSelection.isCollapsed) {
        confirmedDomSelectionRef.current = "";
        confirmedSelectionRef.current = "";
        extendedSelectionRef.current = "";
        terminal.clearSelection();
      }
    };
    host.ownerDocument.addEventListener("selectionchange", onDocumentSelectionChange);
    terminal.attachCustomKeyEventHandler((event) => {
      // Returning false without preventDefault leaves the key to the menu.
      if (reservedKeysRef.current?.(event)) return false;
      const selection = readTerminalSelection();
      const action = resolveTerminalClipboardKeyEvent({
        type: event.type as "keydown" | "keyup" | "keypress",
        key: event.key,
        isMac: navigator.platform.startsWith("Mac"),
        metaKey: event.metaKey,
        ctrlKey: event.ctrlKey,
        shiftKey: event.shiftKey,
        altKey: event.altKey,
        repeat: event.repeat,
        isComposing: event.isComposing,
        hasSelection: Boolean(selection),
        keyCode: event.keyCode,
        altGraphKey: event.getModifierState?.("AltGraph"),
      });
      if (!action) return controlsRef.current.handleKeyEvent(event);
      event.preventDefault();
      if (action === "copy") {
        void copyTerminalTextWithFeedback(selection);
      } else if (action === "paste") {
        void pasteClipboardRef.current();
      } else if (action === "select-all") {
        terminal.selectAll();
      }
      return false;
    });
    applyTerminalSurfaceTheme(terminal.element, theme.background);
    const linkProviderDisposable = terminal.registerLinkProvider(
      new DesktopWebLinkProvider(terminal, (link) => {
        hoveredLinkRef.current = link;
      }),
    );
    const linkAtPointer = (event: MouseEvent): TerminalLinkEntry | null => {
      return findDesktopTerminalLinkAtPointer(
        terminal,
        event.clientX,
        event.clientY,
        hoveredLinkRef.current,
      );
    };
    const onLinkMouseUp = (event: MouseEvent) => {
      if (event.button !== 0 && event.button !== 2) return;
      const link = linkAtPointer(event);
      if (!link) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.button === 0) openDesktopTerminalLink(link);
    };
    const onTerminalPointer = (event: MouseEvent) => {
      if ((event as MouseEvent & { _xtermScaleCorrected?: boolean })._xtermScaleCorrected) return;
      if (event.type === "mousedown" && event.button === 0) {
        confirmedSelectionRef.current = "";
        confirmedDomSelectionRef.current = "";
        extendedSelectionRef.current = "";
      }
      const decision = classifyTerminalPointerEvent({
        type: event.type as "mousedown" | "mousemove" | "mouseup",
        button: event.button,
        buttons: event.buttons,
        hasSelection: Boolean(readTerminalSelection()),
      });
      if (decision === "shield-selection") {
        event.preventDefault();
        event.stopImmediatePropagation();
        return;
      }
      const scale = Number.isFinite(visualScaleRef.current) && visualScaleRef.current > 0
        ? visualScaleRef.current * gridScaleRef.current
        : 1;
      if (scale === 1) return;

      const element = terminal.element ?? host;
      const rect = element.getBoundingClientRect();
      event.stopImmediatePropagation();
      const target = event.target instanceof Element ? event.target : element;
      const synthetic = new MouseEvent(event.type, {
        bubbles: event.bubbles,
        cancelable: event.cancelable,
        composed: event.composed,
        detail: event.detail,
        screenX: event.screenX,
        screenY: event.screenY,
        clientX: rect.left + (event.clientX - rect.left) / scale,
        clientY: rect.top + (event.clientY - rect.top) / scale,
        ctrlKey: event.ctrlKey,
        altKey: event.altKey,
        shiftKey: event.shiftKey,
        metaKey: event.metaKey,
        button: event.button,
        buttons: event.buttons,
        relatedTarget: event.relatedTarget,
      });
      Object.defineProperty(synthetic, "_xtermScaleCorrected", { value: true });
      target.dispatchEvent(synthetic);
      // Preserve xterm's suppression of native DOM selection on the real event.
      if (synthetic.defaultPrevented) event.preventDefault();
    };
    const onTerminalContextMenu = (event: MouseEvent) => {
      const link = linkAtPointer(event);
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      setTerminalContextMenu({
        x: event.clientX,
        y: event.clientY,
        link,
        selection: readTerminalSelection(),
      });
    };
    const removeMouseTrackingSelection = installMouseTrackingSelection({
      host,
      getTerminal: () => terminal,
      getVisualScale: () => visualScaleRef.current * gridScaleRef.current,
      isMac: navigator.platform.startsWith("Mac"),
      onPrimaryGestureStart: () => {
        confirmedSelectionRef.current = "";
        confirmedDomSelectionRef.current = "";
        extendedSelectionRef.current = "";
      },
      onExtendedSelection: (selection) => {
        extendedSelectionRef.current = selection;
      },
    });
    host.addEventListener("mousedown", onTerminalPointer, true);
    host.addEventListener("mousemove", onTerminalPointer, true);
    host.addEventListener("mouseup", onTerminalPointer, true);
    host.addEventListener("mouseup", onLinkMouseUp, true);
    host.addEventListener("contextmenu", onTerminalContextMenu, true);
    // Programs that asked for focus reports learn when this terminal gains or loses focus.
    // WebGL after the first paint, holding one of the window's bounded contexts
    // (spec 2772 P9). Evicted or lost, the terminal keeps drawing with the DOM renderer.
    let webgl: { dispose(): void } | null = null;
    let webglLease: WebglLease | null = null;
    let webglContextLoss: { dispose(): void } | null = null;
    const disposeWebgl = (reason?: TerminalRendererReason) => {
      webglContextLoss?.dispose();
      webglContextLoss = null;
      webglLease?.release();
      webglLease = null;
      const addon = webgl;
      webgl = null;
      try {
        addon?.dispose();
      } catch (err: unknown) {
        console.warn("[terminal] webgl dispose failed:", err instanceof Error ? err.message : String(err));
      }
      if (reason) setTerminalRendererStatus(terminal, "dom", reason);
    };
    const cancelWebgl = afterFirstPaint(() => {
      try {
        const addon = new WebglAddon();
        webgl = addon;
        webglLease = terminalWebglPool.acquire(() => {
          webglLease = null;
          disposeWebgl("pool-evicted");
        });
        terminal.loadAddon(addon);
        webglContextLoss = addon.onContextLoss(() => disposeWebgl("context-lost"));
        setTerminalRendererStatus(terminal, "webgl", "active");
      } catch (err: unknown) {
        disposeWebgl("unavailable");
        console.warn("[terminal] webgl unavailable:", err instanceof Error ? err.message : String(err));
      }
    });
    const onTextareaFocus = () => {
      webglLease?.touch();
      attachmentRef.current?.focus(true);
    };
    const onTextareaBlur = () => attachmentRef.current?.focus(false);
    terminal.textarea?.addEventListener("focus", onTextareaFocus);
    terminal.textarea?.addEventListener("blur", onTextareaBlur);
    fit.fit();
    const cached = (attachManagerProp ?? getAttachManager()).getCachedBuffer(snapshotKey);
    if (cached) terminal.write(cached);
    termRef.current = terminal;
    fitRef.current = fit;
    serializeRef.current = serialize;
    const nativeHistory = createTerminalNativeHistory({
      send: (frame) => attachmentRef.current?.scroll?.(frame),
      canWrite: () => nativeHistoryWriterRef.current,
      onState: () => gridPresentationRef.current?.schedule(),
    });
    nativeHistoryRef.current = nativeHistory;
    gridWriterRef.current = false;
    const presentation = createTerminalGridPresentation({
      host, nativeHistory, getTerminal: () => terminal,
      getConfiguredFontSize: () => latestAccountLookRef.current.font?.size ?? DESKTOP_TERMINAL_DEFAULTS.fontSize,
      allowScaling: () => !gridWriterRef.current,
      onScale: (scale) => { gridScaleRef.current = scale; },
      getParentScale: () => visualScaleRef.current,
    });
    gridPresentationRef.current = presentation;
    const onFontMetricsChange = () => presentation.schedule();
    document.fonts?.addEventListener("loadingdone", onFontMetricsChange);
    void document.fonts?.ready.then(onFontMetricsChange);

    let rafId: number | null = null;
    const observer = new ResizeObserver(() => {
      if (rafId !== null) cancelAnimationFrame(rafId);
      rafId = window.requestAnimationFrame(() => {
        rafId = null;
        const proposed = proposedTerminalDimensions(fit, terminal, host);
        sendSize(proposed);
        presentation.schedule();
        sendDisplayFacts();
      });
    });
    observer.observe(host);

    return () => {
      document.fonts?.removeEventListener("loadingdone", onFontMetricsChange);
      nativeHistory.dispose();
      nativeHistoryRef.current = null;
      presentation.dispose();
      gridPresentationRef.current = null;
      setTerminalContextMenu(null);
      hoveredLinkRef.current = null;
      removeMouseTrackingSelection();
      host.removeEventListener("mousedown", onTerminalPointer, true);
      host.removeEventListener("mousemove", onTerminalPointer, true);
      host.removeEventListener("mouseup", onTerminalPointer, true);
      host.removeEventListener("mouseup", onLinkMouseUp, true);
      host.removeEventListener("contextmenu", onTerminalContextMenu, true);
      terminal.textarea?.removeEventListener("focus", onTextareaFocus);
      terminal.textarea?.removeEventListener("blur", onTextareaBlur);
      host.ownerDocument.removeEventListener("selectionchange", onDocumentSelectionChange);
      linkProviderDisposable.dispose();
      selectionDisposable.dispose();
      osc52Disposable.dispose();
      confirmedSelectionRef.current = "";
      confirmedDomSelectionRef.current = "";
      extendedSelectionRef.current = "";
      observer.disconnect();
      if (rafId !== null) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
      const manager = (attachManagerProp ?? getAttachManager());
      try {
        manager.cacheBuffer(snapshotKey, serialize.serialize());
      } catch (err: unknown) {
        console.warn("[terminal] buffer snapshot failed:", err instanceof Error ? err.message : String(err));
      }
      if (manager.activeSessionName === sessionName) manager.detachActive();
      cancelWebgl();
      disposeWebgl();
      terminal.dispose();
      termRef.current = null;
      setSearch(null);
    };
  }, [attachManagerProp, copyTerminalTextWithFeedback, sendDisplayFacts, sendSize, sessionName, snapshotKey]);

  useEffect(() => {
    const terminal = termRef.current;
    if (!terminal) return;
    terminal.options.theme = terminalTheme;
    applyTerminalSurfaceTheme(terminal.element, terminalTheme.background);
    gridPresentationRef.current?.schedule();
    sendDisplayFacts();
  }, [sendDisplayFacts, terminalTheme]);

  // The account font, cursor and behavior (spec 2772 T5), applied live; when the
  // account look goes away the terminal returns to the desktop values.
  useEffect(() => {
    const terminal = termRef.current;
    if (!terminal) return;
    applyDesktopTerminalLook(terminal, { font: accountFont, cursor: accountCursor, scrollback: accountScrollback, optionAsMeta: accountOptionAsMeta });
    gridPresentationRef.current?.schedule();
  }, [accountFont, accountCursor, accountScrollback, accountOptionAsMeta]);

  // Attach lifecycle — only the active tab holds the live socket (L4).
  useEffect(() => {
    const terminal = termRef.current;
    const fit = fitRef.current;
    if (!terminal) return;
    if (!active) {
      terminal.blur();
      hoveredLinkRef.current = null;
      setTerminalContextMenu(null);
      return;
    }
    if (endedRef.current) return;

    const manager = (attachManagerProp ?? getAttachManager());
    const attachment = manager.attach(sessionName, {
      onState: (state) => {
        setSocketState(state);
        if (state !== "attached") { nativeHistoryRef.current?.attach(false); return; }
        // Attached: the program's colour and size queries are answered from this view.
        sentFactsRef.current = "";
        sendDisplayFacts();
        if (terminal.textarea && terminal.textarea.ownerDocument.activeElement === terminal.textarea) attachmentRef.current?.focus(true);
      },
      onNativeScroll: (state) => nativeHistoryRef.current?.update(state),
      onNativeScrollSupported: (supported) => nativeHistoryRef.current?.attach(supported),
      // xterm calls back once the chunk is parsed, which paces sources that wait for it.
      onOutput: (data, _seq, written) => terminal.write(data, written),
      onRepaint: () => terminal.reset(),
      onCanonicalSize: (size) => {
        if (terminal.cols !== size.cols || terminal.rows !== size.rows) {
          terminal.resize(size.cols, size.rows);
        }
        gridPresentationRef.current?.schedule();
      },
      onOwnershipChange: (ownership) => {
        nativeHistoryWriterRef.current = ownership === "writer";
        gridWriterRef.current = ownership === "writer";
        setLiveOwnership(ownership);
        gridPresentationRef.current?.schedule();
      },
      onGap: () => {
        terminal.clear();
        terminal.write(GAP_MARKER);
      },
      onExit: (code) => {
        endedRef.current = true;
        setExitCode(code);
        setSocketState("ended");
      },
    }, { cols: terminal.cols, rows: terminal.rows }, chatId);
    attachmentRef.current = attachment;
    const dataDisposable = terminal.onData((data) => {
      attachment.write(data);
    });
    const binaryDisposable = terminal.onBinary((data) => {
      attachment.writeBinary(data);
    });
    const proposed = proposedTerminalDimensions(fit, terminal, hostRef.current);
    sentSizeRef.current = null;
    sendSize(proposed);
    if (takesFocusRef.current) terminal.focus();

    return () => {
      dataDisposable.dispose();
      binaryDisposable.dispose();
      nativeHistoryRef.current?.attach(false);
      attachmentRef.current = null;
      if (manager.activeSessionName === sessionName) manager.detachActive();
    };
  }, [sessionName, chatId, active, leaseAttempt, attachManagerProp, sendSize, sendDisplayFacts]);

  // A pane that becomes the focused one takes the keyboard; attaching already focuses it the first time.
  const takesFocusRef = useRef(takesFocus);
  const surfaceRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const became = takesFocus && !takesFocusRef.current;
    takesFocusRef.current = takesFocus;
    if (!became) return;
    // A control of this view the person just clicked (its Find field) keeps the keyboard.
    const active = document.activeElement;
    const surface = surfaceRef.current;
    const onOwnControl = active instanceof HTMLElement && surface?.contains(active) && !active.classList.contains("xterm-helper-textarea");
    if (!onOwnControl) termRef.current?.focus();
  }, [takesFocus]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host || !active) return;
    let cancelled = false;
    copyOperationGenerationRef.current += 1;
    pasteOperationGenerationRef.current += 1;

    const isCurrentOperation = (
      operation: number,
      attachment: ActiveAttachment | null,
    ) => !cancelled
      && pasteOperationGenerationRef.current === operation
      && attachmentRef.current === attachment;
    const filesForEvent = (event: ClipboardEvent | DragEvent) => terminalPasteFiles(
      "clipboardData" in event ? event.clipboardData : event.dataTransfer,
    );

    const captureFiles = (event: ClipboardEvent | DragEvent) => {
      const files = filesForEvent(event);
      if (files.length === 0) return [];
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      return files;
    };

    const uploadAndPaste = async (
      files: ReturnType<typeof terminalPasteFiles>,
      kind: "image" | "file" = "image",
      operation = ++pasteOperationGenerationRef.current,
      initiatingAttachment = attachmentRef.current,
      feedbackSequence = ++clipboardOperationSequenceRef.current,
    ) => {
      const failureMessage = kind === "file" ? "File upload failed. Try again." : "Image paste failed. Try again.";
      if (files.length > MAX_TERMINAL_DROP_FILES) {
        if (isCurrentOperation(operation, initiatingAttachment)) {
          reportClipboardFailure(feedbackSequence, "Upload up to 8 files at a time.");
        }
        return;
      }
      const pasteLimit = sessionName.startsWith("local:") ? LOCAL_TERMINAL_PUT_MAX_BYTES : MAX_TERMINAL_PASTE_FILE_BYTES;
      if (files.some(({ file }) => file.size > pasteLimit)) {
        if (isCurrentOperation(operation, initiatingAttachment)) {
          reportClipboardFailure(feedbackSequence, `${kind === "file" ? "Files" : "Images"} are limited to ${pasteLimit / (1024 * 1024)} MB.`);
        }
        return;
      }
      if (!initiatingAttachment) {
        if (isCurrentOperation(operation, initiatingAttachment)) {
          reportClipboardFailure(feedbackSequence, kind === "file" ? "File upload is unavailable. Reconnect and try again." : "Image paste is unavailable. Reconnect and try again.");
        }
        return;
      }
      try {
        const paths = await Promise.all(files.map(async ({ file, mimeType }) => putTerminalPasteFile({
          sessionName, api: pasteApi, name: file.name, mimeType, size: file.size, kind,
          dataBase64: await terminalPasteFileBase64(file),
        })));
        if (paths.length === 0 || !isCurrentOperation(operation, initiatingAttachment)) return;
        const payload = bracketTerminalPaths(paths, sessionName.startsWith("local:") ? "local" : "cloud");
        if (payload === "\x1b[200~\x1b[201~") throw new Error("invalid terminal paste paths");
        initiatingAttachment.write(payload);
        reportClipboardSuccess(feedbackSequence);
      } catch (err: unknown) {
        console.warn(kind === "file" ? "[terminal] file upload failed" : "[terminal] image paste failed", {
          category: err instanceof DOMException ? err.name : "terminal-paste-error",
        });
        if (isCurrentOperation(operation, initiatingAttachment)) {
          reportClipboardFailure(feedbackSequence, failureMessage);
        }
      }
    };

    const pasteFromClipboard = async () => {
      const operation = ++pasteOperationGenerationRef.current;
      const feedbackSequence = ++clipboardOperationSequenceRef.current;
      const initiatingAttachment = attachmentRef.current;
      try {
        const copiedFiles = await readNativeTerminalClipboardFiles();
        if (!isCurrentOperation(operation, initiatingAttachment)) return;
        if (copiedFiles.length > 0) {
          await uploadAndPaste(copiedFiles, "file", operation, initiatingAttachment, feedbackSequence);
          return;
        }
      } catch (error: unknown) {
        if (isCurrentOperation(operation, initiatingAttachment)) {
          reportClipboardFailure(feedbackSequence, error instanceof NativeTerminalClipboardError
            ? error.message : "Copied files are unavailable. Copy them again and try again.");
        }
        return;
      }
      const clipboard = navigator.clipboard;
      if (!clipboard) {
        if (isCurrentOperation(operation, initiatingAttachment)) {
          reportClipboardFailure(feedbackSequence, "Clipboard paste is unavailable. Try again.");
        }
        return;
      }
      const clipboardWithOptionalRead = clipboard as Clipboard & {
        read?: () => Promise<ClipboardItems>;
      };
      if (typeof clipboardWithOptionalRead.read === "function") {
        try {
          const imageFiles = await readTerminalClipboardFiles(clipboardWithOptionalRead);
          if (imageFiles.length > 0) {
            if (!isCurrentOperation(operation, initiatingAttachment)) return;
            await uploadAndPaste(imageFiles, "image", operation, initiatingAttachment, feedbackSequence);
            return;
          }
        } catch (error: unknown) {
          console.warn("[terminal] clipboard image read unavailable", {
            category: error instanceof DOMException ? error.name : "clipboard-error",
          });
        }
      }
      if (!clipboard.readText) {
        if (isCurrentOperation(operation, initiatingAttachment)) {
          reportClipboardFailure(feedbackSequence, "Clipboard paste is unavailable. Try again.");
        }
        return;
      }
      try {
        const text = await clipboard.readText();
        if (!isCurrentOperation(operation, initiatingAttachment) || text.length === 0) return;
        const terminal = termRef.current;
        if (!terminal) return;
        terminal.paste(text);
        reportClipboardSuccess(feedbackSequence);
      } catch (error: unknown) {
        console.warn("[terminal] clipboard text read unavailable", {
          category: error instanceof DOMException ? error.name : "clipboard-error",
        });
        if (isCurrentOperation(operation, initiatingAttachment)) {
          reportClipboardFailure(feedbackSequence, "Clipboard paste failed. Try again.");
        }
      }
    };
    pasteClipboardRef.current = pasteFromClipboard;
    const uploadSelection = (files: File[]) => {
      termRef.current?.focus();
      void uploadAndPaste(files.map((file) => ({ file, mimeType: terminalDropMimeType(file) })), "file");
    };
    fileSelectionRef.current = uploadSelection;

    const onPaste = (event: ClipboardEvent) => {
      const files = captureFiles(event);
      if (files.length > 0) void uploadAndPaste(files);
    };
    const onDrag = captureTerminalFileDrag;
    const onDrop = (event: DragEvent) => {
      const files = terminalDropFiles(event.dataTransfer);
      if (files === null) {
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();
        pasteOperationGenerationRef.current += 1;
        reportClipboardFailure(++clipboardOperationSequenceRef.current, "Drop individual files only. Some items could not be read.");
        return;
      }
      if (files.length === 0) return;
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      void uploadAndPaste(files.map((file) => ({ file, mimeType: terminalDropMimeType(file) })), "file");
    };

    host.addEventListener("paste", onPaste, { capture: true });
    host.addEventListener("dragenter", onDrag, { capture: true });
    host.addEventListener("dragover", onDrag, { capture: true });
    host.addEventListener("drop", onDrop, { capture: true });
    return () => {
      cancelled = true;
      if (fileSelectionRef.current === uploadSelection) fileSelectionRef.current = () => undefined;
      copyOperationGenerationRef.current += 1;
      pasteOperationGenerationRef.current += 1;
      if (pasteClipboardRef.current === pasteFromClipboard) {
        pasteClipboardRef.current = async () => undefined;
      }
      host.removeEventListener("paste", onPaste, { capture: true });
      host.removeEventListener("dragenter", onDrag, { capture: true });
      host.removeEventListener("dragover", onDrag, { capture: true });
      host.removeEventListener("drop", onDrop, { capture: true });
    };
  }, [active, pasteApi, reportClipboardFailure, reportClipboardSuccess, sessionName]);

  const banner = (() => {
    if (liveOwnership === "observer") {
      return {
        text: "Live on another device.",
        action: <Button variant="primary" onClick={() => setLeaseAttempt((attempt) => attempt + 1)}>Continue here</Button>,
      };
    }
    if (socketState === "fatal") {
      return { text: "This session has ended on your computer.", action: onRecreate ? <Button variant="primary" onClick={onRecreate}>Start new session</Button> : null };
    }
    if (socketState === "ended") {
      return { text: exitCode !== null ? `Session exited (code ${exitCode}).` : "Session ended.", action: onRecreate ? <Button variant="primary" onClick={onRecreate}>Start new session</Button> : null };
    }
    if (socketState === "connection-lost") return { text: "Connection lost. Reconnecting…", action: null };
    return null;
  })();
  const clipboardError = clipboardFeedback?.message ?? null;
  // A find request opens the bar on the terminal that is on screen.
  const findOpen = active && findRequest > 0 && findOpenFor !== findRequest;
  useEffect(() => {
    const clear = (event: Event) => { if ((event as CustomEvent<string>).detail === sessionName) termRef.current?.clear(); };
    window.addEventListener(TERMINAL_CLEAR_SCROLLBACK, clear);
    return () => window.removeEventListener(TERMINAL_CLEAR_SCROLLBACK, clear);
  }, [sessionName]);

  return (
    <div
      ref={surfaceRef}
      className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden p-4"
      data-terminal-surface
      style={{ backgroundColor: terminalTheme.background, color: terminalTheme.foreground }}
    >
      {controlsHost === undefined ? <TerminalControls layers={DESKTOP_Z_INDEX} controls={controls} theme={terminalTheme}
        attachment={{ enabled: controls.enabled, onSelectFiles: selectFiles }} /> : controlsHost ? createPortal(
        <TerminalControls layers={DESKTOP_Z_INDEX} controls={controls} placement="header" showPrimaryPaneActions={showPrimaryPaneActions} theme={{ background: "var(--bg-surface)", foreground: "var(--text-primary)" }}
          attachment={{ enabled: controls.enabled, onSelectFiles: selectFiles }} />,
        controlsHost,
      ) : null}
      <div
        ref={hostRef}
        className="h-full min-h-0 w-full min-w-0 flex-1 overflow-hidden"
        data-terminal-viewport
        data-selectable
      />
      {findOpen && search ? (
        <TerminalFindBar search={search} request={findRequest} onClose={() => { setFindOpenFor(findRequest); termRef.current?.focus(); }} />
      ) : null}
      {clipboardError ? (
        <div className="pointer-events-none absolute inset-x-0 bottom-3 flex justify-center px-3" aria-live="polite">
          <span className="rounded-md px-3 py-1.5 text-xs" style={{ background: "var(--danger-muted)", color: "var(--danger-text)" }}>
            {clipboardError}
          </span>
        </div>
      ) : null}
      {active && liveOwnership === "writer" && (socketState === "connecting" || socketState === "reconnecting") ? (
        <div className="pointer-events-none absolute inset-x-0 top-0 flex justify-center pt-2" role="status" aria-live="polite">
          <span className="status-pulse rounded-full px-3 py-1 text-xs" style={{ background: "var(--bg-overlay)", color: "var(--text-secondary)" }}>
            {socketState === "connecting" ? "Connecting…" : "Reconnecting…"}
          </span>
        </div>
      ) : null}
      {banner ? (
        <div className="absolute inset-x-0 bottom-0 flex items-center justify-between gap-3 border-t px-4 py-2.5" role="status" aria-live="polite" style={{ background: "var(--bg-overlay)", borderColor: "var(--border-default)" }}>
          <span className="text-sm" style={{ color: "var(--text-secondary)" }}>{banner.text}</span>
          {banner.action}
        </div>
      ) : null}
      <TerminalLinkContextMenu
        menu={terminalContextMenu}
        onClose={closeTerminalContextMenu}
        onOpen={openDesktopTerminalLink}
        onCopy={(link) => copyTerminalTextWithFeedback(link.url)}
        onCopySelection={copyTerminalTextWithFeedback}
        onSelectAll={() => termRef.current?.selectAll()}
        onPaste={() => { void pasteClipboardRef.current(); }}
      />
    </div>
  );
}
