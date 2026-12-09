import type { Budget, Budgets } from "@matrix-os/contracts/ai-accounts";
import { Plus } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { Button, CapBar, Dialog, Field, Input, Pill, Select, SettingsRow, TrendChart, type SelectOption } from "@matrix-os/studio-ui";
import { notify } from "@/platform/notifications";
import { fetchBudgets, saveBudgets, SettingsRequestError } from "../data/api";
import { forecastChart, scopeIdFor, usd, verdict, withBudget } from "../data/budgets";
import { useLocalPrefs } from "../data/local-prefs";
import { formatUsd } from "../data/usage";
import { Card, SkeletonRows } from "../parts";

const CAP_COLORS = ["var(--status-needs-you)", "var(--status-info)", "var(--status-done)", "var(--mark-claude)", "var(--text-muted)"];
const ON_CAP: SelectOption<Budget["onCap"]>[] = [
  { value: "switch", label: "Switch to next account" },
  { value: "pause", label: "Pause the agent" },
  { value: "ask", label: "Ask me" },
];
const NO_ACCOUNTS: SelectOption<string>[] = [{ value: "pause-ask", label: "Pause and ask" }, { value: "pause", label: "Pause quietly" }];

let cached: Budgets | null = null;

/** 11.3 Budgets & forecast (`3096:50786`): month-end forecast against the cap, caps, and what happens at a cap. */
export function BudgetsView() {
  const [budgets, setBudgets] = useState<Budgets | null>(cached);
  const [status, setStatus] = useState<"loading" | "ready" | "error">(cached ? "ready" : "loading");
  const [editing, setEditing] = useState<Budget | "new" | null>(null);
  const prefs = useLocalPrefs();

  const load = useCallback(async () => {
    try {
      const next = await fetchBudgets();
      cached = next;
      setBudgets(next);
      setStatus("ready");
    } catch (error: unknown) {
      console.warn("[settings] budgets unavailable", error instanceof Error ? error.message : typeof error);
      setStatus((current) => (cached ? "ready" : current === "loading" ? "error" : current));
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const write = async (list: Budget[]): Promise<boolean> => {
    if (!budgets) return false;
    try {
      const next = await saveBudgets({ budgets: list, baseRevision: budgets.revision });
      cached = next;
      setBudgets(next);
      return true;
    } catch (error: unknown) {
      const conflict = error instanceof SettingsRequestError && error.status === 409;
      notify({ tone: "error", title: conflict ? "Caps changed elsewhere" : "Couldn't save caps", body: conflict ? "Showing the latest. Try again." : "Try again in a moment." });
      if (conflict) void load();
      return false;
    }
  };

  if (status === "error" && !budgets) {
    return <p className="type-small m-0 mt-10 text-text-muted">Budgets aren't available on this computer. <button type="button" className="font-medium text-text-primary underline" onClick={() => { setStatus("loading"); void load(); }}>Try again</button></p>;
  }

  const owner = budgets?.budgets.find((budget) => budget.scope === "owner") ?? null;
  const chart = budgets ? forecastChart(budgets) : null;
  const tag = budgets ? verdict(budgets, (value) => formatUsd(value, true)) : null;
  const onCap = owner?.onCap ?? budgets?.budgets[0]?.onCap ?? "switch";
  const caption = budgets ? [
    budgets.spentMicroUsd != null ? `${formatUsd(usd(budgets.spentMicroUsd), true)} so far` : "Spend not readable",
    budgets.forecastMicroUsd != null ? `forecast ${formatUsd(usd(budgets.forecastMicroUsd), true)}` : null,
    owner ? `cap ${formatUsd(usd(owner.capMicroUsd), true)}` : "no cap",
  ].filter(Boolean).join(" · ") : "";

  return (
    <div className="mx-auto mt-6 flex w-[900px] max-w-full flex-col">
      <div className="flex items-center gap-3">
        <h2 className="type-title m-0 flex-1 text-text-primary">Budgets &amp; forecast</h2>
        {tag ? <Pill tone={tag.tone}>{tag.text}</Pill> : null}
      </div>

      <Card className="mt-6 px-4 pt-4 pb-5">
        <span className="type-body-medium text-text-primary">Spend to month end</span>
        {chart ? (
          <TrendChart
            className="mt-4"
            label="Spend to month end"
            height={150}
            ticks={false}
            series={[{ id: "spend", label: "Spend", color: "var(--text-primary)", values: chart.values, ...(chart.dashedFrom != null ? { dashedFrom: chart.dashedFrom } : {}) }]}
            {...(owner ? { cap: { value: usd(owner.capMicroUsd), label: `Cap ${formatUsd(usd(owner.capMicroUsd), true)}` } } : {})}
          />
        ) : <div aria-hidden className="mt-4 h-[150px] rounded-md bg-surface-sunken" />}
        <p className="type-small m-0 mt-4 text-text-muted">{caption}</p>
      </Card>

      <Card className="mt-7 flex flex-col gap-2 px-4 pt-4 pb-4" label="Caps">
        <div className="flex items-center">
          <span className="type-body-medium flex-1 text-text-primary">Caps</span>
          <Button size="sm" variant="ghost" icon={Plus} onClick={() => setEditing("new")} disabled={!budgets}>Add cap</Button>
        </div>
        {!budgets ? <SkeletonRows count={2} height={42} /> : null}
        {budgets && budgets.budgets.length === 0 ? <p className="type-small m-0 py-2 text-text-muted">No caps yet. Add one to get a warning at 80% and a stop at 100%.</p> : null}
        {budgets?.budgets.map((budget, index) => (
          <CapBar
            key={`${budget.scope}:${budget.scopeId}`}
            name={budget.scope === "agent" ? `${budget.label} (agent)` : budget.label}
            caption={budget.spentMicroUsd != null ? `${formatUsd(usd(budget.spentMicroUsd), true)} of ${formatUsd(usd(budget.capMicroUsd), true)}` : `Not tracked yet · cap ${formatUsd(usd(budget.capMicroUsd), true)}`}
            percent={budget.spentMicroUsd != null ? (budget.spentMicroUsd / budget.capMicroUsd) * 100 : 0}
            color={CAP_COLORS[index % CAP_COLORS.length]!}
            onSelect={() => setEditing(budget)}
          />
        ))}
      </Card>

      <Card className="mt-7">
        <SettingsRow
          title="When a cap is reached"
          description="What agents do next."
          control={<Select label="When a cap is reached" value={onCap} options={ON_CAP} disabled={!budgets?.budgets.length} onChange={(value) => void write(withBudget(budgets!.budgets.map((budget) => ({ ...budget, onCap: value })), null, null))} />}
        />
        <SettingsRow
          title="If no accounts are left"
          description="Pause and ask me once."
          control={<Select label="If no accounts are left" value={prefs.noAccountsLeft} options={NO_ACCOUNTS} onChange={(value) => prefs.set("noAccountsLeft", value)} />}
        />
      </Card>

      {editing ? (
        <CapDialog
          budget={editing === "new" ? null : editing}
          taken={budgets?.budgets ?? []}
          onCap={onCap}
          onClose={() => setEditing(null)}
          onSave={async (next) => {
            const ok = await write(withBudget(budgets?.budgets ?? [], next, editing === "new" ? null : editing));
            if (ok) setEditing(null);
          }}
          onRemove={editing === "new" ? null : async () => {
            const ok = await write(withBudget(budgets?.budgets ?? [], null, editing));
            if (ok) setEditing(null);
          }}
        />
      ) : null}
    </div>
  );
}

type Scope = "owner" | "agent:codex" | "agent:claude" | "project";

function CapDialog({ budget, taken, onCap, onClose, onSave, onRemove }: {
  budget: Budget | null;
  taken: readonly Budget[];
  onCap: Budget["onCap"];
  onClose(): void;
  onSave(next: Budget): Promise<void>;
  onRemove: (() => Promise<void>) | null;
}) {
  const initialScope: Scope = !budget ? (taken.some((item) => item.scope === "owner") ? "project" : "owner") : budget.scope === "owner" ? "owner" : budget.scope === "agent" ? (`agent:${budget.scopeId}` as Scope) : "project";
  const [scope, setScope] = useState<Scope>(initialScope);
  const [name, setName] = useState(budget?.scope === "project" ? budget.label : "");
  const [amount, setAmount] = useState(budget ? String(Math.round(usd(budget.capMicroUsd))) : "");
  const [busy, setBusy] = useState(false);
  const dollars = Number(amount);
  const valid = Number.isFinite(dollars) && dollars >= 1 && dollars <= 1_000_000 && (scope !== "project" || name.trim().length > 0);
  const scopes: SelectOption<Scope>[] = [
    { value: "owner", label: "All usage" },
    { value: "agent:codex", label: "Codex (agent)" },
    { value: "agent:claude", label: "Claude (agent)" },
    { value: "project", label: "A project" },
  ];

  const submit = async () => {
    if (!valid) return;
    setBusy(true);
    const next: Budget = scope === "owner"
      ? { scope: "owner", scopeId: "owner", label: "All usage", capMicroUsd: Math.round(dollars) * 1_000_000, onCap }
      : scope === "project"
        ? { scope: "project", scopeId: scopeIdFor(name), label: name.trim().slice(0, 64), capMicroUsd: Math.round(dollars) * 1_000_000, onCap }
        : { scope: "agent", scopeId: scope.slice(6), label: scope === "agent:codex" ? "Codex" : "Claude", capMicroUsd: Math.round(dollars) * 1_000_000, onCap };
    await onSave(next);
    setBusy(false);
  };

  return (
    <Dialog
      open
      onClose={onClose}
      title={budget ? `Cap · ${budget.label}` : "Add a cap"}
      description="Monthly, in US dollars. You're told at 80%; at 100% the action below runs."
      width={420}
      footer={(
        <>
          {onRemove ? <Button variant="ghost" className="mr-auto" disabled={busy} onClick={() => { setBusy(true); void onRemove().finally(() => setBusy(false)); }}>Remove cap</Button> : null}
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button variant="primary" loading={busy} disabled={!valid} onClick={() => void submit()}>Save</Button>
        </>
      )}
    >
      <form className="flex flex-col gap-3" onSubmit={(event) => { event.preventDefault(); void submit(); }}>
        <Field label="Applies to">{() => <Select<Scope> label="Applies to" value={scope} options={scopes} onChange={(next) => setScope(next)} />}</Field>
        {scope === "project" ? (
          <Field label="Project">{(id) => <Input id={id} value={name} maxLength={64} placeholder="matrix-os" onChange={(event) => setName(event.target.value)} />}</Field>
        ) : null}
        <Field label="Monthly cap" hint="Whole dollars.">{(id) => <Input id={id} data-autofocus inputMode="numeric" lead={<span className="type-body text-text-muted">$</span>} value={amount} onChange={(event) => setAmount(event.target.value.replace(/[^0-9]/g, "").slice(0, 7))} />}</Field>
      </form>
    </Dialog>
  );
}
