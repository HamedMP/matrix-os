import type { TerminalScrollState } from "@matrix-os/contracts";
import { computeSoftGridLayout } from "./terminal-soft-grid.js";
import { createTerminalScrollbar } from "./terminal-scrollbar.js";
import { terminalContentExtent } from "./terminal-content-extent.js";
import { panTerminalGrid } from "./terminal-grid-wheel.js";

interface GridTerminal {
  element?: HTMLElement | null;
  focus?: () => void;
  cols: number;
  rows: number;
  options: { fontSize?: number; scrollback?: number; overviewRuler?: { width?: number } };
  onWriteParsed?: (listener: () => void) => { dispose(): void };
  onScroll?: (listener: () => void) => { dispose(): void };
  onKey?: (listener: (event: { key: string; domEvent: KeyboardEvent }) => void) => { dispose(): void };
  scrollToLine?: (line: number) => void;
  modes?: { mouseTrackingMode: "none" | "x10" | "vt200" | "drag" | "any" };
  buffer?: { active: { type?: string; baseY: number; viewportY: number; cursorX: number; cursorY: number;
    getLine?: (row: number) => { getCell(column: number): { getChars(): string; getWidth(): number; isBgDefault(): boolean; isInverse?: () => number } | undefined } | undefined;
  } };
}

type ChromiumWheelEvent = WheelEvent & { wheelDeltaX?: number; wheelDeltaY?: number };

const MAX_WHEEL_REPORTS = 32;
const APPLICATION_WHEEL_REPORT = /^\x1b(?:[\[O][AB]|\[<6[45];\d+;\d+M|\[M[`a][\x20-\xff]{2})$/;

function remainingWheelDelta(legacy: number | undefined, delta: number, remaining: number): number | undefined {
  return legacy === undefined ? undefined : delta === 0 ? 0 : legacy * remaining / delta;
}

interface GridPresentationOptions {
  host: HTMLElement;
  getTerminal: () => GridTerminal;
  getConfiguredFontSize: () => number;
  enabled?: () => boolean;
  allowScaling?: () => boolean;
  onScale?: (scale: number) => void;
  getParentScale?: () => number;
  nativeHistory?: { getState(): TerminalScrollState | null; scrollTo(line: number): void };
}

function pixels(value: string): number {
  return Number.parseFloat(value) || 0;
}

function dimension(element: HTMLElement, axis: "width" | "height"): number {
  return pixels(element.style[axis]) || (axis === "width" ? element.offsetWidth : element.offsetHeight);
}

/** FitAddon reads its parent's box; the presentation stage is not the viewport. */
export function measureTerminalViewport<T>(host: HTMLElement, root: HTMLElement | null | undefined, measure: () => T): T | undefined {
  if (!host.isConnected || host.clientWidth <= 0 || host.clientHeight <= 0) return undefined;
  const stage = root?.parentElement;
  if (!stage?.hasAttribute("data-terminal-grid-stage")) return measure();
  const width = stage.style.width;
  const height = stage.style.height;
  const scrollTop = host.scrollTop;
  const scrollLeft = host.scrollLeft;
  const style = getComputedStyle(host);
  try {
    stage.style.width = `${Math.max(0, host.clientWidth - pixels(style.paddingLeft) - pixels(style.paddingRight))}px`;
    stage.style.height = `${Math.max(0, host.clientHeight - pixels(style.paddingTop) - pixels(style.paddingBottom))}px`;
    return measure();
  } finally {
    stage.style.width = width;
    stage.style.height = height;
    // Measuring a smaller parent can synchronously clamp its scroll offsets.
    host.scrollTop = scrollTop;
    host.scrollLeft = scrollLeft;
  }
}

/** Measure writable viewport proposals at the configured font, not an observer's fitted font. */
export function measureTerminalGridDimensions<T>(
  host: HTMLElement, terminal: GridTerminal, configuredFontSize: number, measure: () => T,
): T | undefined {
  const previousFontSize = terminal.options.fontSize;
  try {
    if (previousFontSize !== configuredFontSize) terminal.options.fontSize = configuredFontSize;
    return measureTerminalViewport(host, terminal.element, measure);
  } finally {
    if (previousFontSize !== configuredFontSize) terminal.options.fontSize = previousFontSize;
  }
}

/** Local presentation only: never changes the server-owned rows or columns. */
export function createTerminalGridPresentation(options: GridPresentationOptions) {
  const { host } = options;
  let frame: number | null = null;
  let disposed = false;
  let stage: HTMLElement | null = null;
  let element: HTMLElement | null = null;
  let restoreStyle: Partial<CSSStyleDeclaration> | null = null;
  let restoreOverflowAnchor: string | null = null;
  let previousPan: { top: number; left: number } | null = null;
  let previousViewportHeight: number | null = null;
  let wheelPannedAway = false;
  let railPannedAway = false;
  let historyWasObserved = false;
  let pannedAfterViewportChange = false;
  let presentationScale = 1;
  let settledLayout: { metrics: number[]; layout: ReturnType<typeof computeSoftGridLayout> } | null = null;
  let scrollbar: ReturnType<typeof createTerminalScrollbar> | undefined;
  let scrollSubscription: { dispose(): void } | undefined;
  let keySubscription: { dispose(): void } | undefined;
  let visualCellHeight = 0;
  let liveContentHeight = 0;
  let contentGrid: { cols: number; rows: number } | undefined;
  let outputSubscription: { dispose(): void } | undefined;
  let wheelGesture: { mode: string; at: number; fraction: number } | undefined;
  let wheelReports = 1;

  const applicationWheelInput = (data: string): string =>
    wheelReports > 1 && APPLICATION_WHEEL_REPORT.test(data) ? data.repeat(wheelReports) : data;

  const onBlankMouseDown = (event: MouseEvent) => {
    if (event.button !== 0 || event.defaultPrevented || !element ||
      (event.target !== host && event.target !== stage)) return;
    options.getTerminal().focus?.();
    // Keep the browser's default focus action from blurring xterm afterward.
    event.preventDefault();
  };

  const markPannedAway = () => {
    wheelPannedAway = true;
    // A newer deliberate pan belongs to the changed viewport, not a queued
    // return to the preceding layout's bottom.
    pannedAfterViewportChange ||= previousViewportHeight !== null && host.clientHeight !== previousViewportHeight;
  };

  const onNavigation = () => {
    if (disposed || !stage) return;
    // New user navigation supersedes rail intent; an untagged state reply does
    // not. Following still waits for actual history to report the live bottom.
    if (scrollbar?.hasPendingIntent()) historyWasObserved = true;
    scrollbar?.cancelPending();
    railPannedAway = false;
  };
  const onNavigationKeyDown = (event: KeyboardEvent) => {
    // xterm handles Shift+PageUp/Down as local scrolling before its onKey event.
    if (event.shiftKey && (event.key === "PageUp" || event.key === "PageDown")) onNavigation();
  };

  const onWheel = (event: ChromiumWheelEvent & { matrixGridCorrected?: boolean }) => {
    if (event.matrixGridCorrected || event.defaultPrevented || !element || !stage || !(event.target instanceof Element) || !host.contains(event.target)) return;
    const parentScale = options.getParentScale?.() ?? 1;
    const scale = presentationScale * parentScale;
    if (!Number.isFinite(scale) || scale <= 0) return;
    const terminal = options.getTerminal();
    const mouse = terminal.modes?.mouseTrackingMode;
    const applicationWheel = terminal.buffer?.active.type === "alternate" || (mouse !== undefined && mouse !== "none");
    const plainWheel = event.cancelable && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey;
    if (!applicationWheel && plainWheel && event.deltaY) onNavigation();
    const mode = event.deltaMode;
    const rowHeight = visualCellHeight * parentScale;
    const rows = mode === WheelEvent.DOM_DELTA_LINE ? event.deltaY
      : mode === WheelEvent.DOM_DELTA_PAGE ? event.deltaY * terminal.rows : event.deltaY / rowHeight;
    let appSteps: number | undefined;
    if (applicationWheel && plainWheel && event.deltaY && Number.isFinite(rows)) {
      const modeKey = `${terminal.buffer?.active.type}/${mouse}/${mode}`;
      const priorFraction = wheelGesture?.mode === modeKey && event.timeStamp - wheelGesture.at < 200
        ? wheelGesture.fraction : 0;
      const total = rows + priorFraction;
      appSteps = Math.trunc(total);
      wheelGesture = { mode: modeKey, at: event.timeStamp, fraction: total - appSteps };
      if (appSteps === 0) {
        event.preventDefault();
        event.stopImmediatePropagation();
        return;
      }
    } else {
      wheelGesture = undefined;
    }
    // Route application-owned scrolling to xterm's mouse or cursor encoder
    // even when a clipped pane has outer overflow.
    const pan = applicationWheel
      ? { deltaX: event.deltaX, deltaY: event.deltaY, panned: false, verticalPanned: false }
      : panTerminalGrid(event, host, stage, contentGrid ?? terminal);
    if (pan.verticalPanned) {
      scrollbar?.cancelPending();
      railPannedAway = false;
      markPannedAway();
    }
    if (pan.panned) {
      event.preventDefault();
      event.stopImmediatePropagation();
      if (pan.deltaX === 0 && pan.deltaY === 0) return;
    }
    const overTerminal = element.contains(event.target);
    if (appSteps === undefined && scale === 1 && !pan.panned && overTerminal) return;
    const rect = element.getBoundingClientRect();
    // Content clipping must not turn the remaining viewport into a wheel dead
    // zone. Forward its gesture to xterm at a valid canonical-grid coordinate.
    const x = overTerminal ? event.clientX - rect.left : Math.max(0, Math.min(rect.width - 1, event.clientX - rect.left));
    const y = overTerminal ? event.clientY - rect.top : Math.max(0, Math.min(rect.height - 1, event.clientY - rect.top));
    const target = overTerminal ? event.target : element.querySelector(".xterm-screen") ?? element;
    const corrected = new WheelEvent("wheel", {
      bubbles: event.bubbles, cancelable: event.cancelable, composed: event.composed,
      view: event.view,
      clientX: rect.left + x / scale,
      clientY: rect.top + y / scale,
      screenX: event.screenX, screenY: event.screenY,
      deltaX: pan.deltaX, deltaY: appSteps === undefined ? pan.deltaY : Math.sign(appSteps),
      deltaZ: event.deltaZ, deltaMode: appSteps === undefined ? mode : WheelEvent.DOM_DELTA_LINE,
      ctrlKey: event.ctrlKey, altKey: event.altKey, shiftKey: event.shiftKey, metaKey: event.metaKey,
      button: event.button, buttons: event.buttons,
    });
    // Chromium supplies legacy deltas with the opposite sign on synthetic
    // wheels. xterm prefers them, so forward the real gesture's calibration.
    Object.defineProperties(corrected, {
      matrixGridCorrected: { value: true },
      wheelDeltaX: { value: remainingWheelDelta(event.wheelDeltaX, event.deltaX, pan.deltaX) },
      wheelDeltaY: { value: remainingWheelDelta(event.wheelDeltaY, event.deltaY, pan.deltaY) },
    });
    event.stopImmediatePropagation();
    // xterm encodes one report per event. Keep its exact button/key encoding
    // and repeat that report in one synchronous transport write.
    wheelReports = Math.min(MAX_WHEEL_REPORTS, Math.abs(appSteps ?? 1));
    try {
      target.dispatchEvent(corrected);
    } finally {
      wheelReports = 1;
    }
    // Synthetic events have no native scrolling default. Preserve the real
    // event's default unless xterm consumed the corrected wheel report.
    if (corrected.defaultPrevented) event.preventDefault();
  };

  const apply = () => {
    if (disposed || options.enabled?.() === false || host.clientWidth <= 0 || host.clientHeight <= 0) return;
    const terminal = options.getTerminal();
    const root = terminal.element;
    const screen = root?.querySelector<HTMLElement>(".xterm-screen");
    if (!root || !screen) return;
    const width = dimension(screen, "width");
    const height = dimension(screen, "height");
    if (width <= 0 || height <= 0) return;

    const fontSize = terminal.options.fontSize ?? options.getConfiguredFontSize();
    const configured = options.getConfiguredFontSize();
    const style = getComputedStyle(host);
    const viewportWidth = host.clientWidth - pixels(style.paddingLeft) - pixels(style.paddingRight);
    const viewportHeight = host.clientHeight - pixels(style.paddingTop) - pixels(style.paddingBottom);
    if (viewportWidth <= 0 || viewportHeight <= 0) return;
    // xterm reserves this gutter beside its screen for native scrollback.
    const gutter = terminal.scrollToLine && terminal.onScroll ? 0 : terminal.options.scrollback === 0 ? 0 : terminal.options.overviewRuler?.width || 14;
    // The account look pads the xterm element itself. Padding does not scale
    // with the font, so it is part of the clipped grid box but not of a cell.
    const rootStyle = getComputedStyle(root);
    const padTop = pixels(rootStyle.paddingTop);
    const padX = pixels(rootStyle.paddingLeft) + pixels(rootStyle.paddingRight);
    const padY = padTop + pixels(rootStyle.paddingBottom);
    const allowScaling = options.allowScaling?.() !== false;
    const metrics = [viewportWidth, viewportHeight, width, height, fontSize, configured, gutter, window.devicePixelRatio, Number(allowScaling), padX, padY];
    // Cell metrics are quantized: extrapolating the configured font from the
    // last fitted font can alternate between two sizes on every output batch.
    // Reuse the fitted result until the viewport, grid, or font metrics change.
    const layout = settledLayout?.metrics.every((value, index) => value === metrics[index])
      ? settledLayout.layout
      : computeSoftGridLayout({
        viewportWidth: allowScaling ? viewportWidth : Math.max(viewportWidth, width * configured / fontSize + gutter + padX),
        viewportHeight: allowScaling ? viewportHeight : Math.max(viewportHeight, height * configured / fontSize + padY),
        gridWidth: width * configured / fontSize + gutter + padX,
        gridHeight: height * configured / fontSize + padY,
        configuredFontSize: configured,
        minimumReadableFontSize: 10,
        devicePixelRatio: window.devicePixelRatio,
      });
    const buffer = terminal.buffer?.active;
    const nativeHistory = options.nativeHistory?.getState();
    const live = buffer && buffer.viewportY >= buffer.baseY && (!nativeHistory || nativeHistory.below === 0);
    if (!live) historyWasObserved = true;
    else if (historyWasObserved && !scrollbar?.hasPendingIntent()) {
      // An acknowledged return from history is authoritative, including
      // keyboard/wheel navigation and native history replies. An older bottom
      // reply cannot acknowledge a newer rail target queued behind it.
      historyWasObserved = false;
      scrollbar?.cancelPending();
      railPannedAway = false;
      wheelPannedAway = false;
      if (previousPan) previousPan.top = host.scrollTop;
    }
    const content = terminalContentExtent(terminal);
    // Resume following at the bottom only when the cursor is already visible.
    // A native redraw with a prompt above the viewport must not undo a pan.
    const cursorTop = buffer && stage ? padTop * presentationScale + buffer.cursorY * visualCellHeight : -1;
    // Scroll events are queued. A resize can precede the frame acknowledging
    // a return to the bottom, so also check the last presented viewport's
    // bottom against the still-existing stage before replacing its layout.
    const unchangedGrid = settledLayout?.metrics.every((value, index) =>
      index === 1 || value === metrics[index]) &&
      contentGrid?.rows === content.rows && contentGrid.cols === content.cols;
    const bottomViewportHeight = unchangedGrid && !pannedAfterViewportChange && previousViewportHeight !== null
      ? Math.max(host.clientHeight, previousViewportHeight) : host.clientHeight;
    if (live && !railPannedAway && wheelPannedAway && host.scrollTop >= host.scrollHeight - bottomViewportHeight - 0.01 && cursorTop >= host.scrollTop) {
      wheelPannedAway = false;
      if (previousPan) previousPan.top = host.scrollTop;
    }
    const followY = live && !wheelPannedAway && (!previousPan || Math.abs(host.scrollTop - previousPan.top) <= 1);

    if (!stage) {
      // Presentation owns outer panning; browser anchoring during xterm font
      // measurement must not move its explicitly restored reading position.
      restoreOverflowAnchor = host.style.overflowAnchor;
      host.style.overflowAnchor = "none";
      // xterm emits once per parsed write batch; RAF coalesces output bursts.
      outputSubscription = terminal.onWriteParsed?.(schedule);
      scrollSubscription = terminal.onScroll?.(schedule);
      keySubscription = terminal.onKey?.(onNavigation);
      host.addEventListener("mousedown", onBlankMouseDown);
      host.addEventListener("keydown", onNavigationKeyDown, true);
      host.addEventListener("scroll", schedule);
      host.addEventListener("wheel", onWheel, { capture: true, passive: false });
      element = root;
      restoreStyle = {
        position: root.style.position, width: root.style.width, height: root.style.height,
        boxSizing: root.style.boxSizing, top: root.style.top, left: root.style.left,
        transform: root.style.transform, transformOrigin: root.style.transformOrigin,
      };
      stage = document.createElement("div");
      stage.dataset.terminalGridStage = "true";
      // Transforms do not shrink layout overflow. Clip the unscaled box inside
      // a stage whose real dimensions match the visual grid, so pan limits do.
      // Unlike hidden, clip cannot scroll when Chromium reveals xterm's
      // focused textarea; all deliberate panning belongs to the outer host.
      Object.assign(stage.style, { position: "relative", overflow: "clip", flexShrink: "0" });
      root.before(stage);
      // Attachment may already have focused xterm before the first layout frame.
      if (root.isConnected && "moveBefore" in stage && typeof stage.moveBefore === "function") {
        stage.moveBefore(root, null);
      } else {
        const doc = root.ownerDocument;
        const focused = doc.activeElement;
        const hadFocus = focused instanceof HTMLElement && root.contains(focused);
        stage.append(root);
        if (hadFocus && doc.activeElement === doc.body) focused.focus({ preventScroll: true });
      }
    }
    if (Math.abs(fontSize - layout.fontSize) > 0.01) terminal.options.fontSize = layout.fontSize;
    // Use measured cell metrics after font changes; glyph metrics are rounded
    // by the renderer, so multiplying the old size alone can clip a final row.
    const screenWidth = dimension(screen, "width");
    const screenHeight = dimension(screen, "height");
    const gridWidth = screenWidth + gutter + padX;
    const gridHeight = screenHeight + padY;
    settledLayout = {
      metrics: [viewportWidth, viewportHeight, screenWidth, screenHeight, layout.fontSize, configured, gutter, window.devicePixelRatio, Number(allowScaling), padX, padY],
      layout,
    };
    const scale = Math.min(layout.scale, Math.max(
      Math.min(1, viewportWidth / gridWidth, viewportHeight / gridHeight),
      Math.min(configured, 10) / layout.fontSize,
    ));
    visualCellHeight = screenHeight * scale / terminal.rows;
    contentGrid = content;
    liveContentHeight = padY * scale + visualCellHeight * (buffer && buffer.viewportY !== buffer.baseY
      ? terminalContentExtent(terminal, buffer.baseY).rows : content.rows);
    const visualWidth = (screenWidth * content.cols / terminal.cols + gutter + padX) * scale;
    const visualHeight = padY * scale + visualCellHeight * content.rows;
    Object.assign(root.style, {
      // border-box: the padded root is exactly the box the stage sizes and clips.
      position: "absolute", top: "0", left: "0", boxSizing: "border-box", width: `${gridWidth}px`, height: `${gridHeight}px`,
      transformOrigin: "top left", transform: `scale(${scale})`,
    });
    stage.style.width = `${visualWidth}px`;
    stage.style.height = `${visualHeight}px`;
    host.style.overflowX = visualWidth > viewportWidth + 0.5 ? "auto" : "hidden";
    host.style.overflowY = visualHeight > viewportHeight + 0.5 ? "auto" : "hidden";
    options.onScale?.(scale);
    presentationScale = scale;
    // A newly visible native scrollbar consumes space on the other axis.
    const visibleWidth = host.clientWidth - pixels(style.paddingLeft) - pixels(style.paddingRight);
    const visibleHeight = host.clientHeight - pixels(style.paddingTop) - pixels(style.paddingBottom);

    const panToCell = (position: number, start: number, end: number, viewport: number, max: number) =>
      Math.max(0, Math.min(max, end > position + viewport ? end - viewport : start < position ? start : position));
    if (followY && buffer) {
      const cell = visualCellHeight;
      const top = padTop * scale;
      host.scrollTop = panToCell(host.scrollTop, top + buffer.cursorY * cell, top + (buffer.cursorY + 1) * cell,
        visibleHeight, Math.max(0, visualHeight - visibleHeight));
    } else if (visualHeight <= visibleHeight) host.scrollTop = 0;
    if (visualWidth <= visibleWidth) host.scrollLeft = 0;
    previousPan = {
      top: followY || visualHeight <= visibleHeight ? host.scrollTop : previousPan?.top ?? host.scrollTop,
      // Horizontal movement is always deliberate. Never chase the live cursor,
      // which made narrow observers appear to drift sideways as output arrived.
      left: host.scrollLeft,
    };
    previousViewportHeight = host.clientHeight;
    pannedAfterViewportChange = false;
    if (!scrollbar && terminal.buffer && terminal.scrollToLine && terminal.onScroll && host.parentElement) {
      scrollbar = createTerminalScrollbar({ host, root, nativeHistory: options.nativeHistory, terminal: {
        buffer: terminal.buffer, scrollToLine: terminal.scrollToLine.bind(terminal), onScroll: terminal.onScroll.bind(terminal),
      }, getCellHeight: () => visualCellHeight, getTailHeight: () => liveContentHeight, onPan: (atBottom) => {
        // xterm animates history scrolls: its buffer can still report live
        // while a new rail gesture already owns the reading position.
        railPannedAway = !atBottom;
        markPannedAway();
        if (atBottom) {
          wheelPannedAway = false;
          if (previousPan) previousPan.top = host.scrollTop;
        }
      }, onReceiptFailed: () => { railPannedAway = false; } });
    }
    scrollbar?.sync();
    if (visibleWidth !== viewportWidth || visibleHeight !== viewportHeight) schedule();
  };

  const schedule = () => {
    if (disposed || frame !== null) return;
    frame = requestAnimationFrame(() => { frame = null; apply(); });
  };
  const reset = () => {
    scrollbar?.dispose();
    scrollbar = undefined;
    railPannedAway = false;
    historyWasObserved = false;
    wheelGesture = undefined;
    scrollSubscription?.dispose();
    keySubscription?.dispose();
    keySubscription = undefined;
    scrollSubscription = undefined;
    outputSubscription?.dispose();
    outputSubscription = undefined;
    host.removeEventListener("mousedown", onBlankMouseDown);
    host.removeEventListener("keydown", onNavigationKeyDown, true);
    host.removeEventListener("scroll", schedule);
    host.removeEventListener("wheel", onWheel, true);
    if (element && restoreStyle) Object.assign(element.style, restoreStyle);
    if (stage && element?.parentElement === stage) stage.replaceWith(element);
    else stage?.remove();
    stage = null;
    element = null;
    restoreStyle = null;
    if (restoreOverflowAnchor !== null) host.style.overflowAnchor = restoreOverflowAnchor;
    restoreOverflowAnchor = null;
    previousPan = null;
    previousViewportHeight = null;
    wheelPannedAway = false;
    pannedAfterViewportChange = false;
    settledLayout = null;
    host.style.overflowX = "hidden";
    host.style.overflowY = "hidden";
    options.onScale?.(1);
    presentationScale = 1;
  };
  return {
    schedule, reset, applicationWheelInput,
    dispose() {
      disposed = true;
      host.removeEventListener("wheel", onWheel, true);
      if (frame !== null) cancelAnimationFrame(frame);
      frame = null;
      reset();
    },
  };
}
