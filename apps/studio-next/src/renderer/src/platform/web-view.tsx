import { forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from "react";
import { host } from "./client";

/**
 * Electron `<webview>` for Browser tabs, the Preview panel and gateway apps. Only in the desktop
 * app (`host` present); web pages keep their iframes. The element is made by hand so its
 * `partition` is set before its `src` (Electron reads the partition once, at attach), and main
 * refuses any partition it didn't hand out (main/browser/index.ts, will-attach-webview).
 */

/** The bits of Electron's WebviewTag this app uses. */
interface WebviewElement extends HTMLElement {
  src: string;
  getURL(): string;
  loadURL(url: string): Promise<void>;
  reload(): void;
  stop(): void;
  goBack(): void;
  goForward(): void;
  canGoBack(): boolean;
  canGoForward(): boolean;
  getWebContentsId(): number;
}

export interface WebViewHandle {
  reload(): void;
  back(): void;
  forward(): void;
  /** For `host.browser.openDevTools`; null until the page is ready. */
  webContentsId(): number | null;
}

export type ConsoleLevel = "verbose" | "info" | "warning" | "error";

export interface WebViewProps {
  partition: string;
  src: string;
  title: string;
  className?: string;
  /** Popups and target=_blank: main turns them into Browser tabs (host.browser.onOpenTab). */
  allowPopups?: boolean;
  onLoading?(loading: boolean): void;
  /** The page moved (link, redirect, in-page navigation). */
  onNavigate?(url: string, nav: { canGoBack: boolean; canGoForward: boolean }): void;
  onTitle?(title: string): void;
  onConsole?(level: ConsoleLevel): void;
  /** A main-frame load failed (not counting aborts, e.g. a new navigation). */
  onFail?(description: string): void;
}

export const hasWebView = (): boolean => Boolean(host);

const LEVELS: readonly ConsoleLevel[] = ["verbose", "info", "warning", "error"];

/** What a console-message event's level means (Electron sends 0-3, newer builds send names). */
export function consoleLevel(value: unknown): ConsoleLevel {
  if (typeof value === "number") return LEVELS[value] ?? "info";
  return LEVELS.includes(value as ConsoleLevel) ? value as ConsoleLevel : "info";
}

export const WebView = forwardRef<WebViewHandle, WebViewProps>(function WebView(props, ref) {
  const box = useRef<HTMLDivElement>(null);
  const view = useRef<WebviewElement | null>(null);
  const ready = useRef(false);
  const latest = useRef(props);
  latest.current = props;
  const { partition, allowPopups = false } = props;

  useImperativeHandle(ref, () => ({
    reload: () => { if (ready.current) view.current?.reload(); },
    back: () => { if (ready.current && view.current?.canGoBack()) view.current.goBack(); },
    forward: () => { if (ready.current && view.current?.canGoForward()) view.current.goForward(); },
    webContentsId: () => (ready.current && view.current ? view.current.getWebContentsId() : null),
  }), []);

  // One element per partition; a new partition is a new page (Electron can't move a live page).
  useLayoutEffect(() => {
    const container = box.current;
    if (!container) return;
    const element = document.createElement("webview") as WebviewElement;
    element.setAttribute("partition", partition);
    if (allowPopups) element.setAttribute("allowpopups", "");
    element.setAttribute("title", latest.current.title);
    element.style.cssText = "position:absolute;inset:0;width:100%;height:100%;border:0;display:flex;";
    ready.current = false;
    const nav = () => ({ canGoBack: element.canGoBack(), canGoForward: element.canGoForward() });
    const on = (name: string, listener: (event: Event & Record<string, unknown>) => void) => element.addEventListener(name, listener as EventListener);
    on("dom-ready", () => { ready.current = true; });
    on("did-start-loading", () => latest.current.onLoading?.(true));
    on("did-stop-loading", () => latest.current.onLoading?.(false));
    on("did-navigate", (event) => { if (typeof event.url === "string") latest.current.onNavigate?.(event.url, nav()); });
    on("did-navigate-in-page", (event) => {
      if (event.isMainFrame !== false && typeof event.url === "string") latest.current.onNavigate?.(event.url, nav());
    });
    on("page-title-updated", (event) => { if (typeof event.title === "string") latest.current.onTitle?.(event.title.slice(0, 200)); });
    on("console-message", (event) => latest.current.onConsole?.(consoleLevel(event.level)));
    on("did-fail-load", (event) => {
      // -3 is ERR_ABORTED: a newer navigation replaced this one.
      if (event.isMainFrame === false || event.errorCode === -3) return;
      latest.current.onFail?.(typeof event.errorDescription === "string" ? event.errorDescription.slice(0, 120) : "Load failed");
    });
    element.setAttribute("src", latest.current.src);
    container.appendChild(element);
    view.current = element;
    return () => {
      ready.current = false;
      view.current = null;
      element.remove();
    };
  }, [partition, allowPopups]);

  // A new src from outside (the address bar) loads; the page's own navigations come back equal.
  const { src } = props;
  useEffect(() => {
    const element = view.current;
    if (!element) return;
    const current = ready.current ? element.getURL() : element.getAttribute("src");
    if (current === src) return;
    if (ready.current) element.loadURL(src).catch((error: unknown) => {
      // Aborted loads reject too; the did-fail-load listener reports real failures.
      if (!(error instanceof Error) || !/ERR_ABORTED/.test(error.message)) console.warn("[studio] webview load failed", error instanceof Error ? error.name : "UnknownError");
    });
    else element.setAttribute("src", src);
  }, [src]);

  // The webview fills this box; the box is positioned either way (absolute from the caller, else relative).
  const className = props.className ?? "";
  return <div ref={box} className={/\babsolute\b/.test(className) ? className : `relative ${className}`} />;
});

/**
 * A gateway app (Docs, Sheets, Calendar, Mail, Notes, games, ...) served from a computer, with the
 * same `window.MatrixOS` bridge Web Desktop gives it (files, data, Office home), answered in main.
 * Null on the web page, or for a slug/slot the bridge refuses.
 */
export function useAppFrame(app: string, computer: string | null, query: Record<string, string> = {}): { partition: string; src: string } | null {
  const queryKey = JSON.stringify(Object.entries(query).sort(([a], [b]) => a.localeCompare(b)));
  return useMemo(() => {
    if (!host) return null;
    const entries = JSON.parse(queryKey) as [string, string][];
    return host.apps.frame(app, computer ?? "primary", Object.fromEntries(entries));
  }, [app, computer, queryKey]);
}

/** The routed partition for a computer's Browser tabs (null = This Mac), or why it can't route. */
export function useBrowserPartition(computer: string | null): { partition: string | null; error: string | null } {
  const [state, setState] = useState<{ key: string; partition: string | null; error: string | null }>({ key: "", partition: null, error: null });
  const key = computer ?? "this-mac";
  useEffect(() => {
    if (!host) return;
    let live = true;
    host.browser.partitionFor(computer === "this-mac" ? null : computer).then(
      (partition) => { if (live) setState({ key, partition, error: null }); },
      (error: unknown) => {
        console.warn("[studio] browser partition refused", error instanceof Error ? error.name : "UnknownError");
        // The bridge's message is written for people (short, no provider or path detail).
        const message = error instanceof Error && error.message.length <= 200 ? error.message : "This computer can't open pages right now.";
        if (live) setState({ key, partition: null, error: message });
      },
    );
    return () => { live = false; };
  }, [computer, key]);
  return state.key === key ? { partition: state.partition, error: state.error } : { partition: null, error: null };
}
