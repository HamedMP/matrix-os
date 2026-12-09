import { useEffect, useRef, useState } from "react";
import { Copy, ExternalLink, Globe, Plug } from "lucide-react";
import type { StudioPort } from "@matrix-os/contracts/studio";
import { IconButton } from "../studio/primitives/IconButton.js";
import { StatusItem } from "../studio/primitives/StatusItem.js";
import { listStudioPorts } from "./ports-client.js";
import "./ports.css";

const POLL_MS = 15_000;

/** The computer's ports, re-read every 15 s while the page is visible. Null until the first answer. */
function usePorts(computerId: string): readonly StudioPort[] | null {
  const [state, setState] = useState<{ computerId: string; ports: readonly StudioPort[] | null }>({ computerId, ports: null });
  useEffect(() => {
    let live = true;
    const read = () => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      listStudioPorts(computerId).then(
        (ports) => { if (live) setState({ computerId, ports }); },
        (error: unknown) => {
          // A computer that can't be asked shows no segment rather than an error in the status bar.
          console.warn("[studio-ports] ports unavailable", error instanceof Error ? error.name : "UnknownError");
          if (live) setState({ computerId, ports: [] });
        },
      );
    };
    read();
    const timer = setInterval(read, POLL_MS);
    return () => { live = false; clearInterval(timer); };
  }, [computerId]);
  return state.computerId === computerId ? state.ports : null;
}

const host = (url: string) => url.replace(/^https?:\/\//, "");

/** Figma 17.3 Ports popover: port, process, route, and Open in a Browser tab / in your browser / Copy link. */
export function PortsPopover({ ports, computerName, onOpenInBrowser, onOpenExternal }: {
  ports: readonly StudioPort[];
  computerName: string;
  onOpenInBrowser?: (url: string) => void;
  onOpenExternal?: (url: string) => void;
}) {
  const [copied, setCopied] = useState<number | null>(null);
  const copy = (port: StudioPort) => {
    void navigator.clipboard?.writeText(port.url).then(() => setCopied(port.port), (error: unknown) => {
      console.warn("[studio-ports] copy failed", error instanceof Error ? error.name : "UnknownError");
    });
  };
  return (
    <div className="st-ports-popover" role="dialog" aria-label="Ports">
      <div className="st-ports-head"><span>Ports</span><span className="st-ports-caption">on {computerName}</span></div>
      <ul className="st-ports-list">
        {ports.map((port) => (
          <li key={port.port} className="st-ports-row">
            <span className="st-ports-number">:{port.port}</span>
            <span className="st-ports-text">
              <span className="st-ports-name">{port.label}</span>
              <span className="st-ports-route">{computerName} → {host(port.url)}</span>
            </span>
            {onOpenInBrowser ? <IconButton icon={Globe} label={`Open :${port.port} in a Browser tab`} onClick={() => onOpenInBrowser(port.url)} /> : null}
            {onOpenExternal ? <IconButton icon={ExternalLink} label={`Open :${port.port} in your browser`} onClick={() => onOpenExternal(port.url)} /> : null}
            <IconButton icon={Copy} label={copied === port.port ? `Copied :${port.port}` : `Copy link to :${port.port}`} onClick={() => copy(port)} />
          </li>
        ))}
      </ul>
      <p className="st-ports-foot">{onOpenExternal ? "Open in browser or copy link." : onOpenInBrowser ? "Open in a Browser tab or copy link." : "Copy a link to open it."}</p>
    </div>
  );
}

/**
 * Figma 17.3 status-bar segment: "2 ports" for the active computer, hidden when nothing listens. `onOpenExternal`
 * only for a computer that is the viewer's own (localhost on a remote computer is not the viewer's machine).
 */
export function PortsStatusSegment({ computerId, computerName, onOpenInBrowser, onOpenExternal }: {
  computerId: string;
  computerName: string;
  onOpenInBrowser?: (url: string) => void;
  onOpenExternal?: (url: string) => void;
}) {
  const ports = usePorts(computerId);
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (event: Event) => {
      if (event instanceof KeyboardEvent ? event.key === "Escape" : !root.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("pointerdown", close);
      document.removeEventListener("keydown", close);
    };
  }, [open]);
  if (!ports || ports.length === 0) return null;
  const count = `${ports.length} ${ports.length === 1 ? "port" : "ports"}`;
  const act = (run?: (url: string) => void) => (run ? (url: string) => { setOpen(false); run(url); } : undefined);
  return (
    <div className="st-ports-segment" ref={root}>
      <StatusItem icon={Plug} onClick={() => setOpen((value) => !value)} aria-expanded={open} label={`${count} on ${computerName}`}>{count}</StatusItem>
      {open ? <PortsPopover ports={ports} computerName={computerName} onOpenInBrowser={act(onOpenInBrowser)} onOpenExternal={act(onOpenExternal)} /> : null}
    </div>
  );
}
