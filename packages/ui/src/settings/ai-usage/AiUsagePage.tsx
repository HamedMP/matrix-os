import { useMemo, useState, type ReactNode } from "react";
import { mergeFleetUsage, type FleetUsage, type UsageAgent, type UsageSummary } from "@matrix-os/contracts/ai-usage";
import { agentName, money, number } from "../../ai-usage/format.js";
import { USAGE_HARNESSES, USAGE_RANGES, usageNotes, type FleetComputer, type UsageRange, type UsageSnapshot } from "../../ai-usage/fleet-usage.js";
import { SettingsEmptyCard } from "../SettingsEmptyCard.js";
import { useFleetUsage } from "./use-fleet-usage.js";
import { DailyUsageChart, dayText, UsageBreakdown } from "./UsageCharts.js";
import { UsageSelect } from "../../ai-usage/UsageSelect.js";
import { Button } from "../../Button.js";
import { HarnessIcon } from "../../agents-providers/AgentRow.js";
import { SettingsSegmented } from "../SettingsSegmented.js";
import { BarChart3, Play, RefreshCw } from "lucide-react";

type View = "cost" | "tokens";
type Tab = View | "limits";
const ALL = "all";
type HarnessReports = readonly { agent: UsageAgent; summary: UsageSummary; sessionsUnknown: boolean }[];
const HARNESS_OPTIONS = [{ value: ALL, label: "All harnesses" }, ...USAGE_HARNESSES.map(agent => ({ value: agent, label: agentName(agent) }))];

const MEASURES: ReadonlyArray<{ id: View; label: string }> = [{ id: "cost", label: "Cost" }, { id: "tokens", label: "Tokens" }];
const TABS: ReadonlyArray<{ id: Tab; label: string }> = [...MEASURES, { id: "limits", label: "Limits" }];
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

/** The total, its honesty notes (unknown sessions, unpriced requests, day zone) and the per-harness split. */
function UsageHead({ usage, view, sessionsUnknown, dayZoneNote, harnessReports }: {
  usage: FleetUsage;
  view: View;
  sessionsUnknown: boolean;
  dayZoneNote: string | null;
  harnessReports: HarnessReports;
}) {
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
          {usage.agents.map((row) => {
            const report = harnessReports.find(report => report.agent === row.agent);
            return (
              <li key={row.agent} data-harness={row.agent}>
                <span className="mx-usage-harness">
                  <span className="mx-usage-harness__name">
                    <HarnessIcon harness={row.agent} />{agentName(row.agent)}
                    {report && !report.sessionsUnknown && report.summary.requests === row.requests ? (
                      <small>{number(report.summary.sessions)} {report.summary.sessions === 1 ? "session" : "sessions"}</small>
                    ) : null}
                  </span>
                  <small>{share(view, row)}% · {number(row.tokens)} tokens</small>
                </span>
                <strong>{amount(view, row)}</strong>
              </li>
            );
          })}
        </ul>
      </div>
      <DailyUsageChart usage={usage} view={view} harnessReports={harnessReports} />
    </section>
  );
}

function Totals({ usage }: { usage: FleetUsage }) {
  const { summary } = usage;
  const items = [
    { label: "Processed tokens", value: number(summary.tokens) },
    { label: "Cached input", value: number(summary.cachedInput) },
    { label: "Uncached input", value: number(summary.input) },
    { label: "Output", value: number(summary.output) },
  ];
  if (summary.costByType) {
    const savings = summary.costByType.cacheSavingsUsd;
    items.push({ label: savings < 0 ? "Est. cache overhead" : "Est. cache savings", value: money(Math.abs(savings)) });
  }
  return (
    <dl className="mx-usage-totals" data-cache={Boolean(summary.costByType)}>
      {items.map(({ label, value }) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
    </dl>
  );
}

function CostBreakdown({ title, rows, requests, totalRequests }: {
  title: string;
  rows: readonly { label: string; usd: number | null }[];
  requests: number;
  totalRequests: number;
}) {
  const total = rows.reduce((amount, row) => amount + (row.usd ?? 0), 0);
  return (
    <section className="mx-usage-cost" aria-label={title}>
      <h3 className="mx-settings-card__title">{title}</h3>
      {total > 0 && (
        <div className="mx-usage-cost__bar" aria-hidden="true">
          {rows.map(({ label, usd }, index) => usd ? (
            <span key={label} data-shade={index} style={{ flexGrow: usd / total }} />
          ) : null)}
        </div>
      )}
      <dl>
        {rows.map(({ label, usd }) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{usd === null ? "Estimate unavailable" : money(usd)}</dd>
          </div>
        ))}
      </dl>
      {requests < totalRequests && (
        <p className="mx-usage-sub">Includes {number(requests)} of {number(totalRequests)} requests.</p>
      )}
    </section>
  );
}

function UsageCosts({ summary }: { summary: UsageSummary }) {
  const byType = summary.costByType;
  const bySpeed = summary.bySpeed;
  if (!byType && !bySpeed?.length) return null;
  return (
    <div className="mx-usage-costs">
      {byType && <CostBreakdown title="Cost by type" requests={byType.requests} totalRequests={summary.requests} rows={[
        { label: "Input", usd: byType.inputUsd },
        { label: "Cache read", usd: byType.cacheReadUsd },
        { label: "Cache write", usd: byType.cacheWriteUsd },
        { label: "Output", usd: byType.outputUsd },
      ]} />}
      {bySpeed?.length ? (
        <CostBreakdown title="Cost by speed" totalRequests={summary.requests}
          requests={bySpeed.reduce((requests, row) => requests + row.requests, 0)}
          rows={bySpeed.map(row => ({ label: row.speed === "fast" ? "Fast" : "Standard", usd: row.estimatedUsd }))} />
      ) : null}
    </div>
  );
}

/**
 * Settings · AI usage (spec 2792 LC-16; Figma 3g.2 3077:27602, empty L6.6
 * 3185:130225). Opens on Cost and 30 days. Before any run it shows the empty
 * card, never "$0.00".
 */
export function AiUsagePage({ computers, load, timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone, onStartTask, limits, children }: {
  computers: readonly FleetComputer[];
  load(computer: FleetComputer, signal: AbortSignal): Promise<UsageSnapshot>;
  timeZone?: string;
  /** L6.6 empty state's one action. */
  onStartTask?: () => void;
  limits?: ReactNode;
  /** Shown once there is usage, below the breakdown and limits. */
  children?: ReactNode;
}) {
  const [range, setRange] = useState<UsageRange>("30");
  const [tab, setTab] = useState<Tab>("cost");
  const showLimits = tab === "limits" && limits != null;
  const view = tab === "tokens" ? "tokens" : "cost";
  const [computer, setComputer] = useState<string>(ALL);
  const { parts, loading, refresh } = useFleetUsage({ computers, load, range, timeZone });
  const [harness, setHarness] = useState<UsageAgent | typeof ALL>(ALL);
  const selectedComputer = computers.some(row => row.id === computer) ? computer : ALL;
  const scope = useMemo(() => parts?.filter(part => selectedComputer === ALL || part.computerId === selectedComputer), [parts, selectedComputer]);
  const harnessParts = useMemo(() => USAGE_HARNESSES.map(agent => ({
    agent,
    parts: (scope ?? []).map(part => {
      const report = part.harnesses?.[agent];
      return {
        ...part,
        ...report,
        summary: report?.summary ?? null,
        rangeUnavailable: Boolean(part.summary && (!report || report.rangeUnavailable)),
      };
    }),
  })), [scope]);
  const harnessReports = useMemo(() => harnessParts.map(({ agent, parts }) => ({
    agent,
    summary: mergeFleetUsage(parts).summary,
    sessionsUnknown: parts.some(part => part.rangeUnavailable || part.sessionsUnknown || !part.summary),
  })), [harnessParts]);
  const shown = harness === ALL ? scope : harnessParts.find(row => row.agent === harness)?.parts;
  const usage = useMemo(() => scope && shown ? mergeFleetUsage(shown) : null, [scope, shown]);

  if (!usage) return loading ? <div className="mx-settings-skeleton" aria-busy="true" aria-label="Loading AI usage" /> : null;
  const { sessionsUnknown, dayZoneNote, rangeNote } = usageNotes(shown ?? [], null, timeZone);
  const from = usage.summary.daily[0]?.day;
  const through = usage.summary.daily.at(-1)?.day;
  const stale = usage.computers.filter((row) => row.stale);
  const noneAnswered = usage.computers.length > 0 && usage.computers.every((row) => !row.answered);
  // Figma L6.6: on the default view with nothing recorded, the page is its heading and one empty card. Another range
  // or measure keeps its filters, so the owner can always switch back.
  const firstRun = usage.empty && !usage.incomplete && !rangeNote && !noneAnswered && range === "30" && tab === "cost" && selectedComputer === ALL && harness === ALL;
  if (firstRun) {
    return (
      <div className="mx-usage">
        <header className="mx-usage-empty-head">
          <h3>AI usage</h3>
          <p>{computers.length > 1 ? "All computers" : computers[0]?.label ?? "This computer"} · all harnesses</p>
        </header>
        <section className="mx-settings-card mx-settings-empty mx-usage-empty">
          <span className="mx-usage-empty__mark" aria-hidden="true"><BarChart3 size={16} strokeWidth={1.75} /></span>
          <p className="mx-settings-empty__headline">No usage yet</p>
          <p className="mx-settings-empty__description">Cost and tokens appear after your first run.</p>
          {onStartTask ? <Button tone="studio" onClick={onStartTask}><Play aria-hidden size={14} />Start a task</Button> : null}
        </section>
      </div>
    );
  }
  return (
    <div className="mx-usage">
      <div className="mx-usage-filters">
        <div className="mx-usage-scope">
          {computers.length > 1 ? (
            <UsageSelect
              label="Computer"
              value={selectedComputer}
              onChange={setComputer}
              options={[{ value: ALL, label: "All computers" }, ...computers.map((row) => ({ value: row.id, label: row.label }))]}
            />
          ) : computers[0] ? (
            <span>Usage on {computers[0].label}</span>
          ) : null}
          <UsageSelect label="Harness" value={harness} options={HARNESS_OPTIONS}
            onChange={value => { if (value === ALL || value === "claude" || value === "codex") setHarness(value); }} />
          {from && through ? (
            <span className="mx-usage-date" aria-label="Reporting period">{from === through ? dayText(from) : `${dayText(from)} to ${dayText(through)}`}</span>
          ) : null}
        </div>
        <div className="mx-usage-controls">
          <SettingsSegmented<Tab> label="Measure" value={showLimits ? "limits" : view} options={limits != null ? TABS : MEASURES} onChange={setTab} />
          <SettingsSegmented<UsageRange> label="Range" value={range} options={USAGE_RANGES} onChange={setRange} />
          <Button tone="studio" variant="ghost" size="icon" className="mx-usage-refresh" onClick={refresh} disabled={loading} aria-label="Refresh usage">
            <RefreshCw aria-hidden size={14} strokeWidth={1.75} />
          </Button>
        </div>
      </div>
      <div className="mx-usage" hidden={showLimits}>
        {noneAnswered ? null : stale.map((row) => (
          <p key={row.computerId} className="mx-usage-stale" role="status">
            {row.label} is offline{row.observedAt ? ` · showing its usage from ${lastSeen.format(new Date(row.observedAt))}` : " · no usage read yet"}.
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
            headline="No usage yet"
            description="Run an agent on any of your computers. Its cost and tokens show up here, per harness and per computer."
          />
        ) : (
          <>
            <UsageHead usage={usage} view={view} sessionsUnknown={sessionsUnknown} dayZoneNote={dayZoneNote}
              harnessReports={harness === ALL ? harnessReports : harnessReports.filter(row => row.agent === harness)} />
            {usage.incomplete ? <p className="mx-usage-stale" role="status">Some history is still being read, so totals may be incomplete.</p> : null}
            {rangeNote ? <p className="mx-usage-stale" role="status">{rangeNote}</p> : null}
            <h3 className="mx-settings-card__title">Totals</h3>
            <Totals usage={usage} />
            {view === "cost" ? <UsageCosts summary={usage.summary} /> : null}
            {computers.length > 1 ? (
              <>
                <h3 className="mx-settings-card__title">By computer</h3>
                <ul className="mx-usage-agents">
                  {usage.computers.map((row) => (
                    <li key={row.computerId}><span>{row.label}{row.stale ? " · stale" : ""}</span><span>{share(view, row)}% · {amount(view, row)}</span></li>
                  ))}
                </ul>
              </>
            ) : null}
            <UsageBreakdown usage={usage} view={view} />
          </>
        )}
      </div>
      {limits != null && <div hidden={!showLimits}>{limits}</div>}
      {showLimits ? null : children}
    </div>
  );
}
