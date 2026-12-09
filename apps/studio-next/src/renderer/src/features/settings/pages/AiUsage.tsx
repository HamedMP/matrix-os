import type { UsageAgent } from "@matrix-os/contracts/ai-usage";
import { BarChart3, Play, RefreshCw } from "lucide-react";
import { useEffect, useMemo } from "react";
import {
  AgentMark, Button, cx, EmptyState, IconButton, InfoTip, SegmentBar, SegmentedControl, Select, TrendChart, type ChartSeries, type SelectOption,
} from "@matrix-os/studio-ui";
import { useComputers } from "@/platform/use-computers";
import { useRunCommand } from "@/shell/commands";
import { formatDay, formatTokens, formatUsd, mergeReports, usageView, type UsageMode, type UsageRange, type UsageView } from "../data/usage";
import { useUsage } from "../data/usage-store";
import { BudgetsView } from "./Budgets";

const HARNESS_NAME: Record<UsageAgent, string> = { codex: "Codex", claude: "Claude" };
const HARNESS_COLOR: Record<UsageAgent, string> = { codex: "var(--text-primary)", claude: "var(--mark-claude)" };
const MODES: ReadonlyArray<{ value: UsageMode; label: string }> = [{ value: "cost", label: "Cost" }, { value: "tokens", label: "Tokens" }, { value: "limits", label: "Limits" }];
/** Figma draws the filters as plain text with a chevron, not boxed selects. */
const PLAIN_SELECT = "border-transparent! bg-transparent! pr-1! pl-0! font-medium hover:text-text-muted";
const RANGES:ReadonlyArray<{ value: UsageRange; label: string }> = [{ value: "24h", label: "24h" }, { value: "7d", label: "7d" }, { value: "30d", label: "30d" }, { value: "90d", label: "90d" }];

/**
 * 3g.2 Settings · AI usage (`3077:27602`): spend and tokens from every computer's agent history,
 * by harness, day and model; Limits is 11.3 Budgets & forecast (`3096:50786`). Empty is L6.6.
 */
export function AiUsagePage() {
  const { computers } = useComputers();
  const run = useRunCommand();
  const state = useUsage();
  const online = useMemo(() => computers.filter((computer) => computer.health !== "offline").map((computer) => computer.slot), [computers]);
  const slots = state.computer === "all" ? online : [state.computer];
  const slotKey = slots.join(",");

  useEffect(() => {
    if (state.mode !== "limits" && slotKey) useUsage.getState().load(slotKey.split(","));
  }, [slotKey, state.mode]);

  const entries = slots.map((slot) => state.bySlot[slot]).filter((entry) => entry !== undefined);
  const loading = entries.length < slots.length || entries.some((entry) => entry.status === "loading" && entry.reports.length === 0);
  const failed = entries.length > 0 && entries.every((entry) => entry.status === "error");
  const reports = useMemo(() => mergeReports(entries.map((entry) => entry.reports)), [entries]);
  const view = usageView(reports, state.range, state.harness, state.mode === "tokens" ? "tokens" : "cost");
  const empty = !loading && (!view || (view.tokens === 0 && (view.usd ?? 0) === 0));

  const computerOptions: SelectOption<string>[] = [{ value: "all", label: "All computers" }, ...computers.map((computer) => ({ value: computer.slot, label: computer.label, disabled: computer.health === "offline" }))];
  const harnessOptions: SelectOption<UsageAgent | "all">[] = [{ value: "all", label: "All harnesses" }, { value: "codex", label: "Codex" }, { value: "claude", label: "Claude" }];
  const refresh = () => useUsage.getState().load(slots, true);

  if (state.mode !== "limits" && empty && state.harness === "all" && state.range !== "24h" && !failed) {
    return (
      <div className="mx-auto flex w-[720px] max-w-full flex-col">
        <div className="flex items-center">
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <h2 className="type-heading m-0 text-text-primary">AI usage</h2>
            <p className="type-small m-0 text-text-muted">{state.computer === "all" ? "All computers" : computers.find((computer) => computer.slot === state.computer)?.label ?? "This computer"} · all harnesses</p>
          </div>
          {state.computer !== "all" ? <Button size="sm" variant="ghost" onClick={() => state.set({ computer: "all" })}>All computers</Button> : null}
        </div>
        <div className="mt-4 flex h-[259px] items-center justify-center rounded-[12px] border border-border-default bg-surface-base">
          <EmptyState icon={BarChart3} title="No usage yet" description="Cost and tokens appear after your first run." actions={<Button size="sm" variant="primary" icon={Play} onClick={() => run("chat.new")}>Start a task</Button>} />
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col">
      <div className="flex h-7 items-center gap-1.5">
        {state.mode !== "limits" ? (
          <>
            <Select label="Computers" value={state.computer} options={computerOptions} onChange={(computer) => state.set({ computer })} className={PLAIN_SELECT} />
            <span aria-hidden className="type-body px-1 text-text-faint">/</span>
            <Select label="Harnesses" value={state.harness} options={harnessOptions} onChange={(harness) => state.set({ harness })} className={PLAIN_SELECT} />
            {view ? <span className="type-small ml-2 text-text-faint">{formatDay(view.startDay)} to {formatDay(view.endDay)}</span> : null}
          </>
        ) : null}
        <span className="min-w-0 flex-1" />
        <SegmentedControl label="Measure" size="md" value={state.mode} options={MODES} onChange={(mode) => state.set({ mode })} />
        {state.mode !== "limits" ? <span className="ml-2"><SegmentedControl label="Range" size="md" value={state.range} options={RANGES} onChange={(range) => state.set({ range })} /></span> : null}
        <IconButton icon={RefreshCw} label="Refresh" className="ml-1.5" onClick={refresh} />
      </div>

      {state.mode === "limits" ? <BudgetsView /> : failed ? (
        <p className="type-small m-0 mt-10 text-text-muted">Couldn't read usage from {slots.length === 1 ? "this computer" : "your computers"}. <button type="button" className="font-medium text-text-primary underline" onClick={refresh}>Try again</button></p>
      ) : (
        <UsageBody view={view} loading={loading} mode={state.mode} breakdown={state.breakdown} onBreakdown={(breakdown) => state.set({ breakdown })} />
      )}
    </div>
  );
}

function UsageBody({ view, loading, mode, breakdown, onBreakdown }: { view: UsageView | null; loading: boolean; mode: UsageMode; breakdown: "model" | "day"; onBreakdown(next: "model" | "day"): void }) {
  const tokens = mode === "tokens";
  const amount = (usd: number | null, count: number) => (tokens ? formatTokens(count) : formatUsd(usd));
  const series: ChartSeries[] = view ? view.harnesses.map((row) => ({
    id: row.agent, label: HARNESS_NAME[row.agent], color: HARNESS_COLOR[row.agent], fill: true,
    values: view.days.map((day) => day.byAgent[row.agent] ?? 0),
  })) : [];
  const xLabels = view && view.days.length > 2 ? [view.days[0]!, view.days[Math.floor((view.days.length - 1) / 2)]!, view.days[view.days.length - 1]!].map((day) => formatDay(day.day)) : view ? view.days.map((day) => formatDay(day.day)) : [];
  const showModels = breakdown === "model" && (view?.models.length ?? 0) > 0;

  return (
    <div className={cx("flex flex-col transition-opacity", loading && !view && "opacity-60")} aria-busy={loading}>
      <div className="mt-7 grid grid-cols-[340px_minmax(0,1fr)] gap-8">
        <div className="flex flex-col">
          <span className="text-[40px] leading-[46px] font-semibold tracking-[-0.02em] text-text-primary">{view ? amount(view.usd, view.tokens) : loading ? "…" : "—"}</span>
          <span className="type-small mt-0.5 flex items-center gap-1 text-text-muted">
            {view ? `${view.sessions ? `${view.sessions} sessions` : `${view.requests} requests`} · ${tokens ? "all tokens" : "API estimate"}` : "Reading history"}
            {!tokens ? <InfoTip label="About the estimate">List API prices for each model. Subscriptions bill differently; this is what the same work would cost on the API.{view?.unpriced ? ` ${view.unpriced} requests have no price yet.` : ""}</InfoTip> : null}
          </span>
          <ul className="m-0 mt-5 flex list-none flex-col gap-5 p-0">
            {view?.harnesses.map((row) => (
              <li key={row.agent} className="flex flex-col gap-0.5">
                <span className="flex items-center gap-2">
                  <span aria-hidden className="size-1.5 shrink-0 rounded-full" style={{ background: HARNESS_COLOR[row.agent] }} />
                  <AgentMark agent={row.agent} size={16} />
                  <span className="type-body-medium text-text-primary">{HARNESS_NAME[row.agent]}</span>
                  {row.sessions ? <span className="type-small text-text-faint">{row.sessions} sessions</span> : null}
                  <span className="min-w-0 flex-1" />
                  <span className="type-body-medium text-text-primary">{amount(row.usd, row.tokens)}</span>
                </span>
                <span className="type-small pl-[14px] text-text-muted">{(row.share * 100).toFixed(1)}% of {tokens ? "tokens" : "cost"} · {formatTokens(row.tokens)} tokens</span>
              </li>
            ))}
          </ul>
        </div>
        <div className="flex min-w-0 flex-col gap-3">
          <span className="type-body-medium text-text-primary">{tokens ? "Daily tokens" : "Daily cost"}</span>
          <TrendChart label={tokens ? "Daily tokens" : "Daily cost"} height={250} series={series} xLabels={xLabels} formatY={(value) => (value === 0 ? "0" : tokens ? formatTokens(value) : formatUsd(value, true))} />
        </div>
      </div>

      <h3 className="type-body-medium m-0 mt-10 text-text-primary">Totals</h3>
      <dl className="m-0 mt-3 grid grid-cols-5 gap-4">
        {[
          ["Processed tokens", view ? formatTokens(view.totals.processed) : "—"],
          ["Cached input", view ? formatTokens(view.totals.cachedInput) : "—"],
          ["Uncached input", view ? formatTokens(view.totals.uncachedInput) : "—"],
          ["Output", view ? formatTokens(view.totals.output) : "—"],
          ["Cache savings", view?.totals.cacheSavings != null ? formatUsd(view.totals.cacheSavings) : "—"],
        ].map(([label, value]) => (
          <div key={label} className="flex flex-col gap-1">
            <dt className="type-small text-text-muted">{label}</dt>
            <dd className="m-0 text-[15px] leading-5 font-semibold text-text-primary">{value}</dd>
          </div>
        ))}
      </dl>

      {view?.costByType ? (
        <div className="mt-9 grid grid-cols-2 gap-10">
          <div className="flex flex-col gap-3">
            <span className="type-body-medium text-text-primary">Cost by type</span>
            <SegmentBar label="Cost by type" segments={[
              { id: "input", label: "Input", value: view.costByType.input, display: formatUsd(view.costByType.input), color: "var(--text-muted)" },
              { id: "read", label: "Cache read", value: view.costByType.cacheRead, display: formatUsd(view.costByType.cacheRead), color: "var(--border-strong)" },
              { id: "write", label: "Cache write", value: view.costByType.cacheWrite, display: formatUsd(view.costByType.cacheWrite), color: "var(--text-faint)" },
              { id: "output", label: "Output", value: view.costByType.output, display: formatUsd(view.costByType.output), color: "var(--text-primary)" },
            ]} />
          </div>
        </div>
      ) : null}

      <div className="mt-9 flex items-center">
        <span className="type-body-medium flex-1 text-text-primary">Breakdown</span>
        <SegmentedControl label="Breakdown" size="md" value={showModels || breakdown === "model" ? breakdown : "day"} options={[{ value: "model", label: "Model" }, { value: "day", label: "Day" }]} onChange={onBreakdown} />
      </div>
      <table className="mt-3 w-full border-collapse">
        <thead>
          <tr className="type-small border-b border-border-default text-left text-text-muted">
            <th className="h-8 w-9 font-normal">#</th>
            <th className="font-normal">{showModels ? "Model" : "Day"}</th>
            <th className="w-28 text-right font-normal">{tokens ? "Tokens" : "Cost"}</th>
            <th className="w-20 text-right font-normal">Share</th>
            <th className="w-20 text-right font-normal">{tokens ? "Cost" : "Tokens"}</th>
          </tr>
        </thead>
        <tbody>
          {showModels ? view!.models.map((row, index) => (
            <tr key={`${row.agent}:${row.model}`} className="border-b border-border-default">
              <td className="type-small h-[60px] text-text-muted">{index + 1}</td>
              <td className="pr-6">
                <span className="flex flex-col gap-1.5">
                  <span className="type-body flex items-center gap-2 text-text-primary"><AgentMark agent={row.agent} size={16} />{row.model}</span>
                  <span aria-hidden className="block h-0.5 rounded-full" style={{ width: `${Math.max(2, row.share * 100)}%`, background: HARNESS_COLOR[row.agent] }} />
                </span>
              </td>
              <td className="type-body-medium text-right text-text-primary">{amount(row.usd, row.tokens)}</td>
              <td className="type-body text-right text-text-muted">{(row.share * 100).toFixed(1)}%</td>
              <td className="type-body text-right text-text-muted">{tokens ? formatUsd(row.usd) : formatTokens(row.tokens)}</td>
            </tr>
          )) : [...(view?.days ?? [])].reverse().filter((day) => day.tokens > 0).map((day, index) => {
            const total = tokens ? view!.tokens : view!.usd ?? 0;
            const share = total > 0 ? (tokens ? day.tokens : day.usd ?? 0) / total : 0;
            return (
              <tr key={day.day} className="border-b border-border-default">
                <td className="type-small h-11 text-text-muted">{index + 1}</td>
                <td className="type-body text-text-primary">{formatDay(day.day)}</td>
                <td className="type-body-medium text-right text-text-primary">{amount(day.usd, day.tokens)}</td>
                <td className="type-body text-right text-text-muted">{(share * 100).toFixed(1)}%</td>
                <td className="type-body text-right text-text-muted">{tokens ? formatUsd(day.usd) : formatTokens(day.tokens)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
