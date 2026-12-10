import { ArrowLeft, ArrowRight, Download, ExternalLink, Globe, Lock, LockOpen, Monitor, PanelBottom, PenLine, Puzzle, RotateCw, Send, SquareTerminal } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Button, EmptyState, ErrorBanner, Icon, IconButton, InfoTip, Popover, Textarea, ViaChip } from "@matrix-os/studio-ui";
import { host } from "@/platform/client";
import type { SurfaceProps } from "@/platform/feature";
import { notify } from "@/platform/notifications";
import { useComputers } from "@/platform/use-computers";
import { useBrowserPartition, WebView, type WebViewHandle } from "@/platform/web-view";
import { useWorkspace } from "@/platform/workspace";
import { displayUrl, isSecure, normalizeAddress, sandboxFor, titleForUrl } from "./browser-model";
import { historyBack, historyForward, historyPush, initialHistory, type History } from "./model";
import { openChatAbout, openFilesTab } from "./open";

type DevtoolsTab = "network" | "console" | "elements" | "application";
const DEVTOOLS: ReadonlyArray<{ id: DevtoolsTab; label: string }> = [
  { id: "network", label: "Network" },
  { id: "console", label: "Console" },
  { id: "elements", label: "Elements" },
  { id: "application", label: "Application" },
];

interface NetworkLine { id: number; method: string; path: string; status: string; time: string; via: string }
const MAX_LOG = 200;
const LOCAL = "this-mac";

const pathOf = (url: string) => {
  const parsed = URL.parse(url);
  return parsed ? `${parsed.pathname}${parsed.search}` : url;
};

/**
 * Browser (Figma 71 · 37.1) as a Studio tab: back/forward/reload, the URL bar with its via chip,
 * annotate, extensions, downloads, open-in-window and the devtools drawer.
 *
 * Desktop app: the page is a `<webview>` in the tab's computer's partition, so every request and
 * DNS lookup goes through that computer (`localhost:5173` is the computer's dev server); This Mac
 * uses its own browser. Devtools reads the route's network log and opens real Chromium DevTools.
 * Web page (captures): a sandboxed frame on this device.
 */
export function BrowserSurface({ tab, active }: SurfaceProps) {
  const updateTab = useWorkspace((state) => state.updateTab);
  const { computers } = useComputers();
  const slot = tab.computer ?? "primary";
  const computer = computers.find((candidate) => candidate.slot === slot);
  const native = Boolean(host);
  const routed = native && slot !== LOCAL;
  const { partition, error: routeError } = useBrowserPartition(native ? slot : null);
  const initialUrl = typeof tab.params.url === "string" ? tab.params.url : "";
  const [history, setHistory] = useState<History>(() => initialHistory(initialUrl));
  const url = history.stack[history.index] ?? "";
  const [draft, setDraft] = useState(displayUrl(initialUrl));
  const [editing, setEditing] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const [devtools, setDevtools] = useState(tab.params.devtools === true);
  const [devtoolsTab, setDevtoolsTab] = useState<DevtoolsTab>("network");
  const [log, setLog] = useState<NetworkLine[]>([]);
  const [loading, setLoading] = useState(false);
  const [pageTitle, setPageTitle] = useState<string | null>(null);
  const [nav, setNav] = useState({ canGoBack: false, canGoForward: false });
  const [consoleCounts, setConsoleCounts] = useState({ errors: 0, warnings: 0 });
  const [loadError, setLoadError] = useState<string | null>(null);
  const [annotate, setAnnotate] = useState(false);
  const [note, setNote] = useState("");
  const [extensions, setExtensions] = useState(false);
  const addressRef = useRef<HTMLInputElement>(null);
  const annotateAnchor = useRef<HTMLButtonElement>(null);
  const extensionsAnchor = useRef<HTMLButtonElement>(null);
  const view = useRef<WebViewHandle>(null);
  const started = useRef(0);
  const nextLine = useRef(1);
  const via = native ? (routed ? computer?.label ?? "your computer" : "this Mac") : "this device";

  useEffect(() => {
    if (!editing) setDraft(displayUrl(url));
    updateTab(tab.id, { title: pageTitle ?? titleForUrl(url), params: { ...tab.params, url, devtools } });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- params are written here, not read
  }, [url, devtools, pageTitle, tab.id, updateTab]);

  const logged = useRef("");
  useEffect(() => {
    // One line per navigation, even when effects run twice (React StrictMode in dev).
    const key = `${url}#${reloadKey}`;
    if (!url || logged.current === key) return;
    logged.current = key;
    started.current = performance.now();
    setLoading(true);
    setLog((lines) => [...lines, { id: nextLine.current++, method: "GET", path: pathOf(url), status: "…", time: "", via }].slice(-MAX_LOG));
  }, [url, reloadKey, via]);

  // Routed tabs: the route's own log (every request the page made, with status and the computer it went through).
  useEffect(() => {
    if (!routed || !devtools || !active || devtoolsTab !== "network" || !host) return;
    let live = true;
    const read = () => {
      host!.browser.networkLog(slot).then((entries) => {
        if (!live) return;
        setLog(entries.slice(-MAX_LOG).map((entry, index) => ({
          id: index + 1, method: entry.method, path: pathOf(entry.url), via: entry.via,
          status: entry.status === null ? entry.error ?? "failed" : String(entry.status), time: "",
        })));
      }, (error: unknown) => console.warn("[browser] network log failed", error instanceof Error ? error.name : "UnknownError"));
    };
    read();
    const timer = setInterval(read, 1500);
    return () => { live = false; clearInterval(timer); };
  }, [routed, devtools, active, devtoolsTab, slot]);

  useEffect(() => { if (active && !url) addressRef.current?.focus(); }, [active, url]);

  const navigate = (event?: FormEvent) => {
    event?.preventDefault();
    const next = normalizeAddress(draft);
    if (!next) { notify({ tone: "warning", title: "That address can’t open here", body: "Use an http or https address." }); return; }
    setEditing(false);
    setLoadError(null);
    if (next === url) reload();
    else { setPageTitle(null); setHistory((previous) => historyPush(previous, next)); }
    addressRef.current?.blur();
  };

  const reload = () => {
    setLoadError(null);
    if (native) view.current?.reload();
    setReloadKey((key) => key + 1);
  };

  const onLoaded = () => {
    setLoading(false);
    const ms = Math.round(performance.now() - started.current);
    setLog((lines) => lines.map((line, index) => (index === lines.length - 1 && line.status === "…" ? { ...line, status: "200", time: `${ms} ms` } : line)));
  };

  const sendNote = () => {
    const text = note.trim();
    setAnnotate(false);
    setNote("");
    if (!text) return;
    openChatAbout(slot, url);
    notify({ tone: "info", title: "Opened a chat about this page", body: text.slice(0, 140) });
  };

  const openDevTools = () => {
    const id = view.current?.webContentsId();
    if (!host || !id) { notify({ tone: "info", title: "Open a page first" }); return; }
    void host.browser.openDevTools(id, "bottom").then((opened) => {
      if (!opened) notify({ tone: "warning", title: "DevTools didn’t open", body: "Reload the page and try again." });
    });
  };

  const sandbox = url ? sandboxFor(url, location.origin) : undefined;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* Toolbar (3149:103688) */}
      <div className="flex h-[43px] shrink-0 items-center gap-1 border-b border-border-default px-2">
        <IconButton icon={ArrowLeft} label="Back" disabled={native ? !nav.canGoBack : history.index === 0} onClick={() => (native ? view.current?.back() : setHistory(historyBack))} />
        <IconButton icon={ArrowRight} label="Forward" disabled={native ? !nav.canGoForward : history.index >= history.stack.length - 1} onClick={() => (native ? view.current?.forward() : setHistory(historyForward))} />
        <IconButton icon={RotateCw} label="Reload" disabled={!url} onClick={reload} />
        <form onSubmit={navigate} className="flex h-[30px] min-w-0 flex-1 items-center gap-2 rounded-md bg-surface-sunken px-2.5 focus-within:ring-1 focus-within:ring-ring">
          <Icon icon={!url || isSecure(url) ? Lock : LockOpen} size={14} className="shrink-0 text-text-muted" />
          <input
            ref={addressRef}
            aria-label="Address"
            value={draft}
            placeholder="Search or enter an address"
            spellCheck={false}
            onFocus={(event) => { setEditing(true); event.target.select(); }}
            onBlur={() => { setEditing(false); setDraft(displayUrl(url)); }}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => { if (event.key === "Escape") { setDraft(displayUrl(url)); event.currentTarget.blur(); } }}
            className="type-body min-w-0 flex-1 bg-transparent text-text-primary outline-none placeholder:text-text-faint"
          />
          {url ? <ViaChip icon={Monitor} label={`via ${via}`} /> : null}
          {url && !native ? <InfoTip label="About routing">Pages load from this device here. The desktop app routes each tab through its computer.</InfoTip> : null}
        </form>
        <IconButton ref={annotateAnchor} icon={PenLine} label="Annotate this page" disabled={!url} aria-haspopup="dialog" aria-expanded={annotate} onClick={() => setAnnotate((open) => !open)} />
        <IconButton ref={extensionsAnchor} icon={Puzzle} label="Extensions" aria-haspopup="dialog" aria-expanded={extensions} onClick={() => setExtensions((open) => !open)} />
        <IconButton icon={Download} label="Downloads" onClick={() => openFilesTab(slot === LOCAL ? "primary" : slot, "folder:Downloads")} />
        <IconButton icon={ExternalLink} label="Open in a window" disabled={!url} onClick={() => window.open(url, "_blank", "noopener,noreferrer")} />
        <IconButton icon={PanelBottom} label={devtools ? "Hide devtools" : "Show devtools"} active={devtools} onClick={() => setDevtools((open) => !open)} />
      </div>

      <Popover anchor={annotateAnchor} open={annotate} onClose={() => setAnnotate(false)} label="Annotate" align="end" width={300}>
        <div className="flex flex-col gap-2 p-1.5">
          <span className="type-small-medium text-text-primary">What should change on this page?</span>
          <Textarea autoFocus value={note} onChange={(event) => setNote(event.target.value)} placeholder="The cards need more spacing" onKeyDown={(event) => { if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) sendNote(); }} />
          <div className="flex justify-end">
            <Button size="sm" variant="primary" icon={Send} disabled={!note.trim()} onClick={sendNote}>Send to an agent</Button>
          </div>
        </div>
      </Popover>
      <Popover anchor={extensionsAnchor} open={extensions} onClose={() => setExtensions(false)} label="Extensions" align="end" width={260}>
        <div className="flex flex-col gap-1 p-2">
          <span className="type-small-medium text-text-primary">No extensions</span>
          <span className="type-small text-text-muted">Password managers and other extensions run in your own browser.</span>
        </div>
      </Popover>

      <div className="flex min-h-0 flex-1 flex-col">
        <div className="relative min-h-0 flex-1 bg-surface-base">
          {!url ? (
            <EmptyState className="absolute inset-0 m-auto h-fit" icon={Globe} title="New tab" description="Type an address or a search above." />
          ) : native ? (
            routeError ? (
              <div className="p-4"><ErrorBanner message={routeError} /></div>
            ) : partition ? (
              <>
                <WebView
                  ref={view}
                  partition={partition}
                  src={url}
                  title={pageTitle ?? titleForUrl(url)}
                  allowPopups
                  className="absolute inset-0"
                  onLoading={(busy) => { if (busy) setLoading(true); else onLoaded(); }}
                  onNavigate={(next, state) => {
                    setNav(state);
                    if (next !== url) { setPageTitle(null); setHistory((previous) => historyPush(previous, next)); }
                  }}
                  onTitle={setPageTitle}
                  onConsole={(level) => setConsoleCounts((counts) => (level === "error" ? { ...counts, errors: counts.errors + 1 } : level === "warning" ? { ...counts, warnings: counts.warnings + 1 } : counts))}
                  onFail={setLoadError}
                />
                {loadError ? <div className="absolute inset-x-0 top-0 p-3"><ErrorBanner message={`This page didn’t load: ${loadError}`} /></div> : null}
              </>
            ) : null
          ) : (
            <iframe
              key={`${url}#${reloadKey}`}
              title={titleForUrl(url)}
              src={url}
              {...(sandbox === undefined ? {} : { sandbox })}
              referrerPolicy="no-referrer"
              onLoad={onLoaded}
              className="absolute inset-0 size-full border-0 bg-surface-base"
            />
          )}
          {loading ? <span aria-hidden className="absolute top-0 left-0 h-0.5 w-1/3 animate-pulse bg-status-info" /> : null}
        </div>

        {devtools ? (
          <section aria-label="Devtools" className="flex h-[260px] shrink-0 flex-col border-t border-border-default bg-surface-sunken">
            <div role="tablist" aria-label="Devtools panels" className="flex h-[29px] shrink-0 items-center gap-3.5 px-3">
              {DEVTOOLS.map((panel) => (
                <button
                  key={panel.id}
                  type="button"
                  role="tab"
                  aria-selected={devtoolsTab === panel.id}
                  onClick={() => setDevtoolsTab(panel.id)}
                  className={`type-small-medium rounded-sm ${devtoolsTab === panel.id ? "text-text-primary" : "text-text-muted hover:text-text-primary"}`}
                >
                  {panel.label}
                </button>
              ))}
              <span className="flex-1" />
              <span className="type-small text-text-muted">Network runs through {via}</span>
            </div>
            <div role="tabpanel" aria-label={devtoolsTab} className="min-h-0 flex-1 overflow-y-auto px-3 py-2">
              {devtoolsTab === "network" ? (
                log.length === 0 ? <span className="type-small text-text-muted">Requests show up here.</span> : log.map((line) => (
                  <div key={line.id} className="type-mono flex gap-6 whitespace-pre text-text-muted">
                    <span className="w-[36px]">{line.method}</span>
                    <span className="w-[200px] truncate">{line.path || "/"}</span>
                    <span className="w-[96px] truncate">{line.status}</span>
                    <span className="w-[56px]">{line.time}</span>
                    <span className="truncate">{computers.find((candidate) => candidate.slot === line.via)?.label ?? line.via}</span>
                  </div>
                ))
              ) : native ? (
                <div className="flex items-center gap-3">
                  {devtoolsTab === "console" ? <span className="type-small text-text-muted">{`${consoleCounts.errors} errors · ${consoleCounts.warnings} warnings`}</span> : null}
                  <Button size="sm" variant="outline" icon={SquareTerminal} disabled={!url} onClick={openDevTools}>Open DevTools</Button>
                </div>
              ) : (
                <span className="type-small inline-flex items-center gap-1 text-text-muted">
                  {DEVTOOLS.find((panel) => panel.id === devtoolsTab)?.label} needs the desktop app.
                  <InfoTip label="Why">This page shows sites in a sandboxed frame, which can’t be inspected from here.</InfoTip>
                </span>
              )}
            </div>
          </section>
        ) : null}
      </div>
    </div>
  );
}
