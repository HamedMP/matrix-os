import { STUDIO_COMPUTER_ICONS, type StudioComputerIconKind } from "../icon-map.js";
import { machineConnectionLabel, type MachineConnection } from "./primitive-model.js";

export interface MachineChipProps {
  name: string;
  kind: StudioComputerIconKind;
  connection: MachineConnection;
  stale?: boolean;
  /** Tab-strip size: no border, 18 px. */
  compact?: boolean;
  /** Status dot and computer icon only; the name stays in the tooltip and accessible name. */
  iconOnly?: boolean;
  /** Shown instead of `name` (tab strip: "Main"); the full name stays in the tooltip and accessible name. */
  shortName?: string;
}

/** Figma tab chips are short: "Main Computer" → "Main"; names without the suffix are unchanged. */
export function shortComputerName(name: string): string {
  const short = name.replace(/\s+computer$/i, "").trim();
  return short.length > 0 ? short : name;
}

/** Figma Machine chip `3031:674` (connected, reconnecting, offline). */
export function MachineChip({ name, kind, connection, stale, compact, iconOnly, shortName }: MachineChipProps) {
  const Icon = STUDIO_COMPUTER_ICONS[kind];
  const label = `${name}, ${machineConnectionLabel(connection)}`;
  if (iconOnly) {
    return (
      <span className="st-machine-chip" data-state={connection} data-icon-only="true" role="img" aria-label={label} title={`${name} · ${machineConnectionLabel(connection)}`}>
        <span className="st-dot" data-state={connection} data-stale={stale ? "true" : undefined} aria-hidden />
        <Icon aria-hidden strokeWidth={1.75} />
      </span>
    );
  }
  return (
    <span className="st-machine-chip" data-state={connection} data-compact={compact ? "true" : undefined} title={`${name} · ${machineConnectionLabel(connection)}`}>
      <span className="st-dot" data-state={connection} data-stale={stale ? "true" : undefined} aria-hidden />
      <Icon aria-hidden strokeWidth={1.75} />
      <span aria-label={`${name}, ${machineConnectionLabel(connection)}`}>{shortName ?? name}</span>
    </span>
  );
}

