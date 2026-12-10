"use client";

import { useEffect, useState, type ReactNode } from "react";
import { ArrowLeft, ChevronDown, ExternalLink, Lock, Monitor, RotateCw, Smartphone, Terminal } from "lucide-react";
import { DesktopDropdownMenu } from "../desktop/DesktopContextMenu";
import { formatShortcut } from "../studio/primitives/primitive-model";

/** A dev server on the active computer (ports from WS-3's 17.3 status segment). */
export interface PreviewPort {
  port: number;
  label: string;
  url: string;
}

/** What a host supplies to the Browser preview tab (B-14). The context is WS-3's right-panel context. */
export interface Ws9BrowserPreviewSource<Context = unknown> {
  /** WS-3 `studioPortsFor(computerId)` (17.3 Ports; `[]` until `studio.ports.list` lands). */
  ports(context: Context): Promise<readonly PreviewPort[]>;
  /** The preview page: routed through the port's computer on Electron, streamed on Web (PE-1). */
  renderPage(context: Context, url: string): ReactNode;
  /** ⌘↵: promote the preview to a full Browser tab. */
  onPromote(context: Context, url: string): void;
  /** The page's console counts, when the host can read them. */
  console?(context: Context, url: string): { errors: number; warnings: number } | null;
  /**
   * 17.5, Electron only: WS-15's local simulator. Only `active` crosses into local IPC; Web passes
   * nothing, so the target never appears there (spec 2787 B-14 platform limitation).
   */
  renderLocalSimulator?: (props: { active: boolean }) => ReactNode;
}

const ICON = "preview-icon-btn rounded p-1 hover:bg-[var(--bg-hover,rgba(0,0,0,.06))] disabled:opacity-30";
const MUTED = { color: "var(--text-secondary, var(--muted-foreground))" };

function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? "" : "s"}`;
}

/** Studio right panel · Browser preview (Figma 3b.15 `3062:17329`). */
export function BrowserPreviewTab<Context>({ context, source }: { context: Context; source: Ws9BrowserPreviewSource<Context> }) {
  const [loaded, setLoaded] = useState<{ context: Context; ports: readonly PreviewPort[] | null; failed: boolean }>({ context, ports: null, failed: false });
  useEffect(() => {
    let cancelled = false;
    void source.ports(context).then(
      (ports) => { if (!cancelled) setLoaded({ context, ports, failed: false }); },
      (error: unknown) => {
        console.warn("[browser-preview] Ports didn't load:", error instanceof Error ? error.name : "UnknownError");
        if (!cancelled) setLoaded({ context, ports: [], failed: true });
      },
    );
    return () => { cancelled = true; };
  }, [context, source]);
  const current = loaded.context === context ? loaded : { ports: null, failed: false };
  const ports = current.ports ?? [];
  const [selectedPort, setSelectedPort] = useState<number | null>(null);
  const [simulator, setSimulator] = useState(false);
  // Without a local simulator the same Figma 3b.15 device toggle sizes the page to a phone and back.
  const [phone, setPhone] = useState(false);
  const port = ports.find((entry) => entry.port === selectedPort) ?? ports[0] ?? null;
  const showSimulator = simulator && Boolean(source.renderLocalSimulator);
  const counts = port && !showSimulator ? source.console?.(context, port.url) ?? null : null;
  const promote = () => { if (port && !showSimulator) source.onPromote(context, port.url); };
  const targetToggle = source.renderLocalSimulator ? (
    <button type="button" aria-label="Local simulator" aria-pressed={simulator} className={ICON} onClick={() => setSimulator((on) => !on)}
      style={simulator ? { background: "var(--bg-selected, rgba(0,0,0,.08))" } : undefined}>
      {simulator ? <Smartphone size={14} /> : <Monitor size={14} />}
    </button>
  ) : (
    <button type="button" aria-label="Phone size" aria-pressed={phone} className={ICON} disabled={!port} onClick={() => setPhone((on) => !on)}
      style={phone ? { background: "var(--bg-selected, rgba(0,0,0,.08))" } : undefined}>
      {phone ? <Smartphone size={14} /> : <Monitor size={14} />}
    </button>
  );

  // 17.5: the simulator's own header (device, OS, "Simulator · This Mac", capture refresh) is the only
  // header. B-14 keeps just the target toggle, pinned in that header's top-right corner (36 px row);
  // WS-15's header reserves the space.
  if (showSimulator && source.renderLocalSimulator) {
    return (
      <section aria-label="Browser preview" className="relative flex h-full min-h-0 flex-col text-[13px]">
        <div className="min-h-0 flex-1">{source.renderLocalSimulator({ active: true })}</div>
        <div data-preview-target-toggle className="absolute right-2 top-1 z-10 flex h-7 items-center">{targetToggle}</div>
      </section>
    );
  }

  return (
    <section aria-label="Browser preview" data-browser-preview="" className="flex h-full min-h-0 flex-col text-[13px]"
      onKeyDown={(event) => { if ((event.metaKey || event.ctrlKey) && event.key === "Enter") { event.preventDefault(); promote(); } }}>
      <div role="toolbar" aria-label="Preview" data-preview-toolbar="" className="flex h-9 shrink-0 items-center gap-1 border-b px-2" style={{ borderColor: "var(--border-subtle, rgba(0,0,0,.08))" }}>
        <button type="button" aria-label="Back" className={ICON} disabled><ArrowLeft size={14} /></button>
        <button type="button" aria-label="Reload" className={ICON} disabled={!port || showSimulator}><RotateCw size={14} /></button>
        <div data-preview-url="" className="flex h-7 min-w-0 flex-1 items-center gap-2 rounded-md px-2" style={{ background: "var(--bg-hover, rgba(0,0,0,.04))" }}>
          <Lock size={12} aria-hidden="true" className="shrink-0 opacity-60" />
          <span className="min-w-0 flex-1 truncate">{showSimulator ? "Local simulator" : port ? port.url.replace(/^https?:\/\//, "").replace(/\/$/, "") : "No dev server"}</span>
          {port && ports.length > 1 ? (
            <DesktopDropdownMenu
              label="Dev servers"
              items={ports.map((entry) => ({
                kind: "radio" as const,
                id: `port-${entry.port}`,
                label: `${entry.label} · localhost:${entry.port}`,
                checked: entry.port === port.port,
                onSelect: () => { setSelectedPort(entry.port); setSimulator(false); },
              }))}
            >
              <button type="button" aria-label={`Dev server: ${port.label}`} className="inline-flex shrink-0 items-center gap-0.5 text-[11px]" style={MUTED}>
                {port.label}<ChevronDown size={11} aria-hidden="true" />
              </button>
            </DesktopDropdownMenu>
          ) : port ? <span className="shrink-0 text-[11px]" style={MUTED}>{port.label}</span> : null}
        </div>
        {targetToggle}
        <button type="button" aria-label="Open in a Browser tab" className={ICON} disabled={!port || showSimulator} onClick={promote}><ExternalLink size={14} /></button>
      </div>
      <div data-preview-page="" className="relative min-h-0 flex-1">
        {showSimulator && source.renderLocalSimulator ? source.renderLocalSimulator({ active: true })
          : port ? (
            <div data-preview-viewport={phone ? "phone" : "desktop"} className={phone ? "mx-auto h-full w-[390px] max-w-full border-x" : "h-full"}
              style={phone ? { borderColor: "var(--border-subtle, rgba(0,0,0,.08))" } : undefined}>
              {source.renderPage(context, port.url)}
            </div>
          )
          : current.ports === null ? <p role="status" className="p-4 text-[12px]" style={MUTED}>Looking for dev servers…</p>
          : current.failed ? <p role="status" className="p-4 text-[12px]" style={MUTED}>Couldn't check for dev servers.</p>
          : <p role="status" className="p-4 text-[12px]" style={MUTED}>No dev server is running on this computer.</p>}
      </div>
      <div data-preview-console="" className="flex h-7 shrink-0 items-center gap-2 border-t px-3 text-[11px]" style={{ ...MUTED, borderColor: "var(--border-subtle, rgba(0,0,0,.08))" }}>
        <Terminal size={12} aria-hidden="true" />
        <span className="font-medium" style={{ color: "var(--text-primary, var(--foreground))" }}>Console</span>
        {counts ? <span>{plural(counts.errors, "error")} · {plural(counts.warnings, "warning")}</span> : null}
        {/* The platform's key for the handler above (Mod+Enter), shown only while there is a page to open. */}
        {port && !showSimulator ? <span className="ml-auto">Opens in a tab with {formatShortcut("Mod+Enter")}</span> : null}
      </div>
    </section>
  );
}
