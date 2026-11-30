"use client";

import { Check, Factory, Link2, Plus, X } from "lucide-react";
import type { FactoryFileSummary, FactoryMetrics } from "@matrix-os/contracts/factory/client";
import { Button } from "../Button.js";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../Select.js";
import type { FactoryStatus } from "./client.js";
import { kpiTiles } from "./team-model.js";

const ALL_FACTORIES = "__all__";

/** Title, the factory (a picker when there are several), Linked accounts, New task and Hire (owner), and Connect for missing integrations (owner). */
export function ControlTowerHeader({ factoryName, factories, factoryId, onSelectFactory, owner, integrations, onConnect, onNewTask, onHire, onChangeGithubToken, onLinkedAccounts }: {
  factoryName: string | null;
  factories: readonly FactoryFileSummary[];
  /** The picked factory, or null for all of them. */
  factoryId: string | null;
  onSelectFactory(factoryId: string | null): void;
  owner: boolean;
  integrations: FactoryStatus["integrations"];
  onConnect?(integration: "linear" | "slack"): void;
  onNewTask?(): void;
  /** Omitted in the first run, where the hero carries the one primary action. */
  onHire?(): void;
  /** Local test mode, owner, token saved: shows "GitHub connected" with a change action. The token itself is never shown. */
  onChangeGithubToken?(): void;
  /** Opens the Linked accounts panel (owner and members). */
  onLinkedAccounts?(): void;
}) {
  const missing = owner && onConnect ? (["linear", "slack"] as const).filter((name) => !integrations[name]) : [];
  return <header className="ct-header">
    <h1 className="ct-header__title">Control Tower</h1>
    {factories.length > 1 ? <Select value={factoryId ?? ALL_FACTORIES} onValueChange={(value) => onSelectFactory(value === ALL_FACTORIES ? null : value)}>
      <SelectTrigger size="sm" aria-label="Factory"><Factory size={13} aria-hidden /><SelectValue /></SelectTrigger>
      <SelectContent>
        <SelectItem value={ALL_FACTORIES}>All factories</SelectItem>
        {factories.map((factory) => <SelectItem key={factory.id} value={factory.id}>{factory.name}</SelectItem>)}
      </SelectContent>
    </Select> : factoryName ? <span className="ct-header__factory"><Factory size={13} aria-hidden />{factoryName}</span> : null}
    <span className="ct-header__actions">
      {onChangeGithubToken ? <span className="ct-chip" style={{ height: 32, borderRadius: 10, paddingRight: 2 }}>
        <Check size={13} aria-hidden style={{ color: "var(--ct-success-text)" }} />GitHub connected
        <button type="button" className="ct-link" style={{ height: 28, padding: "0 8px" }} aria-label="Change GitHub token" onClick={onChangeGithubToken}>Change</button>
      </span> : null}
      {onLinkedAccounts ? <button type="button" className="ct-link" onClick={onLinkedAccounts}><Link2 size={14} aria-hidden />Linked accounts</button> : null}
      {missing.map((name) => <button key={name} type="button" className="ct-link" onClick={() => onConnect?.(name)}>
        Connect {name === "linear" ? "Linear" : "Slack"}
      </button>)}
      {onNewTask ? <Button variant="secondary" onClick={onNewTask}>New task</Button> : null}
      {owner && onHire ? <Button onClick={onHire}><Plus size={15} aria-hidden />Hire</Button> : null}
    </span>
  </header>;
}

/** Runs, merged clean rate, cost per merged PR with its basis, and assign → PR, with quiet values before there is data. */
export function KpiTiles({ metrics }: { metrics: FactoryMetrics | null }) {
  return <dl className="ct-kpis" aria-label="Metrics">
    {kpiTiles(metrics).map((tile) => <div key={tile.id} className="ct-kpi">
      <dt className="ct-kpi__label">{tile.label}</dt>
      <dd className="ct-kpi__value" data-empty={tile.value === null ? "" : undefined} style={{ margin: 0 }}>{tile.value ?? "–"}</dd>
      <dd className="ct-kpi__detail" style={{ margin: 0 }}>{tile.detail}</dd>
    </div>)}
  </dl>;
}

export function NoticeToast({ notice, onDismiss }: { notice: string; onDismiss(): void }) {
  return <div role="alert" className="ct-toast">
    <span>{notice}</span>
    <button type="button" aria-label="Dismiss" onClick={onDismiss} className="ct-icon-btn"><X size={14} aria-hidden /></button>
  </div>;
}
