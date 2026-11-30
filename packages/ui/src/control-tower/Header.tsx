"use client";

import { X } from "lucide-react";
import type { FactoryFileSummary, FactoryMetrics } from "@matrix-os/contracts/factory/client";
import { Button } from "../Button.js";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../Select.js";
import type { FactoryStatus } from "./client.js";
import { metricsSummary } from "./model.js";
import { focusRing, tone } from "./style.js";

const ALL_FACTORIES = "__all__";

/** Title, the factory picker (several factories), New task and Hire, the metrics strip, and Connect links for missing integrations (owner). */
export function ControlTowerHeader({ factoryName, factories, factoryId, onSelectFactory, owner, metrics, integrations, onConnect, onNewTask, onHire }: {
  factoryName: string | null;
  factories: readonly FactoryFileSummary[];
  /** The picked factory, or null for all of them. */
  factoryId: string | null;
  onSelectFactory(factoryId: string | null): void;
  owner: boolean;
  metrics: FactoryMetrics | null;
  integrations: FactoryStatus["integrations"];
  onConnect?(integration: "linear" | "slack"): void;
  onNewTask?(): void;
  onHire(): void;
}) {
  const missing = owner && onConnect ? (["linear", "slack"] as const).filter((name) => !integrations[name]) : [];
  return <>
    <header className="flex flex-wrap items-center gap-2 px-4 pb-2 pt-3">
      <h1 className="text-[15px] font-semibold" style={tone.primary}>Control Tower{factoryName && factories.length < 2 ? ` · ${factoryName}` : ""}</h1>
      {factories.length > 1 ? <Select value={factoryId ?? ALL_FACTORIES} onValueChange={(value) => onSelectFactory(value === ALL_FACTORIES ? null : value)}>
        <SelectTrigger size="sm" aria-label="Factory"><SelectValue /></SelectTrigger>
        <SelectContent>
          <SelectItem value={ALL_FACTORIES}>All factories</SelectItem>
          {factories.map((factory) => <SelectItem key={factory.id} value={factory.id}>{factory.name}</SelectItem>)}
        </SelectContent>
      </Select> : null}
      <span className="ml-auto flex gap-2">
        {onNewTask ? <Button variant="secondary" size="sm" onClick={onNewTask}>New task</Button> : null}
        {owner ? <Button size="sm" onClick={onHire}>Hire</Button> : null}
      </span>
    </header>
    {metrics ? <p className="flex flex-wrap gap-x-3 px-4 pb-2 text-[12.5px]" style={tone.secondary} aria-label="Metrics">
      {metricsSummary(metrics).map((part) => <span key={part}>{part}</span>)}
    </p> : null}
    {missing.length && onConnect ? <p className="flex flex-wrap items-center gap-2 px-4 pb-2 text-[12.5px]" style={tone.muted}>
      {missing.map((name) => <button key={name} type="button" className={`underline ${focusRing}`} onClick={() => onConnect(name)}>
        Connect {name === "linear" ? "Linear" : "Slack"}
      </button>)}
      <span>to start runs and steer them from there.</span>
    </p> : null}
  </>;
}

export function NoticeToast({ notice, onDismiss }: { notice: string; onDismiss(): void }) {
  return <div role="alert" className="absolute bottom-4 left-1/2 flex max-w-[min(480px,calc(100%-32px))] -translate-x-1/2 items-center gap-3 rounded-[14px] border px-3.5 py-2.5 text-[13px] shadow-lg"
    style={{ zIndex: 2, borderColor: "var(--border-default, var(--border))", background: "var(--bg-overlay, var(--popover, var(--card)))", ...tone.primary }}>
    <span>{notice}</span>
    <button type="button" aria-label="Dismiss" onClick={onDismiss} className={`grid size-6 shrink-0 place-items-center rounded-md hover:bg-[var(--bg-hover)] ${focusRing}`}><X size={13} aria-hidden /></button>
  </div>;
}
