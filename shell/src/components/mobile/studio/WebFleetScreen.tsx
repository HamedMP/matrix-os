"use client";

import { useQuery } from "@tanstack/react-query";
import {
  fleetAccountBadge,
  fleetAccountWindow,
  fleetComputerLine,
  fleetComputerStatus,
  fleetMoveCount,
  fleetStripChips,
  fleetSubtitle,
  type FleetTone,
  type MobileFleetAccount,
  type StudioComputer,
} from "@matrix-os/contracts/mobile";

import { Button } from "@/components/ui/button";
import { TerminalAgentLogo } from "@/components/terminal/TerminalAgentLogo";
import { isTerminalAgentId } from "@/components/terminal/terminal-agent-options";
import { BackGlyph } from "../m/icons";
import { WebFeatureUnsupportedError } from "./web-mobile-data";
import { readFleet } from "./web-mobile-reach";
import { useNow } from "./use-now";

export const fleetQueryKey = (computerId: string) => ["web-mobile-fleet", computerId] as const;

// Theme status tokens, so Dark and custom themes follow.
const DOT: Record<FleetTone, string> = { online: "bg-success", waiting: "bg-[var(--info)]", attention: "bg-warning", offline: "bg-muted-foreground/50" };

function UsageBar({ label, pct, text, low }: { label: string; pct: number | null; text: string; low: boolean }) {
  return (
    <div className="grid grid-cols-[3rem_1fr_auto] items-center gap-2 text-xs">
      <span className="text-muted-foreground">{label}</span>
      <span className="h-1.5 overflow-hidden rounded-full bg-secondary" aria-hidden="true">
        {pct === null ? null : <span className={`block h-full rounded-full ${low ? "bg-warning" : "bg-success"}`} style={{ width: `${pct}%` }} />}
      </span>
      <span className="text-muted-foreground">{text}</span>
    </div>
  );
}

/** One account's 5-hour and weekly windows (Fleet, and the Usage section of Agents and providers). */
export function WebFleetAccountCard({ account, now }: { account: MobileFleetAccount; now: number }) {
  const badge = fleetAccountBadge(account);
  return (
    <section aria-label={account.label} className={`rounded-[12px] border p-3 ${badge ? "border-warning" : "border-border"}`}>
      <div className="flex items-center justify-between">
        <span className="text-sm font-semibold">{account.label}</span>
        {badge ? <span className="rounded-md bg-warning/15 px-1.5 py-0.5 text-xs text-warning">{badge}</span> : null}
      </div>
      <div className="mt-2 flex flex-col gap-1.5">
        <UsageBar label="5 h" pct={account.fiveHourPct} text={fleetAccountWindow(account.fiveHourPct, account.resetsAt, now)} low={account.level !== "ok"} />
        {account.weeklyPct === null && account.weeklyResetsAt === null ? null : (
          <UsageBar label="Week" pct={account.weeklyPct} text={fleetAccountWindow(account.weeklyPct, account.weeklyResetsAt, now)} low={account.level !== "ok"} />
        )}
      </div>
      <p className="mt-2 text-xs text-muted-foreground">{`${account.agentCount} ${account.agentCount === 1 ? "agent" : "agents"}${account.stale ? " · may be out of date" : ""}`}</p>
    </section>
  );
}

/**
 * M17.2 Fleet `3326:219827` on Web Mobile: computer health and usage left, with
 * Move for the agents on accounts running low (M17.3 opens from `onMove`).
 */
export function WebFleetScreen({ home, onBack, onMove }: { home: StudioComputer; onBack: () => void; /** M17.3 Move; the button is hidden until it exists. */ onMove?: () => void }) {
  const fleet = useQuery({
    queryKey: fleetQueryKey(home.id),
    queryFn: () => readFleet(home),
    refetchInterval: 30_000,
    retry: (failures: number, error: unknown) => !(error instanceof WebFeatureUnsupportedError) && failures < 1,
  });
  const now = useNow(30_000);
  const snapshot = fleet.data;
  const moveCount = snapshot ? fleetMoveCount(snapshot) : 0;
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto pb-4" data-testid="web-fleet">
      <header className="relative flex min-h-11 items-center justify-center px-4 pt-[max(env(safe-area-inset-top),8px)]">
        <button type="button" aria-label="Back" onClick={onBack} className="absolute left-2 flex min-h-11 items-center gap-1 text-sm">
          <BackGlyph className="size-5" aria-hidden />
          Needs you
        </button>
        <div className="text-center">
          <h1 className="text-base font-semibold">Fleet</h1>
          {snapshot ? <p className="text-xs text-muted-foreground">{fleetSubtitle(snapshot)}</p> : null}
        </div>
      </header>
      {fleet.error ? (
        <p role="alert" className="mx-4 mt-4 text-sm">
          {fleet.error instanceof WebFeatureUnsupportedError ? `Update Matrix on ${home.label} to see your fleet.` : "Couldn't load your fleet. Pull to try again."}
        </p>
      ) : null}
      {snapshot ? (
        <>
          <h2 className="px-4 pb-1 pt-4 text-xs font-medium uppercase text-muted-foreground">Computers</h2>
          <ul aria-label="Computers" className="mx-4 overflow-hidden rounded-[12px] border border-border">
            {snapshot.computers.map((computer) => {
              const status = fleetComputerStatus(computer);
              return (
                <li key={computer.computerId} className={`flex min-h-[60px] items-center gap-3 border-b border-border px-3 last:border-b-0 ${computer.state === "offline" ? "opacity-60" : ""}`}>
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate text-base">{computer.name}</span>
                    <span className="text-xs text-muted-foreground">{fleetComputerLine(computer, now)}</span>
                  </span>
                  <span className="flex items-center gap-1.5 text-sm text-muted-foreground">
                    <span aria-hidden="true" className={`size-2 rounded-full ${DOT[status.tone]}`} />
                    {status.word}
                  </span>
                </li>
              );
            })}
          </ul>
          <h2 className="px-4 pb-1 pt-4 text-xs font-medium uppercase text-muted-foreground">Accounts</h2>
          <div className="mx-4 flex flex-col gap-2">
            {snapshot.accounts.map((account) => <WebFleetAccountCard key={account.accountId} account={account} now={now} />)}
          </div>
          {moveCount > 0 && onMove ? (
            <Button className="mx-4 mt-4 min-h-12 text-base font-semibold" onClick={onMove}>{`Move ${moveCount} ${moveCount === 1 ? "agent" : "agents"}`}</Button>
          ) : null}
        </>
      ) : null}
    </div>
  );
}

const CHIP: Record<FleetTone, string> = { online: "border-border", waiting: "border-border", attention: "border-warning text-warning", offline: "border-border text-muted-foreground" };

/**
 * M/Fleet strip (M17.0 `3325:219386`) on top of Needs you (M17.1): one chip per
 * computer and account. Hidden until the computer serves mission control.
 */
export function WebFleetStrip({ home, onOpen }: { home: StudioComputer; onOpen: () => void }) {
  const fleet = useQuery({
    queryKey: fleetQueryKey(home.id),
    queryFn: () => readFleet(home),
    refetchInterval: 30_000,
    retry: (failures: number, error: unknown) => !(error instanceof WebFeatureUnsupportedError) && failures < 1,
  });
  if (!fleet.data) return null;
  const chips = fleetStripChips(fleet.data);
  return (
    <button type="button" aria-label={`Fleet: ${fleetSubtitle(fleet.data)}`} onClick={onOpen} className="mx-4 mb-2 flex gap-2 overflow-x-auto rounded-[14px] bg-secondary/60 p-1.5 text-left">
      {chips.map((chip) => (
        <span key={chip.id} data-testid={`fleet-chip-${chip.id}`} className={`flex shrink-0 items-center gap-1.5 rounded-full border bg-background px-2.5 py-1 text-sm ${CHIP[chip.tone]}`}>
          {chip.harness ? <TerminalAgentLogoOrDot harness={chip.harness} /> : <span aria-hidden="true" className={`size-2 rounded-full ${DOT[chip.tone]}`} />}
          {chip.label}
        </span>
      ))}
    </button>
  );
}

function TerminalAgentLogoOrDot({ harness }: { harness: string }) {
  return isTerminalAgentId(harness) ? <TerminalAgentLogo agent={harness} compact /> : <span aria-hidden="true" className="size-2 rounded-full bg-muted-foreground/50" />;
}
