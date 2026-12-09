import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Plus, RefreshCw, Sparkles } from "lucide-react";
import { SimpleModeConflictError, type SimpleAutomation, type SimpleModeClient } from "@matrix-os/contracts/simple-mode";
import { Button } from "../Button.js";
import { Pill } from "../studio/primitives/Pill.js";
import { Switch } from "../studio/primitives/Switch.js";
import { useSimpleData } from "./use-simple-data.js";

function hoursPerWeek(minutes: number): string {
  const hours = Math.round(minutes / 60);
  return `${Math.max(hours, minutes > 0 ? 1 : 0)} h saved / week`;
}

type RowState = { item: SimpleAutomation; conflict: SimpleAutomation | null; error: boolean };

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
      <span className="sm-row-text"><strong>{item.name}</strong><span>{item.trigger}</span></span>
      <span className="sm-auto-runs">{item.runs} {item.runs === 1 ? "run" : "runs"}</span>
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

/** Figma 31.2 Simple mode Automations: describe a rule, and switch automations on or off (optimistic). */
export function SimpleAutomations({ client, onNew, onDescribe }: { client: SimpleModeClient; onNew: () => void; onDescribe: (text: string) => void }) {
  const list = useSimpleData(useCallback((signal: AbortSignal) => client.automations(signal), [client]));
  const [rows, setRows] = useState<RowState[]>([]);
  const [rule, setRule] = useState("");
  useEffect(() => {
    if (list.kind === "ready") setRows(list.data.items.map((item) => ({ item, conflict: null, error: false })));
  }, [list]);

  const patch = (id: string, change: (row: RowState) => RowState) => setRows((current) => current.map((row) => (row.item.id === id ? change(row) : row)));
  const save = async (id: string, enabled: boolean, baseRevision: number) => {
    try {
      const saved = await client.setAutomationEnabled(id, { enabled, baseRevision });
      patch(id, () => ({ item: saved, conflict: null, error: false }));
    } catch (error: unknown) {
      if (error instanceof SimpleModeConflictError) {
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
