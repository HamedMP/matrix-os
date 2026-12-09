import { useCallback, useRef, useState, type FormEvent } from "react";
import { Plus, RefreshCw, Sparkles } from "lucide-react";
import { ScheduleConflictError, type Schedule, type ScheduleClient } from "@matrix-os/contracts/schedules";
import { Button } from "../Button.js";
import { Input } from "../Input.js";
import { Pill } from "../studio/primitives/Pill.js";
import { Switch } from "../studio/primitives/Switch.js";
import { describeTrigger } from "../schedules/describe-trigger.js";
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

/**
 * One automation row. It owns its switch: `confirmed` is the server's last word, `desired` the
 * person's last choice. Only one save runs at a time; when it returns, the latest choice is sent on
 * the revision that came back, so quick toggles never race each other or look like someone else's
 * change. A failed save rolls back to `confirmed`; a real conflict keeps the choice visible.
 */
function AutomationRow({ client, initial }: { client: ScheduleClient; initial: Schedule }) {
  const [confirmed, setConfirmed] = useState(initial);
  const [desired, setDesired] = useState(initial.enabled);
  const [conflict, setConflict] = useState<Schedule | null>(null);
  const [error, setError] = useState(false);
  const confirmedRef = useRef(initial);
  const desiredRef = useRef(initial.enabled);
  const saving = useRef(false);

  const pump = async () => {
    if (saving.current) return;
    saving.current = true;
    try {
      while (desiredRef.current !== confirmedRef.current.enabled) {
        const saved = await client.setEnabled(confirmedRef.current.id, { enabled: desiredRef.current, baseRevision: confirmedRef.current.revision });
        confirmedRef.current = saved;
        setConfirmed(saved);
      }
    } catch (failure: unknown) {
      if (failure instanceof ScheduleConflictError) {
        // Someone else changed it: keep the person's choice visible until they pick.
        setConflict(failure.current);
      } else {
        console.warn("[simple-mode] automation toggle failed", failure instanceof Error ? failure.name : "UnknownError");
        desiredRef.current = confirmedRef.current.enabled;
        setDesired(confirmedRef.current.enabled);
        setError(true);
      }
    } finally {
      saving.current = false;
    }
  };
  const toggle = (enabled: boolean) => {
    desiredRef.current = enabled;
    setDesired(enabled);
    setError(false);
    if (!conflict) void pump();
  };
  const keepMine = (theirs: Schedule) => {
    confirmedRef.current = theirs;
    setConfirmed(theirs);
    setConflict(null);
    void pump();
  };
  const takeTheirs = (theirs: Schedule) => {
    confirmedRef.current = theirs;
    desiredRef.current = theirs.enabled;
    setConfirmed(theirs);
    setDesired(theirs.enabled);
    setConflict(null);
  };

  return (
    <li className="sm-auto-row">
      <RefreshCw aria-hidden strokeWidth={1.75} />
      <span className="sm-row-text"><strong>{confirmed.name}</strong><span>{triggerLine(confirmed)}</span></span>
      <span className="sm-auto-runs">{confirmed.runCount} {confirmed.runCount === 1 ? "run" : "runs"}</span>
      <span className="sm-auto-saved"><Pill tone={desired ? "done" : "neutral"}>{savedPerWeek(confirmed.savedMinutesPerWeek)}</Pill></span>
      <Switch checked={desired} label={confirmed.name} onCheckedChange={toggle} />
      {conflict ? (
        <span className="sm-auto-conflict">
          <span role="alert">Someone else changed this.</span>
          <Button tone="studio" size="sm" variant="outline" onClick={() => takeTheirs(conflict)}>Their change</Button>
          <Button tone="studio" size="sm" onClick={() => keepMine(conflict)}>Keep mine</Button>
        </span>
      ) : error ? <span className="sm-auto-conflict" role="alert">Couldn’t save. Try again.</span> : null}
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
