import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Plus, RefreshCw, Sparkles } from "lucide-react";
import { ScheduleConflictError, type Schedule, type ScheduleClient } from "@matrix-os/contracts/schedules";
import { Button } from "../Button.js";
import { Pill } from "../studio/primitives/Pill.js";
import { Switch } from "../studio/primitives/Switch.js";
import { describeTrigger } from "../schedules/describe-trigger.js";
import { useSimpleData } from "./use-simple-data.js";

function hoursPerWeek(minutes: number): string {
  const hours = Math.round(minutes / 60);
  return `${Math.max(hours, minutes > 0 ? 1 : 0)} h saved / week`;
}

/** Simple mode's sentence for a schedule: the shared trigger description plus its condition. */
function triggerLine(schedule: Schedule): string {
  const when = describeTrigger(schedule.trigger, "sentence");
  return schedule.condition ? `${when} · ${schedule.condition}` : when;
}

type RowState = { item: Schedule; conflict: Schedule | null; error: boolean };

function AutomationRow({ state, onToggle, onKeepMine, onTakeTheirs }: {
  state: RowState;
  onToggle: (enabled: boolean) => void;
  onKeepMine: () => void;
  onTakeTheirs: () => void;
}) {
  const { item, conflict, error } = state;
  return (
    <li className="sm-auto-row">
      <RefreshCw aria-hidden strokeWidth={1.75} />
      <span className="sm-row-text"><strong>{item.name}</strong><span>{triggerLine(item)}</span></span>
      <span className="sm-auto-runs">{item.runCount} {item.runCount === 1 ? "run" : "runs"}</span>
      <Pill tone={item.enabled ? "done" : "neutral"}>{hoursPerWeek(item.savedMinutesPerWeek)}</Pill>
      <Switch checked={item.enabled} label={item.name} onCheckedChange={onToggle} />
      {conflict ? (
        <span className="sm-auto-conflict" role="alert">
          Someone else changed this.
          <Button tone="studio" size="sm" variant="outline" onClick={onTakeTheirs}>Their change</Button>
          <Button tone="studio" size="sm" onClick={onKeepMine}>Keep mine</Button>
        </span>
      ) : error ? <span className="sm-auto-conflict" role="alert">Couldn’t save. Try again.</span> : null}
    </li>
  );
}

/**
 * Figma 31.2 Simple mode Automations: the shared schedules (same model and client as Studio
 * Schedules 3e.2) in plain words, with an optimistic, revision-checked on/off switch.
 */
export function SimpleAutomations({ client, onNew, onDescribe }: { client: ScheduleClient; onNew: () => void; onDescribe: (text: string) => void }) {
  const list = useSimpleData(useCallback((signal: AbortSignal) => client.list(signal), [client]));
  const [rows, setRows] = useState<RowState[]>([]);
  const [rule, setRule] = useState("");
  useEffect(() => {
    if (list.kind === "ready") setRows(list.data.items.map((item) => ({ item, conflict: null, error: false })));
  }, [list]);

  const patch = (id: string, change: (row: RowState) => RowState) => setRows((current) => current.map((row) => (row.item.id === id ? change(row) : row)));
  const save = async (id: string, enabled: boolean, baseRevision: number) => {
    try {
      const saved = await client.setEnabled(id, { enabled, baseRevision });
      patch(id, () => ({ item: saved, conflict: null, error: false }));
    } catch (error: unknown) {
      if (error instanceof ScheduleConflictError) {
        // Keep the person's choice visible; they decide between theirs and ours.
        patch(id, (row) => ({ ...row, conflict: error.current }));
        return;
      }
      console.warn("[simple-mode] automation toggle failed", error instanceof Error ? error.name : "UnknownError");
      patch(id, (row) => ({ item: { ...row.item, enabled: !enabled }, conflict: null, error: true }));
    }
  };
  const toggle = (row: RowState, enabled: boolean) => {
    patch(row.item.id, (current) => ({ ...current, item: { ...current.item, enabled }, error: false }));
    void save(row.item.id, enabled, row.item.revision);
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const text = rule.trim();
    if (!text) return;
    onDescribe(text);
    setRule("");
  };

  return (
    <div className="sm-page">
      <header className="sm-page-head">
        <h2>Automations</h2>
        <Button tone="studio" onClick={onNew}><Plus size={14} aria-hidden /> New automation</Button>
      </header>
      <form className="sm-describe" onSubmit={submit}>
        <Sparkles aria-hidden strokeWidth={1.75} />
        <input aria-label="Describe a rule" value={rule} maxLength={500} placeholder="Describe a rule (e.g. “Auto-approve refunds under $50”)" onChange={(event) => setRule(event.target.value)} />
      </form>
      {list.kind === "error" ? <p className="sm-empty">Automations could not load. Try again in a moment.</p>
        : list.kind === "ready" && rows.length === 0 ? <p className="sm-empty">No automations yet. Describe one above.</p>
          : (
            <ul className="sm-auto-list" aria-busy={list.kind === "loading"}>
              {rows.map((row) => (
                <AutomationRow key={row.item.id} state={row} onToggle={(enabled) => toggle(row, enabled)}
                  onKeepMine={() => { const mine = row.item.enabled; patch(row.item.id, (r) => ({ ...r, conflict: null })); void save(row.item.id, mine, row.conflict!.revision); }}
                  onTakeTheirs={() => patch(row.item.id, (r) => ({ item: r.conflict!, conflict: null, error: false }))} />
              ))}
            </ul>
          )}
    </div>
  );
}
