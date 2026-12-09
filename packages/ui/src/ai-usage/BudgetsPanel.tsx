import { useEffect, useRef, useState } from "react";
import { ChevronRight } from "lucide-react";
import type { Budget, Budgets } from "@matrix-os/contracts/ai-accounts";
import { BudgetConflictError, type BudgetsClient } from "./budgets-client.js";

import { Input } from "../Input.js";
import { Button } from "../Button.js";
import { DestructiveConfirmDialog } from "../DestructiveConfirmDialog.js";
import { UsageSelect } from "./UsageSelect.js";
import { SettingsCard, SettingsRow } from "../settings/SettingsRow.js";
import { Pill } from "../studio/primitives/Pill.js";

const usd = new Intl.NumberFormat("en", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
const money = (micro: number) => usd.format(micro / 1_000_000);
const ON_CAP_LABELS: Record<Budget["onCap"], string> = { switch: "Switch to next account", pause: "Pause agents", ask: "Ask me once" };
const monthEnd = (period: string) => {
  const [year, month] = period.split("-").map(Number) as [number, number];
  return new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", timeZone: "UTC" }).format(new Date(Date.UTC(year, month, 0)));
};

function ForecastChart({ budgets, cap }: { budgets: Budgets; cap: number | null }) {
  const [year, month] = budgets.period.split("-").map(Number) as [number, number];
  const days = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const top = Math.max(cap ?? 0, budgets.forecastMicroUsd ?? 0, budgets.spentMicroUsd ?? 0, 1);
  const x = (day: number) => ((day - 1) / Math.max(1, days - 1)) * 100;
  const y = (micro: number) => 40 - (micro / top) * 35;
  const points = budgets.daily.map((row) => `${x(Number(row.day.slice(8)))},${y(row.cumulativeMicroUsd)}`).join(" ");
  const last = budgets.daily.at(-1);
  return (
    <svg className="mx-budget-chart" role="img"
      aria-label={`Spend so far ${money(budgets.spentMicroUsd ?? 0)}${budgets.forecastMicroUsd !== null ? `, forecast ${money(budgets.forecastMicroUsd)}` : ""}${cap ? `, cap ${money(cap)}` : ""}`}>
      <svg viewBox="0 0 100 42" preserveAspectRatio="none">
        {cap ? <line x1="0" x2="100" y1={y(cap)} y2={y(cap)} className="mx-budget-chart__cap" vectorEffect="non-scaling-stroke" /> : null}
        {points ? <polyline points={points} className="mx-budget-chart__spent" vectorEffect="non-scaling-stroke" /> : null}
        {last && budgets.forecastMicroUsd !== null ? (
          <line x1={x(Number(last.day.slice(8)))} y1={y(last.cumulativeMicroUsd)} x2="100" y2={y(budgets.forecastMicroUsd)} className="mx-budget-chart__forecast" vectorEffect="non-scaling-stroke" />
        ) : null}
      </svg>
      {cap !== null && <text className="mx-budget-chart__cap-label" x="98%" y={`${y(cap) / 42 * 100}%`} dy="-4" textAnchor="end">Cap {money(cap)}</text>}
    </svg>
  );
}

function CapUsage({ budget }: { budget: Budgets["budgets"][number] }) {
  return (
    <div className="mx-budgets__cap">
      <div className="mx-budgets__cap-row">
        <span>{budget.label}</span>
        <span>{budget.spentMicroUsd === null ? `Spend not tracked yet · cap ${money(budget.capMicroUsd)}` : `${money(budget.spentMicroUsd)} of ${money(budget.capMicroUsd)}`}</span>
      </div>
      {budget.spentMicroUsd !== null ? (
        <div className="mx-budgets__bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.min(100, Math.round((budget.spentMicroUsd / budget.capMicroUsd) * 100))} aria-label={`${budget.label} budget used`}>
          <span data-scope={budget.scope} style={{ width: `${Math.min(100, (budget.spentMicroUsd / budget.capMicroUsd) * 100)}%` }} data-reached={budget.reached.at(-1) ?? undefined} />
        </div>
      ) : null}
    </div>
  );
}

/**
 * Budgets & forecast (spec 2792 LC-20, Figma 11.3 3096:50786). "On track"
 * appears only with a cap and spend; project and agent caps show that their
 * spend is not tracked yet rather than $0.
 */
export function BudgetsPanel({ client }: { client: BudgetsClient }) {
  const [record, setRecord] = useState<{ client: BudgetsClient; value: Budgets } | null>(null);
  const [failure, setFailure] = useState("");
  const [conflict, setConflict] = useState(false);
  const [draft, setDraft] = useState("");
  const [confirmRemoval, setConfirmRemoval] = useState(false);
  const [saving, setSaving] = useState(false);
  const [reload, setReload] = useState(0);
  const scope = useRef<AbortController | null>(null);
  const budgets = record?.client === client ? record.value : null;

  useEffect(() => {
    const controller = new AbortController();
    scope.current = controller;
    setSaving(false);
    setFailure("");
    setConfirmRemoval(false);
    client.get(controller.signal).then(
      value => { if (!controller.signal.aborted) setRecord({ client, value }); },
      (error: unknown) => {
        if (controller.signal.aborted) return;
        console.warn("[budgets] unavailable", error instanceof Error ? error.name : typeof error);
        setFailure("Budgets could not be loaded.");
      },
    );
    return () => controller.abort();
  }, [client, reload]);

  const failureMessage = failure && <p className="mx-settings-error" role="alert">{failure}{" "}
    <Button tone="studio" variant="outline" size="sm" onClick={() => setReload(count => count + 1)}>Reload</Button>
  </p>;
  if (!budgets) return failureMessage || <p role="status">Loading budgets…</p>;
  const owner = budgets.budgets.find(budget => budget.scope === "owner") ?? null;
  const save = async (next: Budget[]) => {
    const signal = scope.current?.signal;
    if (!signal || signal.aborted || saving) return;
    setSaving(true);
    setFailure("");
    setConflict(false);
    try {
      const updated = await client.update({ budgets: next, baseRevision: budgets.revision });
      if (signal.aborted) return;
      setRecord({ client, value: updated });
      setDraft("");
      setConfirmRemoval(false);
    } catch (error: unknown) {
      if (signal.aborted) return;
      if (error instanceof BudgetConflictError) {
        try {
          const latest = await client.get(signal);
          if (!signal.aborted) {
            setRecord({ client, value: latest });
            setConfirmRemoval(false);
            setConflict(true);
          }
        } catch (refreshError) {
          if (!signal.aborted) {
            console.warn("[budgets] refresh failed", refreshError instanceof Error ? refreshError.name : typeof refreshError);
            setFailure("Your change was not saved. Reload the latest budgets and try again.");
          }
        }
      } else {
        console.warn("[budgets] save failed", error instanceof Error ? error.name : typeof error);
        setFailure("Your change was not saved. Try again.");
      }
    } finally {
      if (!signal.aborted) setSaving(false);
    }
  };
  const withoutOwner = budgets.budgets.filter((budget) => budget.scope !== "owner").map(({ spentMicroUsd: _s, reached: _r, ...rest }) => rest);
  const ownerBase = owner ? (({ spentMicroUsd: _s, reached: _r, ...rest }) => rest)(owner) : null;
  const scopedCaps = budgets.budgets.filter(budget => budget.scope !== "owner");
  const status = owner && budgets.forecastMicroUsd !== null
    ? budgets.forecastMicroUsd <= owner.capMicroUsd
      ? { tone: "ok", text: `On track to ${money(budgets.forecastMicroUsd)} by ${monthEnd(budgets.period)}` }
      : { tone: "warn", text: `Heading for ${money(budgets.forecastMicroUsd)}, over the ${money(owner.capMicroUsd)} cap` }
    : null;

  return (
    <section className="mx-budgets" aria-label="Budgets and forecast">
      <header className="mx-budgets__head">
        <h3 className="mx-settings-card__title">Budgets & forecast</h3>
        {status ? <Pill tone={status.tone === "ok" ? "info" : "needs-you"}>{status.text}</Pill> : null}
      </header>
      {failureMessage}
      {conflict ? <p className="mx-pool__conflict" role="status">Budgets changed on another device; showing the latest.</p> : null}
      {budgets.spentMicroUsd !== null && budgets.spentMicroUsd > 0 ? (
        <div className="mx-settings-card mx-budgets__chart">
          <p className="mx-settings-row__label">Spend to month end</p>
          <ForecastChart budgets={budgets} cap={owner?.capMicroUsd ?? null} />
          <p className="mx-settings-row__description">
            {money(budgets.spentMicroUsd)} so far{budgets.forecastMicroUsd !== null ? ` · forecast ${money(budgets.forecastMicroUsd)}` : ""}{owner ? ` · cap ${money(owner.capMicroUsd)}` : ""}
          </p>
        </div>
      ) : null}
      {scopedCaps.length ? (
        <div className="mx-settings-card mx-budgets__caps">
          <h4 className="mx-settings-row__label">Caps</h4>
          {scopedCaps.map((budget) => (
            <CapUsage key={`${budget.scope}:${budget.scopeId}`} budget={budget} />
          ))}
        </div>
      ) : null}
      <SettingsCard>
        <SettingsRow label="When a cap is reached" description="What agents do next." control={
          <UsageSelect label="When a cap is reached" value={ownerBase?.onCap ?? "ask"}
            disabled={!ownerBase || saving} options={Object.entries(ON_CAP_LABELS).map(([value, label]) => ({ value, label }))}
            onChange={(value) => {
              if (ownerBase && Object.hasOwn(ON_CAP_LABELS, value)) {
                void save([{ ...ownerBase, onCap: value as Budget["onCap"] }, ...withoutOwner]);
              }
            }} />
        } />
        <SettingsRow label="If no accounts are left" description="Pause and ask once."
          control={<UsageSelect label="If no accounts are left" value="ask" disabled
            options={[{ value: "ask", label: "Pause and ask" }]} onChange={() => undefined} />} />
      </SettingsCard>
      <details className="mx-settings-card mx-budgets__owner" open={owner === null}>
        <summary className="mx-settings-row st-focus">
          <span className="mx-settings-row__text">
            <span className="mx-settings-row__label">Monthly cap for all usage</span>
            <span className="mx-settings-row__description">One limit across every account.</span>
          </span>
          <span className="mx-budgets__owner-value">
            {owner ? money(owner.capMicroUsd) + " a month" : "No cap set"}
            <ChevronRight size={14} aria-hidden="true" />
          </span>
        </summary>
        {owner && <div className="mx-budgets__owner-usage"><CapUsage budget={owner} /></div>}
        <div className="mx-settings-row">
          <div className="mx-settings-row__text">
            <span className="mx-settings-row__label">Monthly cap</span>
            <span className="mx-settings-row__description">{owner ? `Now ${money(owner.capMicroUsd)}` : "Enter a limit in dollars."}</span>
          </div>
          <form className="mx-budgets__form" onSubmit={(event) => {
            event.preventDefault();
            const dollars = Number(draft);
            if (!Number.isFinite(dollars) || dollars < 1 || dollars > 1_000_000) return;
            void save([{ scope: "owner", scopeId: "owner", label: "All usage", capMicroUsd: Math.round(dollars) * 1_000_000, onCap: owner?.onCap ?? "ask" }, ...withoutOwner]);
          }}>
            <Input tone="studio" disabled={saving} aria-label="Monthly cap in dollars" inputMode="numeric" value={draft} placeholder="USD" onChange={(event) => setDraft(event.target.value.replace(/[^\d]/g, "").slice(0, 7))} />
            <Button tone="studio" size="sm" type="submit" disabled={!draft || saving}>{owner ? "Change" : "Set cap"}</Button>
            {owner ? <Button tone="studio" size="sm" variant="ghost" disabled={saving} onClick={() => setConfirmRemoval(true)}>Remove</Button> : null}
          </form>
        </div>
      </details>
      <DestructiveConfirmDialog open={confirmRemoval} title="Remove monthly cap?"
        body="Your project and agent caps will still apply." confirmLabel="Remove cap"
        busy={saving} error={failure || null} onCancel={() => setConfirmRemoval(false)}
        onConfirm={() => void save(withoutOwner)} />
    </section>
  );
}
