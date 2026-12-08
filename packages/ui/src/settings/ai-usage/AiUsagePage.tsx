import { useMemo, useState } from "react";
import { mergeFleetUsage, type FleetUsage } from "@matrix-os/contracts/ai-usage";
import { agentName, money, number } from "../../ai-usage/format.js";
import { USAGE_RANGES, type FleetComputer, type UsageRange, type UsageSnapshot } from "../../ai-usage/fleet-usage.js";
import { SettingsEmptyCard } from "../SettingsEmptyCard.js";
import { useFleetUsage } from "./use-fleet-usage.js";
import { UsageSelect } from "../../ai-usage/UsageSelect.js";

type View = "cost" | "tokens";
const ALL = "all";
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

function Totals({ usage }: { usage: FleetUsage }) {
  const { summary } = usage;
  const items: Array<[string, number]> = [
    ["Processed tokens", summary.tokens], ["Cached input", summary.cachedInput],
    ["Uncached input", summary.input], ["Output", summary.output],
  ];
  return (
    <dl className="mx-usage-totals">
      {items.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{number(value)}</dd></div>)}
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
export function AiUsagePage({ computers, load, timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone }: {
  computers: readonly FleetComputer[];
  load(computer: FleetComputer, signal: AbortSignal): Promise<UsageSnapshot>;
  timeZone?: string;
}) {
  const [range, setRange] = useState<UsageRange>("30");
  const [view, setView] = useState<View>("cost");
  const [computer, setComputer] = useState<string>(ALL);
  const { parts, loading, refresh } = useFleetUsage({ computers, load, range, timeZone });
  const usage = useMemo(
    () => (parts ? mergeFleetUsage(computer === ALL ? parts : parts.filter((part) => part.computerId === computer)) : null),
    [parts, computer],
  );

  if (!usage) return loading ? <div className="mx-settings-skeleton" aria-busy="true" aria-label="Loading AI usage" /> : null;
  const stale = usage.computers.filter((row) => row.stale);
  const noneAnswered = usage.computers.length > 0 && usage.computers.every((row) => !row.answered);
  return (
    <div className="mx-usage">
      <div className="mx-usage-filters">
        <UsageSelect
          label="Computer"
          value={computer}
          onChange={setComputer}
          options={[{ value: ALL, label: "All computers" }, ...computers.map((row) => ({ value: row.id, label: row.label }))]}
        />
        <div role="tablist" aria-label="Measure" className="mx-segmented">
          {(["cost", "tokens"] as const).map((id) => (
            <button key={id} type="button" role="tab" aria-selected={view === id} onClick={() => setView(id)}>{id === "cost" ? "Cost" : "Tokens"}</button>
          ))}
        </div>
        <div role="tablist" aria-label="Range" className="mx-segmented">
          {USAGE_RANGES.map((option) => (
            <button key={option.id} type="button" role="tab" aria-selected={range === option.id} onClick={() => setRange(option.id)}>{option.label}</button>
          ))}
        </div>
        <button type="button" className="mx-usage-refresh" onClick={refresh} disabled={loading} aria-label="Refresh usage">↻</button>
      </div>
      {noneAnswered ? null : stale.map((row) => (
        <p key={row.computerId} className="mx-usage-stale" role="status">
          {row.label} is offline{row.observedAt ? ` · showing its usage from ${lastSeen.format(new Date(row.observedAt))}` : " · no usage read yet"}.
        </p>
      ))}
      {noneAnswered ? (
        <p className="mx-settings-error" role="alert">Usage is unavailable right now. Your computers didn’t answer; try Refresh.</p>
      ) : usage.empty && usage.incomplete ? (
        <p className="mx-usage-stale" role="status">Usage history is still being read on this computer. Refresh in a minute.</p>
      ) : usage.empty ? (
        <SettingsEmptyCard
          title="AI usage"
          icon={UsageIcon}
          headline="No AI usage yet"
          description="Run an agent on any of your computers. Its cost and tokens show up here, per harness and per computer."
        />
      ) : (
        <>
          <section className="mx-usage-head">
            <div>
              <p className="mx-usage-total">{view === "cost" ? money(usage.summary.estimatedUsd) : number(usage.summary.tokens)}</p>
              <p className="mx-usage-sub">{usage.summary.sessions} sessions · API estimate</p>
              <ul className="mx-usage-agents">
                {usage.agents.map((row) => (
                  <li key={row.agent}>
                    <span>{agentName(row.agent)}</span>
                    <span>{Math.round((view === "cost" ? row.share : row.tokenShare) * 1000) / 10}% · {amount(view, row)}</span>
                  </li>
                ))}
              </ul>
            </div>
            <Daily usage={usage} view={view} />
          </section>
          {usage.incomplete ? <p className="mx-usage-stale" role="status">Some history is still being read, so totals may be incomplete.</p> : null}
          <h3 className="mx-settings-card__title">Totals</h3>
          <Totals usage={usage} />
          {computers.length > 1 ? (
            <>
              <h3 className="mx-settings-card__title">By computer</h3>
              <ul className="mx-usage-agents">
                {usage.computers.map((row) => (
                  <li key={row.computerId}><span>{row.label}{row.stale ? " · stale" : ""}</span><span>{Math.round((view === "cost" ? row.share : row.tokenShare) * 1000) / 10}% · {amount(view, row)}</span></li>
                ))}
              </ul>
            </>
          ) : null}
          {usage.summary.models.length > 0 ? (
            <table className="mx-usage-models">
              <caption>Breakdown by model</caption>
              <thead><tr><th scope="col">Model</th><th scope="col">Cost</th><th scope="col">Tokens</th></tr></thead>
              <tbody>
                {usage.summary.models.slice(0, 20).map((row) => (
                  <tr key={`${row.agent}:${row.model}`}><td>{row.model}</td><td>{money(row.estimatedUsd)}</td><td>{number(row.tokens)}</td></tr>
                ))}
              </tbody>
            </table>
          ) : null}
        </>
      )}
    </div>
  );
}
