"use client";

import { useEffect, useState } from "react";

export interface BrowserNetworkEntry {
  at: number;
  method: string;
  url: string;
  status: number | null;
  error?: string;
  resourceType?: string;
  via: string;
}

const POLL_MS = 2_000;

/**
 * C3 via-aware network panel (spec 2787 20.4): the routed computer's recent
 * requests, newest first, each saying which computer carried it. It refreshes
 * every 2 s while open.
 */
export function NetworkPanel({ load, viaName, onOpenDevTools }: {
  load: () => Promise<BrowserNetworkEntry[]>;
  viaName: string;
  onOpenDevTools?: () => void;
}) {
  const [entries, setEntries] = useState<BrowserNetworkEntry[] | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let stopped = false;
    const refresh = () => {
      void load().then(
        (next) => { if (!stopped) { setEntries(next); setFailed(false); } },
        (error: unknown) => {
          if (stopped) return;
          console.warn("[browser] Network log unavailable:", error instanceof Error ? error.name : "UnknownError");
          setFailed(true);
        },
      );
    };
    refresh();
    const timer = setInterval(refresh, POLL_MS);
    return () => { stopped = true; clearInterval(timer); };
  }, [load]);

  const shown = (entries ?? []).slice().reverse();
  return (
    <section aria-label="Network" data-browser-network="" className="flex h-[40%] min-h-[120px] shrink-0 flex-col border-t text-[12px]" style={{ borderColor: "var(--border-subtle, rgba(0,0,0,.08))" }}>
      <div className="flex items-center gap-2 border-b px-2 py-1" style={{ borderColor: "var(--border-subtle, rgba(0,0,0,.08))" }}>
        <span className="font-medium">Network</span>
        <span className="opacity-60">via {viaName} · last {Math.min(shown.length, 500)}</span>
        {onOpenDevTools ? <button type="button" className="ml-auto rounded px-1.5 hover:underline" onClick={onOpenDevTools}>Open full DevTools</button> : null}
      </div>
      <ul className="min-h-0 flex-1 overflow-y-auto font-mono" data-network-entries>
        {failed ? <li role="status" className="px-2 py-1 opacity-60">The network log isn't available right now.</li> : null}
        {entries !== null && shown.length === 0 && !failed ? <li role="status" className="px-2 py-1 opacity-60">No requests yet. Load a page to see them here.</li> : null}
        {shown.map((entry, index) => (
          <li key={`${entry.at}-${index}`} className="flex gap-2 px-2 py-0.5" data-network-entry>
            <span className="w-10 shrink-0 opacity-70">{entry.method}</span>
            <span className="w-10 shrink-0" style={{ color: entry.status === null || entry.status >= 400 ? "var(--matrix-destructive, #dc2626)" : undefined }}>{entry.status ?? "failed"}</span>
            <span className="min-w-0 flex-1 truncate" title={entry.url}>{entry.url}</span>
            <span className="shrink-0 opacity-60">via {viaName}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}
