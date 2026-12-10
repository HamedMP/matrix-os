import { Laptop, Monitor, Server } from "lucide-react";
import { SettingsSegmented } from "../settings/SettingsSegmented.js";
import { SettingsCard, SettingsRow } from "../settings/SettingsRow.js";
import { Switch } from "../studio/primitives/Switch.js";

export interface SettingsComputerChoice {
  id: string;
  label: string;
  /** Mark only: a Matrix computer, This computer (local) or an SSH/owned server. */
  kind: "matrix" | "local" | "server";
}

const MARKS = { matrix: Monitor, local: Laptop, server: Server } as const;

/**
 * Figma 93.6 `3511:248548`: Agents & providers reads one computer at a time. The switcher appears only when the owner
 * has more than one computer; the subtitle always says logins are per computer.
 */
export function ComputerSwitcher({ computers, selectedId, onSelect }: {
  computers: readonly SettingsComputerChoice[];
  selectedId: string;
  onSelect(id: string): void;
}) {
  return (
    <section className="matrix-ap-computer" aria-label="Computer">
      <div>
        <h2>Computer</h2>
        <p>Each computer keeps its own logins.</p>
      </div>
      {computers.length > 1 ? (
        <SettingsSegmented label="Computer" value={selectedId} onChange={onSelect}
          options={computers.map((computer) => {
            const Mark = MARKS[computer.kind];
            return { id: computer.id, label: computer.label, icon: <Mark aria-hidden size={13} strokeWidth={1.75} /> };
          })} />
      ) : null}
    </section>
  );
}

type Toggle = { checked: boolean; onCheckedChange(checked: boolean): void; disabled?: boolean };

/**
 * Figma 93.6: settings that belong to the selected computer itself. Each row shows only when that computer reports a
 * writer for it (matrix-node owns both); with none, the card is not shown.
 */
export function ComputerLoginCard({ computerLabel, homeFolder, reach }: { computerLabel: string; homeFolder?: Toggle; reach?: Toggle }) {
  if (!homeFolder && !reach) return null;
  return (
    <section className="mx-provider-defaults matrix-ap-computer-card" aria-label={computerLabel}>
      <h3 className="mx-settings-card__title">{computerLabel}</h3>
      <SettingsCard>
        {homeFolder ? <SettingsRow label="Use my home folder" description="Keeps ~/.claude and ~/.codex logins working."
          control={<Switch label="Use my home folder" {...homeFolder} />} /> : null}
        {reach ? <SettingsRow label="Reach from my devices" description="Private network only. Never the open LAN."
          control={<Switch label="Reach from my devices" {...reach} />} /> : null}
      </SettingsCard>
    </section>
  );
}
