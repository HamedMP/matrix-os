import { useMemo, useState } from "react";
import { mergeFleetUsage, type FleetComputerUsage, type FleetUsage } from "@matrix-os/contracts/ai-usage";
import { agentName, money, number } from "../../ai-usage/format.js";
import { USAGE_RANGES, usageNotes, type FleetComputer, type UsageRange, type UsageSnapshot } from "../../ai-usage/fleet-usage.js";
import { SettingsEmptyCard } from "../SettingsEmptyCard.js";
import { useFleetUsage } from "./use-fleet-usage.js";
import { UsageSelect } from "../../ai-usage/UsageSelect.js";
import { Button } from "../../Button.js";
import { SettingsSegmented } from "../SettingsSegmented.js";

type View = "cost" | "tokens";
const ALL = "all";
const LOCAL = "$local";
const LOCAL_SCAN = [{ id: LOCAL, label: "Recent local scan (partial)" }] as const;
const MEASURES: ReadonlyArray<{ id: View; label: string }> = [{ id: "cost", label: "Cost" }, { id: "tokens", label: "Tokens" }];
const lastSeen = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" });

function UsageIcon({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
      <path d="M4 19V5M4 19h16M8 15l3-4 3 2 5-6" />
    </svg>
  );
}

function amount(view: View, row: { estimatedUsd: number | null; tokens: number }): string {
  return view === "cost" ? money(row.estimatedUsd) : `${number(row.tokens)} tokens`;
}

function share(view: View, row: { share: number; tokenShare: number }): number {
  return Math.round((view === "cost" ? row.share : row.tokenShare) * 1000) / 10;
}

function staleNote({ label, observedAt }: FleetUsage["computers"][number]): string {
  if (!observedAt) return `${label} is offline · no usage read yet.`;
  if (observedAt.length === 10) return `${label}’s usage report is stale · through ${observedAt}.`;
  return `${label} is offline · showing its usage from ${lastSeen.format(new Date(observedAt))}.`;
}

/** The total, its honesty notes (unknown sessions, unpriced requests, day zone) and the per-harness split. */
function UsageHead({ usage, view, sessionsUnknown, dayZoneNote }: { usage: FleetUsage; view: View; sessionsUnknown: boolean; dayZoneNote: string | null }) {
  const unpriced = usage.summary.unpriced;
  return (
    <section className="mx-usage-head">
      <div>
        <p className="mx-usage-total">{view === "cost" ? money(usage.summary.estimatedUsd) : number(usage.summary.tokens)}</p>
        <p className="mx-usage-sub">{sessionsUnknown ? "Sessions unavailable" : `${usage.summary.sessions} sessions`} · API estimate</p>
        {view === "cost" && unpriced > 0 ? (
          <p className="mx-usage-stale" role="status">
            Partial: {number(unpriced)} {unpriced === 1 ? "request has" : "requests have"} no price yet, so the total leaves them out.
          </p>
        ) : null}
        {dayZoneNote ? <p className="mx-usage-sub">{dayZoneNote}</p> : null}
        <ul className="mx-usage-agents">
          {usage.agents.map((row) => (
            <li key={row.agent}><span>{agentName(row.agent)}</span><span>{share(view, row)}% · {amount(view, row)}</span></li>
          ))}
        </ul>
      </div>
      <Daily usage={usage} view={view} />
    </section>
  );
}

function Totals({ usage }: { usage: FleetUsage }) {
  const { summary } = usage;
  const items: Array<[string, number | undefined]> = [
    ["Processed tokens", summary.tokens], ["Cached input", summary.cachedInput],
    ["Uncached input", summary.input], ["Cache writes", summary.cacheWrite], ["Output", summary.output],
  ];
  return (
    <dl className="mx-usage-totals">
      {items.map(([label, value]) => (
        <div key={label}><dt>{label}</dt><dd>{value === undefined ? "Unavailable" : number(value)}</dd></div>
      ))}
    </dl>
  );
}

function Daily({ usage, view }: { usage: FleetUsage; view: View }) {
  const values = usage.summary.daily.map((day) => (view === "cost" ? day.estimatedUsd ?? 0 : day.tokens));
  const max = Math.max(...values, 0);
  return (
    <figure className="mx-usage-daily" aria-label={view === "cost" ? "Daily cost" : "Daily tokens"}>
      <figcaption>{view === "cost" ? "Daily cost" : "Daily tokens"}</figcaption>
      <div className="mx-usage-daily__bars">
        {usage.summary.daily.map((day, index) => (
          <span key={day.day} title={`${day.day}: ${amount(view, day)}`} style={{ height: `${max > 0 ? Math.max(2, (values[index]! / max) * 100) : 2}%` }} />
        ))}
      </div>
    </figure>
  );
}

/**
 * Settings · AI usage (spec 2792 LC-16; Figma 3g.2 3077:27602, empty L6.6
 * 3185:130225). Opens on Cost and 30 days. Before any run it shows the empty
 * card, never "$0.00".
 */
export function AiUsagePage({ computers, load, loadLocal, onRefresh, timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone }: {
  computers: readonly FleetComputer[];
  load(computer: FleetComputer, signal: AbortSignal): Promise<UsageSnapshot>;
  loadLocal?(computer: FleetComputer, signal: AbortSignal): Promise<UsageSnapshot>;
  onRefresh?(): void;
  timeZone?: string;
}) {
  const [range, setRange] = useState<UsageRange>("30");
  const [view, setView] = useState<View>("cost");
  const [computer, setComputer] = useState<string>(ALL);
  const isLocal = computer === LOCAL && loadLocal !== undefined;
  const { parts, loading, refresh } = useFleetUsage({
    computers: isLocal ? LOCAL_SCAN : computers,
    load: isLocal ? loadLocal : load,
    // Let the native scan finish within its own 60-second deadline.
    timeoutMs: isLocal ? 65_000 : undefined,
    range,
    timeZone,
  });
  const matrixOptions = computers.length > 1
    ? [{ value: ALL, label: "All computers" }, ...computers.map((row) => ({ value: row.id, label: row.label }))]
    : [{ value: ALL, label: `Matrix history · ${computers[0]?.label ?? "This computer"}` }];

  return (
    <div className="mx-usage">
      <div className="mx-usage-filters">
        {loadLocal || computers.length > 1 ? (
          <UsageSelect
            label={loadLocal ? "Usage source" : "Computer"}
            value={computer}
            onChange={setComputer}
            options={loadLocal ? [...matrixOptions, { value: LOCAL, label: LOCAL_SCAN[0].label }] : matrixOptions}
          />
        ) : computers[0] ? (
          // One computer is all the host can read today: name it, never claim "All computers".
          <span className="mx-usage-sub">Usage on {computers[0].label}</span>
        ) : null}
        <SettingsSegmented<View> label="Measure" value={view} options={MEASURES} onChange={setView} />
        <SettingsSegmented<UsageRange> label="Range" value={range} options={USAGE_RANGES} onChange={setRange} />
        <Button variant="ghost" size="icon" className="mx-usage-refresh" onClick={() => {
          if (!isLocal) onRefresh?.();
          refresh();
        }} disabled={loading} aria-label="Refresh usage">↻</Button>
      </div>
      {parts ? (
        <UsageResults parts={parts} computer={computer} view={view} timeZone={timeZone} showComputers={!isLocal && computers.length > 1} />
      ) : loading ? (
        <div className="mx-settings-skeleton" aria-busy="true" aria-label="Loading AI usage" />
      ) : null}
    </div>
  );
}

function UsageResults({ parts, computer, view, timeZone, showComputers }: {
  parts: readonly FleetComputerUsage[];
  computer: string;
  view: View;
  timeZone: string;
  showComputers: boolean;
}) {
  const usage = useMemo(
    () => mergeFleetUsage(computer === ALL ? parts : parts.filter((part) => part.computerId === computer)),
    [parts, computer],
  );
  const { sessionsUnknown, modelsUnknown, dayZoneNote, rangeNote } = usageNotes(parts, computer === ALL ? null : computer, timeZone);
  const stale = usage.computers.filter((row) => row.stale);
  const noneAnswered = usage.computers.length > 0 && usage.computers.every((row) => !row.answered);
  return (
    <>
      {noneAnswered ? null : stale.map((row) => (
        <p key={row.computerId} className="mx-usage-stale" role="status">
          {staleNote(row)}
        </p>
      ))}
      {noneAnswered ? (
        <p className="mx-settings-error" role="alert">Usage is unavailable right now. Your computers didn’t answer; try Refresh.</p>
      ) : usage.empty && usage.incomplete ? (
        <p className="mx-usage-stale" role="status">Usage history is still being read on this computer. Refresh in a minute.</p>
      ) : usage.empty && rangeNote ? (
        <p className="mx-usage-stale" role="status">{rangeNote}</p>
      ) : usage.empty ? (
        <SettingsEmptyCard
          title="AI usage"
          icon={UsageIcon}
          headline="No AI usage yet"
          description="Run an agent on any of your computers. Its cost and tokens show up here, per harness and per computer."
        />
      ) : (
        <>
          <UsageHead usage={usage} view={view} sessionsUnknown={sessionsUnknown} dayZoneNote={dayZoneNote} />
          {usage.incomplete ? <p className="mx-usage-stale" role="status">Some history is still being read, so totals may be incomplete.</p> : null}
          {rangeNote ? <p className="mx-usage-stale" role="status">{rangeNote}</p> : null}
          <h3 className="mx-settings-card__title">Totals</h3>
          <Totals usage={usage} />
          {showComputers ? (
            <>
              <h3 className="mx-settings-card__title">By computer</h3>
              <ul className="mx-usage-agents">
                {usage.computers.map((row) => (
                  <li key={row.computerId}><span>{row.label}{row.stale ? " · stale" : ""}</span><span>{share(view, row)}% · {amount(view, row)}</span></li>
                ))}
              </ul>
            </>
          ) : null}
          {modelsUnknown ? <p className="mx-usage-sub">Model breakdown is unavailable for some usage in this range.</p> : null}
          {usage.summary.models.length > 0 ? (
            <table className="mx-usage-models">
              <caption>Breakdown by model</caption>
              <thead><tr><th scope="col">Model</th><th scope="col">Cost</th><th scope="col">Tokens</th></tr></thead>
              <tbody>
                {usage.summary.models.slice(0, 20).map((row) => (
                  <tr key={`${row.agent}:${row.model}`}>
                    <td>{row.model}</td>
                    <td>
                      {money(row.estimatedUsd)}
                      {row.unpriced > 0 ? (
                        <span className="mx-usage-sub">
                          {" · "}{row.estimatedUsd !== null ? "Partial · " : ""}
                          {number(row.unpriced)} unpriced {row.unpriced === 1 ? "request" : "requests"}
                        </span>
                      ) : null}
                    </td>
                    <td>{number(row.tokens)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : null}
        </>
      )}
    </>
  );
}
