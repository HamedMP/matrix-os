import { createElement, useEffect, useRef, useState } from "react";
import { Gauge } from "lucide-react";
import type { ProviderSettingsSnapshot } from "@matrix-os/contracts";
import { StatusItem } from "../studio/primitives/StatusItem.js";
import { registerStatusSegment } from "../studio/registry/registries.js";
import { providerPoolObservations } from "./provider-observations.js";
import { resetsIn } from "./AccountsOverview.js";

/** Same cadence as the spend segment: once a minute, each read bounded by the host's deadline. */
export const ALLOWANCE_SEGMENT_POLL_MS = 60_000;

export type AllowanceSnapshotLoader = (signal: AbortSignal) => Promise<ProviderSettingsSnapshot>;

interface AllowanceRow {
  id: string;
  name: string;
  windows: ReadonlyArray<{ label: string; percent: number; resetsAt?: string | null }>;
}

/** Signed-in accounts with a current reading, named by the harness that uses them (CodexBar-style rows). */
export function allowanceRows(snapshot: ProviderSettingsSnapshot, now: number): AllowanceRow[] {
  const observations = providerPoolObservations(snapshot, now);
  return snapshot.accounts.flatMap((account) => {
    const reading = observations[account.id];
    if (!reading?.windows.length) return [];
    const harness = snapshot.harnesses.find((row) => row.accountIds.includes(account.id));
    return [{ id: account.id, name: harness?.displayName ?? account.displayName, windows: reading.windows }];
  });
}

function useAllowanceSnapshot(load: AllowanceSnapshotLoader, pollMs: number) {
  const [snapshot, setSnapshot] = useState<ProviderSettingsSnapshot | null>(null);
  useEffect(() => {
    let controller = new AbortController();
    const read = () => {
      controller.abort();
      controller = new AbortController();
      const { signal } = controller;
      load(signal).then(
        (value) => { if (!signal.aborted) setSnapshot(value); },
        (error: unknown) => {
          // Keep the last reading; providerPoolObservations drops it once it resets or goes stale.
          if (!signal.aborted) console.warn("[ai-accounts] allowance status unavailable", error instanceof Error ? error.name : typeof error);
        },
      );
    };
    read();
    const timer = setInterval(read, pollMs);
    return () => { clearInterval(timer); controller.abort(); };
  }, [load, pollMs]);
  return snapshot;
}

/**
 * Status bar · subscription usage (Hamed 2026-12-09; phase plan "CodexBar-style compact view"): the tightest window
 * across signed-in accounts, and a popover of every account's windows with reset times. Hidden with nothing to say.
 */
export function AllowanceStatusSegment({ load, onOpenAccounts, pollMs = ALLOWANCE_SEGMENT_POLL_MS }: {
  load: AllowanceSnapshotLoader;
  onOpenAccounts?: () => void;
  pollMs?: number;
}) {
  const snapshot = useAllowanceSnapshot(load, pollMs);
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (event: Event) => {
      if (event instanceof KeyboardEvent ? event.key === "Escape" : !root.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", close);
    return () => { document.removeEventListener("pointerdown", close); document.removeEventListener("keydown", close); };
  }, [open]);
  if (!snapshot) return null;
  const now = Date.now();
  const rows = allowanceRows(snapshot, now);
  const tightest = rows.flatMap((row) => row.windows.map((window) => ({ row, window })))
    .sort((a, b) => b.window.percent - a.window.percent)[0];
  if (!tightest) return null;
  const percent = Math.round(tightest.window.percent);
  return (
    <div className="mx-usage-segment" ref={root}>
      <StatusItem icon={Gauge} tone={percent >= 90 ? "warn" : "default"} onClick={() => setOpen((value) => !value)} aria-expanded={open}
        label={`${tightest.row.name} ${tightest.window.label} ${percent}% used`}>
        {tightest.row.name} {tightest.window.label} {percent}%
      </StatusItem>
      {open ? (
        <div className="mx-usage-popover mx-allowance-popover" role="dialog" aria-label="Subscription usage">
          {rows.map((row) => (
            <section key={row.id} aria-label={row.name} className="mx-allowance-popover__account">
              <strong>{row.name}</strong>
              {row.windows.map((window) => {
                const reset = resetsIn(window.resetsAt, now);
                return (
                  <div key={window.label} className="mx-allowance-popover__window">
                    <div className="mx-budgets__bar" role="progressbar" aria-label={`${row.name} ${window.label}`}
                      aria-valuenow={Math.round(window.percent)} aria-valuemin={0} aria-valuemax={100}>
                      <span style={{ width: `${Math.min(100, window.percent)}%` }} data-level={window.percent >= 80 ? "warn" : "ok"} />
                    </div>
                    <small>{`${window.label} ${Math.round(window.percent)}%${reset ? ` · ${reset}` : ""}`}</small>
                  </div>
                );
              })}
            </section>
          ))}
          {onOpenAccounts ? <button type="button" className="mx-usage-popover__open" onClick={() => { setOpen(false); onOpenAccounts(); }}>Manage accounts</button> : null}
        </div>
      ) : null}
    </div>
  );
}

/** Registers the subscription segment left of today's spend, behind the lifecycle flag. */
export function registerAllowanceStatusSegment(load: AllowanceSnapshotLoader, onOpenAccounts?: () => void): () => void {
  return registerStatusSegment({
    id: "ws15-usage-allowances",
    side: "right",
    order: 39,
    flag: "studio_v2_lifecycle",
    component: function SubscriptionUsage() { return createElement(AllowanceStatusSegment, { load, onOpenAccounts }); },
  });
}
