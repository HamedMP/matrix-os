import { useState } from "react";
import { Cloud, Plus, Server, Terminal, MonitorSmartphone } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { Button } from "../../Button.js";
import { Input } from "../../Input.js";
import { MachineChip } from "../primitives/MachineChip.js";
import type { MachineConnection } from "../primitives/primitive-model.js";
import type { StudioComputerIconKind } from "../icon-map.js";
import { StudioDialog } from "../shell/StudioDialog.js";
import { EmptyState } from "../shell/EmptyState.js";

export interface ComputersPageEntry {
  id: string;
  label: string;
  kind: StudioComputerIconKind;
  /** "Matrix computer · eu-central", "Local", "SSH · matrix@build-server.local". */
  kindLabel: string;
  connection: MachineConnection;
  version?: string;
  running?: string;
  lastSeen?: string;
  /** Only SSH machines can be removed here; Matrix computers are managed in Billing. */
  removable?: boolean;
}

export type AddComputerChoice = "ssh" | "wsl" | "matrix" | "remote";

const CHOICES: Array<{ id: AddComputerChoice; icon: LucideIcon; title: string; body: string }> = [
  { id: "ssh", icon: Server, title: "SSH server", body: "Any Linux or macOS machine you can SSH into." },
  { id: "wsl", icon: Terminal, title: "WSL distro", body: "Runs terminals and agents inside WSL on This computer." },
  { id: "matrix", icon: Cloud, title: "Matrix computer", body: "Free cloud computer that sleeps when idle, or always on from Starter. Needs an account." },
  { id: "remote", icon: MonitorSmartphone, title: "Remote Matrix runtime", body: "Self-hosted Matrix on your own server, by URL." },
];

/** Figma 17.10 Add computer `3086:35717`: only the choices this host can do are listed (hidden, not disabled). */
export function AddComputerChooser({ available, onChoose }: { available: readonly AddComputerChoice[]; onChoose: (choice: AddComputerChoice) => void }) {
  const allowed = new Set(available);
  return (
    <ul className="st-add-computer" aria-label="Add a computer">
      {CHOICES.filter((c) => allowed.has(c.id)).map((choice) => (
        <li key={choice.id}>
          <button type="button" className="st-welcome-choice" onClick={() => onChoose(choice.id)}>
            <span className="st-empty-glyph" aria-hidden><choice.icon strokeWidth={1.75} /></span>
            <span className="st-welcome-choice-text">
              <span className="st-welcome-choice-title">{choice.title}</span>
              <span className="st-welcome-choice-body">{choice.body}</span>
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}

function RemoveDialog({ entry, onCancel, onConfirm }: { entry: ComputersPageEntry; onCancel: () => void; onConfirm: () => void }) {
  const [typed, setTyped] = useState("");
  return (
    <StudioDialog
      open
      onClose={onCancel}
      title={`Remove ${entry.label}?`}
      description={`Matrix stops showing ${entry.label}. Terminals and agents already running there keep running on that machine, and nothing on it is deleted.`}
      footer={<>
        <Button tone="studio" variant="ghost" size="sm" onClick={onCancel}>Cancel</Button>
        <Button tone="studio" variant="destructive" size="sm" disabled={typed !== entry.label} onClick={onConfirm}>Remove</Button>
      </>}
    >
      <div style={{ marginTop: 12 }}>
        <Input tone="studio" label={`Type ${entry.label} to confirm`} value={typed} onChange={(event) => setTyped(event.target.value)} autoFocus />
      </div>
    </StudioDialog>
  );
}

export interface ComputersPageProps {
  computers: readonly ComputersPageEntry[];
  addChoices: readonly AddComputerChoice[];
  onAdd: (choice: AddComputerChoice) => void;
  onOpen: (id: string) => void;
  onReconnect: (id: string) => void;
  onRemove: (id: string) => void;
}

/** Figma 3f.2 Computers `3046:9018` / 3g.8 Settings · Computers `3049:12637` (R23). */
export function ComputersPage({ computers, addChoices, onAdd, onOpen, onReconnect, onRemove }: ComputersPageProps) {
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<ComputersPageEntry | null>(null);
  return (
    <div className="st-root st-overview" aria-label="Computers">
      <header className="st-overview-head">
        <h2 className="st-dialog-title">Computers <span className="st-row-meta">{computers.length}</span></h2>
        <span className="st-section-header-spacer" />
        <Button tone="studio" variant="outline" size="sm" onClick={() => setAdding((v) => !v)}><Plus aria-hidden />Add a computer</Button>
      </header>
      {adding ? <AddComputerChooser available={addChoices} onChoose={(choice) => { setAdding(false); onAdd(choice); }} /> : null}
      {computers.length === 0 ? (
        <EmptyState icon={Server} title="No computers yet" description="Add This computer, an SSH server or a Matrix computer." />
      ) : (
        <div className="st-overview-grid">
          {computers.map((computer) => (
            <section key={computer.id} className="st-overview-card" aria-label={computer.label}>
              <div className="st-overview-head">
                <MachineChip name={computer.label} kind={computer.kind} connection={computer.connection} />
              </div>
              <dl className="st-computer-facts">
                <dt>Where</dt><dd>{computer.kindLabel}</dd>
                {computer.version ? <><dt>Version</dt><dd>{computer.version}</dd></> : null}
                <dt>Running</dt><dd>{computer.running ?? "Nothing running"}</dd>
                {computer.lastSeen ? <><dt>Last seen</dt><dd>{computer.lastSeen}</dd></> : null}
              </dl>
              <div className="st-empty-actions">
                <Button tone="studio" variant="secondary" size="sm" onClick={() => onOpen(computer.id)}>Open in tab</Button>
                {computer.connection === "offline" || computer.connection === "unavailable" ? <Button tone="studio" variant="ghost" size="sm" onClick={() => onReconnect(computer.id)}>Reconnect</Button> : null}
                {computer.removable ? <Button tone="studio" variant="ghost" size="sm" onClick={() => setRemoving(computer)}>Remove…</Button> : null}
              </div>
            </section>
          ))}
        </div>
      )}
      {removing ? <RemoveDialog entry={removing} onCancel={() => setRemoving(null)} onConfirm={() => { onRemove(removing.id); setRemoving(null); }} /> : null}
    </div>
  );
}
