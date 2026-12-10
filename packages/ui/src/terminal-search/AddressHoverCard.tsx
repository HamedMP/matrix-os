// What an address in terminal output points at (spec 2772 S3, Figma 6.7 3071:23574).
import type { ReactElement } from "react";
import type { TerminalDirectoryStatus } from "@matrix-os/contracts/terminal-search";
import { Button } from "../Button.js";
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
  onAttach?: () => void;
  onPointerEnter?: () => void;
  onPointerLeave?: () => void;
}): ReactElement {
  const { target, now, onAttach } = props;
  const stale = isStatusStale(target.statusAt, now);
  const state = `${terminalStatusLabel(target.status)} · ${compactAge(target.statusAt, now)}`;
  const statusText = stale ? `${state} · last seen` : state;
  return (
    <div
      role={onAttach ? "group" : "tooltip"}
      aria-label={onAttach ? "Terminal address" : undefined}
      className="matrix-terminal-address-card ph-no-capture"
      onPointerEnter={props.onPointerEnter}
      onPointerLeave={props.onPointerLeave}
    >
      <div className="matrix-terminal-address-card__title">{target.name}</div>
      {onAttach ? <>
        <dl className="matrix-terminal-address-card__details">
          <dt>Address</dt><dd>{target.address}</dd>
          <dt>State</dt><dd className="matrix-terminal-address-card__state" data-status={target.status} data-stale={stale || undefined}>{statusText}</dd>
          <dt>Folder</dt><dd>{shortFolder(target.cwd)}</dd>
          <dt>Machine</dt><dd>{target.machine}</dd>
        </dl>
        <div className="matrix-terminal-address-card__actions">
          <Button tone="studio" size="sm" onClick={onAttach}>Attach</Button>
          <span>{ATTACH_ONLY_NOTE}</span>
        </div>
      </> : <>
        <div className="matrix-terminal-address-card__address">{target.address}</div>
        <div className="matrix-terminal-address-card__state" data-status={target.status} data-stale={stale || undefined}>{statusText}</div>
        <div className="matrix-terminal-address-card__meta">{shortFolder(target.cwd)} · {target.machine}</div>
        <div className="matrix-terminal-address-card__note">{ATTACH_ONLY_NOTE}</div>
      </>}
    </div>
  );
}
