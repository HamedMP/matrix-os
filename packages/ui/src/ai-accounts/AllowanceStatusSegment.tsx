import { createElement, useEffect, useRef, useState } from "react";
import { Gauge } from "lucide-react";
import type { ProviderSettingsSnapshot } from "@matrix-os/contracts";
import { StatusItem } from "../studio/primitives/StatusItem.js";
import { registerStatusSegment } from "../studio/registry/registries.js";
import { providerPoolObservations } from "./provider-observations.js";
import { untilReset } from "./AccountsOverview.js";
import { HarnessIcon } from "../agents-providers/AgentRow.js";
import { gatewayChatAvailableMicrousd } from "../agents-providers/utils.js";
import { codingAgentArtworkSrc } from "../coding-agent-artwork.js";
import type { ProviderHarnessKind } from "@matrix-os/contracts";

/** Same cadence as the spend segment: once a minute, each read bounded by the host's deadline. */
export const ALLOWANCE_SEGMENT_POLL_MS = 60_000;

export type AllowanceSnapshotLoader = (signal: AbortSignal) => Promise<ProviderSettingsSnapshot>;

interface AllowanceRow {
  id: string;
  name: string;
  account: string;
  harness?: ProviderHarnessKind;
  windows: ReadonlyArray<{ label: string; percent: number; resetsAt?: string | null }>;
}

/** Signed-in accounts with a current reading, named by the harness that uses them (CodexBar-style rows). */
export function allowanceRows(snapshot: ProviderSettingsSnapshot, now: number): AllowanceRow[] {
  const observations = providerPoolObservations(snapshot, now);
  return snapshot.accounts.flatMap((account) => {
    const reading = observations[account.id];
    if (!reading?.windows.length) return [];
    const harness = snapshot.harnesses.find((row) => row.accountIds.includes(account.id));
    const name = harness ? (harness.harness === "claude" && harness.displayName === "Claude" ? "Claude Code" : harness.displayName) : account.displayName;
    return [{ id: account.id, name, account: account.displayName, harness: harness?.harness, windows: reading.windows }];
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
  const credit = snapshot.accessSources.find((source) => source.kind === "matrix_gateway" && source.usage.kind === "managed_credit");
  const creditLeft = credit ? gatewayChatAvailableMicrousd(credit, now) : null;
  const creditText = creditLeft === null || credit?.usage.kind !== "managed_credit" ? ""
    : `${new Intl.NumberFormat("en-US", { style: "currency", currency: credit.usage.currency }).format(creditLeft / 1_000_000)} left`;
  return (
    <div className="mx-usage-segment" ref={root}>
      <StatusItem icon={Gauge} tone={percent >= 90 ? "warn" : "default"} onClick={() => setOpen((value) => !value)} aria-expanded={open}
        label={`${tightest.row.name} ${tightest.window.label} ${percent}% used`}>
        {tightest.row.name} {tightest.window.label} {percent}%
      </StatusItem>
      {open ? (
        // Figma 18.8 `3086:37078`: one row per account, its windows side by side, credit, then Usage settings.
        <div className="mx-allowance-popover" role="dialog" aria-label="Usage">
          <header className="mx-allowance-popover__head"><strong>Usage</strong><span>per account</span></header>
          {rows.map((row) => (
            <div key={row.id} role="group" aria-label={`${row.name} ${row.account}`} className="mx-allowance-popover__account">
              <div className="mx-allowance-popover__name">
                {row.harness ? <span className="mx-allowance-popover__mark"><HarnessIcon harness={row.harness} /></span> : null}
                <strong>{row.name}</strong><span>{row.account}</span>
              </div>
              <div className="mx-allowance-popover__windows">
                {row.windows.map((window) => {
                  const left = untilReset(window.resetsAt, now);
                  return (
                    <div key={window.label}>
                      <div className="mx-budgets__bar" role="progressbar" aria-label={`${row.name} ${window.label}`}
                        aria-valuenow={Math.round(window.percent)} aria-valuemin={0} aria-valuemax={100}>
                        <span style={{ width: `${Math.min(100, window.percent)}%` }} data-level={window.percent >= 80 ? "warn" : "ok"} />
                      </div>
                      <small>{`${window.label} ${Math.round(window.percent)}%${left ? ` · ${left}` : ""}`}</small>
                    </div>
                  );
                })}
              </div>
            </div>
          ))}
          {creditLeft !== null ? (
            <div role="group" aria-label="Matrix AI credit" className="mx-allowance-popover__account">
              <div className="mx-allowance-popover__name">
                <span className="mx-allowance-popover__mark"><img alt="" src={codingAgentArtworkSrc("/matrix-logo.svg")} /></span>
                <strong>Matrix AI</strong><span>credit</span>
              </div>
              <small className="mx-allowance-popover__credit">{creditText}</small>
            </div>
          ) : null}
          {onOpenAccounts ? (
            <footer className="mx-allowance-popover__foot">
              <button type="button" onClick={() => { setOpen(false); onOpenAccounts(); }}>Usage settings</button>
            </footer>
          ) : null}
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
