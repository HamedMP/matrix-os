import { useCallback, useState, type FormEvent } from "react";
import { Plus, RefreshCw, Sparkles } from "lucide-react";
import type { Schedule, ScheduleClient } from "@matrix-os/contracts/schedules";
import { Button } from "../Button.js";
import { Input } from "../Input.js";
import { Pill } from "../studio/primitives/Pill.js";
import { Switch } from "../studio/primitives/Switch.js";
import { describeTrigger } from "../schedules/describe-trigger.js";
import { useScheduleToggle } from "../schedules/use-schedule-toggle.js";
import { SimpleLoadError, SimpleStaleNote } from "./SimpleLoadStates.js";
import { useSimpleData } from "./use-simple-data.js";

function savedPerWeek(minutes: number): string {
  return minutes < 60 ? `${minutes} min saved / week` : `${Math.round(minutes / 60)} h saved / week`;
}

/** Simple mode's sentence for a schedule: the shared trigger description plus its condition. */
function triggerLine(schedule: Schedule): string {
  const when = describeTrigger(schedule.trigger, "sentence");
  return schedule.condition ? `${when} · ${schedule.condition}` : when;
}

/** One automation row; the switch logic is shared with Studio Schedules (`useScheduleToggle`). */
function AutomationRow({ client, initial }: { client: ScheduleClient; initial: Schedule }) {
  const { confirmed, enabled, conflict, failed, toggle, keepMine, takeTheirs } = useScheduleToggle(client, initial);
  return (
    <li className="sm-auto-row">
      <RefreshCw aria-hidden strokeWidth={1.75} />
      <span className="sm-row-text"><strong>{confirmed.name}</strong><span>{triggerLine(confirmed)}</span></span>
      <span className="sm-auto-runs">{confirmed.runCount} {confirmed.runCount === 1 ? "run" : "runs"}</span>
      <span className="sm-auto-saved"><Pill tone={enabled ? "done" : "neutral"}>{savedPerWeek(confirmed.savedMinutesPerWeek)}</Pill></span>
      <Switch checked={enabled} label={confirmed.name} onCheckedChange={toggle} />
      {conflict ? (
        <span className="sm-auto-conflict">
          <span role="alert">Someone else changed this.</span>
          <Button tone="studio" size="sm" variant="outline" onClick={takeTheirs}>Their change</Button>
          <Button tone="studio" size="sm" onClick={keepMine}>Keep mine</Button>
        </span>
      ) : failed ? <span className="sm-auto-conflict" role="alert">Couldn’t save. Try again.</span> : null}
    </li>
  );
}

/**
 * Figma 31.2 Simple mode Automations: the shared schedules (same model and client as Studio
 * Schedules 3e.2) in plain words, with a revision-checked on/off switch per row.
 */
export function SimpleAutomations({ client, onNew, onDescribe }: { client: ScheduleClient; onNew: () => void; onDescribe: (text: string) => void }) {
  const list = useSimpleData(useCallback((signal: AbortSignal) => client.list(signal), [client]));
  const [rule, setRule] = useState("");
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const text = rule.trim();
    if (!text) return;
    onDescribe(text);
    setRule("");
  };

  if (list.kind === "error") return <SimpleLoadError what="Automations" offline={list.offline} onRetry={list.reload} />;
  return (
    <div className="sm-page">
      <header className="sm-page-head">
        <h2>Automations</h2>
        <Button tone="studio" onClick={onNew}><Plus size={14} aria-hidden /> New automation</Button>
      </header>
      <form className="sm-describe" onSubmit={submit}>
        <Sparkles aria-hidden strokeWidth={1.75} />
        <Input tone="studio" aria-label="Describe a rule" value={rule} maxLength={500}
          placeholder="Describe a rule, then press Enter (e.g. “Auto-approve refunds under $50”)" onChange={(event) => setRule(event.target.value)} />
      </form>
      {list.kind === "ready" && list.stale ? <SimpleStaleNote onRetry={list.reload} /> : null}
      {list.kind === "ready" && list.data.items.length === 0 ? <p className="sm-empty">No automations yet. Describe one above.</p> : (
        <ul className="sm-auto-list" aria-busy={list.kind === "loading"}>
          {list.kind === "ready" ? list.data.items.map((item) => (
            <AutomationRow key={`${item.id}:${item.revision}`} client={client} initial={item} />
          )) : null}
        </ul>
      )}
    </div>
  );
}
