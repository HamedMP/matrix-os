import { ArrowLeft, ExternalLink, Globe, Lock, LockOpen, Monitor, RotateCw, SquareTerminal } from "lucide-react";
import { useRef, useState, type FormEvent } from "react";
import { EmptyState, ErrorBanner, Icon, IconButton, InfoTip } from "@matrix-os/studio-ui";
import { host } from "@/platform/client";
import { formatKeys, IS_MAC } from "@/platform/keys";
import { notify } from "@/platform/notifications";
import { useComputers } from "@/platform/use-computers";
import { useBrowserPartition, WebView, type WebViewHandle } from "@/platform/web-view";
import { useWorkspace } from "@/platform/workspace";
import { displayUrl, isSecure, normalizeAddress, sandboxFor } from "@/features/files/browser-model";
import { isDevServer, usePreview } from "./model";
import { PortRow } from "./PortsPopover";
import { useComputerPorts, usePreviewComputer } from "./ports";

/**
 * Right panel · Preview (Figma 3b.15 `3097:51391`, 480 px): back, reload, the address with its
 * "dev server" hint, open in a tab, open in your browser; the page; the console line.
 * Desktop app: the page loads through the computer (routed `<webview>`), so `localhost:5173` is
 * that computer's dev server. Web page: a sandboxed frame on this device.
 */
export function PreviewPanel() {
  const computer = usePreviewComputer();
  const { computers } = useComputers();
  const label = computer === "this-mac" ? "This Mac" : computers.find((candidate) => candidate.slot === computer)?.label ?? "this computer";
  const url = usePreview((state) => state.urls[computer] ?? "");
  const ports = useComputerPorts(computer)?.ports ?? [];
  const setUrl = usePreview((state) => state.setUrl);
  const { partition, error: routeError } = useBrowserPartition(host ? computer : null);
  const [draft, setDraft] = useState<string | null>(null);
  const [canGoBack, setCanGoBack] = useState(false);
  const [counts, setCounts] = useState({ errors: 0, warnings: 0 });
  const [loadError, setLoadError] = useState<string | null>(null);
  const [frameKey, setFrameKey] = useState(0);
  const view = useRef<WebViewHandle>(null);
  const field = useRef<HTMLInputElement>(null);
  const openKeys = formatKeys("mod+enter", IS_MAC);

  const go = (event?: FormEvent) => {
    event?.preventDefault();
    const next = normalizeAddress(draft ?? displayUrl(url));
    if (!next) { notify({ id: "preview-address", tone: "warning", title: "Use an http or https address" }); return; }
    setDraft(null);
    setLoadError(null);
    setCounts({ errors: 0, warnings: 0 });
    if (next === url) reload();
    else setUrl(computer, next);
    field.current?.blur();
  };

  const reload = () => {
    setLoadError(null);
    if (host) view.current?.reload();
    else setFrameKey((key) => key + 1);
  };

  const openInTab = () => {
    if (!url) return;
    useWorkspace.getState().openTab({ kind: "browser", title: "Preview", computer, params: { url } });
  };

  const openConsole = () => {
    const id = view.current?.webContentsId();
    if (!host || !id) { openInTab(); return; }
    void host.browser.openDevTools(id, "bottom").then((opened) => {
      if (!opened) notify({ id: "preview-devtools", tone: "warning", title: "DevTools didn’t open", body: "Reload the page and try again." });
    });
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex h-10 shrink-0 items-center gap-0.5 border-b border-border-default px-1.5">
        <IconButton icon={ArrowLeft} label="Back" disabled={!host || !canGoBack} onClick={() => view.current?.back()} />
        <IconButton icon={RotateCw} label="Reload" disabled={!url} onClick={reload} />
        <form onSubmit={go} className="flex h-7 min-w-0 flex-1 items-center gap-1.5 rounded-md bg-surface-hover px-2 focus-within:ring-1 focus-within:ring-ring">
          <Icon icon={!url || isSecure(url) ? Lock : LockOpen} size={12} className="shrink-0 text-text-muted" />
          <input
            ref={field}
            aria-label="Preview address"
            value={draft ?? displayUrl(url)}
            placeholder="localhost:5173"
            spellCheck={false}
            onFocus={(event) => { setDraft(displayUrl(url)); event.target.select(); }}
            onBlur={() => setDraft(null)}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") { setDraft(null); event.currentTarget.blur(); }
              else if (event.key === "Enter" && (IS_MAC ? event.metaKey : event.ctrlKey)) { event.preventDefault(); openInTab(); }
            }}
            className="type-small min-w-0 flex-1 bg-transparent text-text-primary outline-none placeholder:text-text-faint"
          />
          {url && isDevServer(url) ? <span className="type-caption shrink-0 text-text-faint">dev server</span> : null}
        </form>
        <IconButton icon={Monitor} label={`Open in a tab (${openKeys})`} disabled={!url} onClick={openInTab} />
        <IconButton icon={ExternalLink} label="Open in your browser" disabled={!url} onClick={() => window.open(url, "_blank", "noopener,noreferrer")} />
      </div>

      <div className="relative min-h-0 flex-1 bg-surface-base">
        {!url && ports.length > 0 ? (
          <div className="absolute inset-0 overflow-y-auto p-2" aria-label={`Dev servers on ${label}`}>
            <div className="type-caption-medium flex items-center gap-1 px-2 pt-1 pb-1.5 text-text-muted">
              Dev servers on {label}
              <InfoTip label="Ports">Programs listening on {label}. Pick one to preview it, or type any address above.</InfoTip>
            </div>
            {ports.map((port) => (
              <PortRow key={port.port} port={port} computerLabel={label} onPreview={() => { setLoadError(null); setUrl(computer, port.url); }} />
            ))}
          </div>
        ) : !url ? (
          <EmptyState
            className="absolute inset-0 m-auto h-fit"
            icon={Globe}
            title="Preview a dev server"
            description={(
              <span className="inline-flex items-center gap-1">
                Type its address above.
                <InfoTip label="Where pages load">{host ? `Pages load through ${label}, so localhost is its own dev server.` : "This web page loads pages from this device. The desktop app loads them through your computer."}</InfoTip>
              </span>
            )}
          />
        ) : host ? (
          routeError ? (
            <div className="p-3"><ErrorBanner message={routeError} /></div>
          ) : partition ? (
            <>
              <WebView
                ref={view}
                partition={partition}
                src={url}
                title="Preview"
                className="absolute inset-0"
                onNavigate={(next, nav) => { setCanGoBack(nav.canGoBack); if (next !== url) setUrl(computer, next); }}
                onConsole={(level) => setCounts((current) => (level === "error" ? { ...current, errors: current.errors + 1 } : level === "warning" ? { ...current, warnings: current.warnings + 1 } : current))}
                onFail={setLoadError}
              />
              {loadError ? <div className="absolute inset-x-0 top-0 p-3"><ErrorBanner message={`Nothing answered at ${displayUrl(url)}. Is the dev server running?`} /></div> : null}
            </>
          ) : null
        ) : (
          <iframe
            key={`${url}#${frameKey}`}
            title="Preview"
            src={url}
            {...(sandboxFor(url, location.origin) === undefined ? {} : { sandbox: sandboxFor(url, location.origin) })}
            referrerPolicy="no-referrer"
            className="absolute inset-0 size-full border-0 bg-surface-base"
          />
        )}
      </div>

      <button
        type="button"
        onClick={openConsole}
        disabled={!url}
        className="flex h-[30px] shrink-0 items-center gap-2 border-t border-border-default bg-surface-sunken px-2.5 text-left disabled:cursor-default"
      >
        <Icon icon={SquareTerminal} size={12} className="shrink-0 text-text-muted" />
        <span className="type-caption-medium text-text-muted">Console</span>
        <span className="type-caption text-text-faint">{host ? `${counts.errors} errors · ${counts.warnings} warnings` : "In the desktop app"}</span>
        <span className="flex-1" />
        <span className="type-caption text-text-faint">Opens in a tab with {openKeys}</span>
      </button>
    </div>
  );
}
