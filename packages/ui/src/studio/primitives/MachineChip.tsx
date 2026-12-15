import { STUDIO_COMPUTER_ICONS, type StudioComputerIconKind } from "../icon-map.js";
import { machineConnectionLabel, type MachineConnection } from "./primitive-model.js";

export interface MachineChipProps {
  name: string;
  kind: StudioComputerIconKind;
  connection: MachineConnection;
  stale?: boolean;
  /** Tab-strip size: no border, 18 px. */
  compact?: boolean;
}

/** Figma Machine chip `3031:674` (connected, reconnecting, offline). */
export function MachineChip({ name, kind, connection, stale, compact }: MachineChipProps) {
  const Icon = STUDIO_COMPUTER_ICONS[kind];
  return (
    <span className="st-machine-chip" data-state={connection} data-compact={compact ? "true" : undefined} title={`${name} · ${machineConnectionLabel(connection)}`}>
      <span className="st-dot" data-state={connection} data-stale={stale ? "true" : undefined} aria-hidden />
      <Icon aria-hidden strokeWidth={1.75} />
      <span aria-label={`${name}, ${machineConnectionLabel(connection)}`}>{name}</span>
    </span>
  );
}

