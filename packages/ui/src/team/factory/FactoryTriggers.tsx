import { useState } from "react";
import { CalendarClock, Mail, Plus } from "lucide-react";
import { Button } from "../../Button.js";
import { Dialog } from "../../Dialog.js";
import { Input } from "../../Input.js";
import { ChatImportSourceIcon } from "../../chat/ChatImportSource.js";
import { MachineChip } from "../../studio/primitives/MachineChip.js";
import { Switch } from "../../studio/primitives/Switch.js";
import { triggers, type TriggerFixture } from "./trigger-fixtures.js";
import "./factory.css";

export function TriggerMark({ source }: Pick<TriggerFixture, "source">) {
  if (source === "Email") return <Mail size={18} aria-label="Email" />;
  if (source === "Schedule") return <CalendarClock size={18} aria-label="Schedule" />;
  return <i className="fx-mark" data-source={source} role="img" aria-label={source} />;
}

export function FactoryTriggers({ onOpenRun }: { onOpenRun?: (id: string) => void }) {
  const [rows, setRows] = useState(triggers);
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState("");
  return <section className="fx-frame" aria-label="Triggers">
    <header className="fx-header"><h1>Triggers</h1><span>Every run links back to its source</span>
      <Button tone="studio" size="sm" onClick={() => setAdding(true)}><Plus />New trigger</Button>
    </header>
    <div className="fx-padding"><ul className="fx-triggers">{rows.map(row => <li key={row.id}>
      <TriggerMark source={row.source} />
      <div className="fx-trigger-title">{onOpenRun && row.today > 0
        ? <Button tone="studio" variant="ghost" size="sm" onClick={() => onOpenRun(row.id)}>{row.name}</Button> : <strong>{row.name}</strong>}
        <span>{row.context}</span>
      </div>
      <ChatImportSourceIcon harness={row.agent} imported={false} size={16} /><MachineChip kind="matrix" connection="connected" name={row.computer} />
      <span className="fx-trigger-count">{row.today} today</span>
      <Switch label={row.name} checked={row.enabled} onCheckedChange={enabled => setRows(prev => prev.map(item => item.id === row.id ? { ...item, enabled } : item))} />
    </li>)}</ul></div>
    <Dialog open={adding} onClose={() => setAdding(false)} tone="studio" aria-label="New trigger">
      <form className="fx-form" onSubmit={event => {
        event.preventDefault();
        const title = name.trim();
        if (!title) return;
        setRows(prev => [...prev, { id: "local-" + prev.length, name: title, source: "Linear", context: "Project matrix-os", agent: "claude", computer: "cloud worker", enabled: true, today: 0 }]);
        setName(""); setAdding(false);
      }}>
        <h2>New trigger</h2><p>Linear · cloud worker</p><label>Name<Input value={name} onChange={event => setName(event.target.value)} required maxLength={100} /></label>
        <div><Button tone="studio" variant="ghost" onClick={() => setAdding(false)}>Cancel</Button>
          <Button tone="studio" type="submit" disabled={!name.trim()}>Add trigger</Button></div>
      </form>
    </Dialog>
  </section>;
}
