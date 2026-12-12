// What an address in terminal output points at (spec 2772 S3, Figma 6.7 3071:23574).
import type { ReactElement } from "react";
import type { TerminalDirectoryStatus } from "@matrix-os/contracts/terminal-search";
import { compactAge, isStatusStale, shortFolder, terminalStatusLabel } from "./address-status";

export interface AddressHoverCardTarget {
  address: string;
  name: string;
  status: TerminalDirectoryStatus;
  statusAt: string;
  cwd: string;
  machine: string;
}

export const ATTACH_ONLY_NOTE = "Links attach only. They never type into the terminal.";

export function AddressHoverCard(props: {
  target: AddressHoverCardTarget;
  now: number;
  onPointerEnter?: () => void;
  onPointerLeave?: () => void;
}): ReactElement {
  const { target, now } = props;
  const stale = isStatusStale(target.statusAt, now);
  const state = `${terminalStatusLabel(target.status)} · ${compactAge(target.statusAt, now)}`;
  return (
    <div
      role="tooltip"
      className="matrix-terminal-address-card ph-no-capture"
      onPointerEnter={props.onPointerEnter}
      onPointerLeave={props.onPointerLeave}
    >
      <div className="matrix-terminal-address-card__title">{target.name}</div>
      <div className="matrix-terminal-address-card__address">{target.address}</div>
      <div className="matrix-terminal-address-card__state" data-status={target.status} data-stale={stale ? "true" : undefined}>
        {stale ? `${state} · last seen` : state}
      </div>
      <div className="matrix-terminal-address-card__meta">{shortFolder(target.cwd)} · {target.machine}</div>
      <div className="matrix-terminal-address-card__note">{ATTACH_ONLY_NOTE}</div>
    </div>
  );
}
