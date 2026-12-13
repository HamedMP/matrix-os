"use client";

import { ArrowUpRight, Cloud, Folder, Layers, Plus } from "lucide-react";
import { useState } from "react";
import { STUDIO_COMPUTER_ICONS } from "../../icon-map";
import { studioSidebarV1ScopeKey, type StudioSidebarV1ScopeRow } from "../../model/sidebar-v1";
import { Cut, PickerList, Row, Sheet, SpaceMark } from "../ui";
import { domain, type Directory } from "./nav";

export type PlaceRow = StudioSidebarV1ScopeRow;
export type PlacesByDirectory = Record<Directory, readonly PlaceRow[]>;
export const placeId = (row: PlaceRow) => studioSidebarV1ScopeKey(row.scope);
export const placeDirectory = (row: PlaceRow): Directory => row.scope.kind === "project" ? "Projects" : row.scope.kind === "space" ? "Spaces" : "Computers";
export const placeKind = (row: PlaceRow) => row.scope.kind === "all" ? "Computer" : { computer: "Computer", project: "Project", space: "Space" }[row.scope.kind];
export const directoryIcons = { Computers: Cloud, Projects: Folder, Spaces: Layers };
export const newPlaceLabels = { Computers: "New computer", Projects: "New project", Spaces: "New Space" };

export function PlaceMark({ row }: { row: PlaceRow }) {
  if (row.scope.kind === "project") return <span aria-hidden className="st-lib-folder-mark">{Array.from(row.label)[0]?.toLowerCase()}</span>;
  if (row.scope.kind === "space") return <SpaceMark space={{ color: row.color ? `var(--studio-computer-${row.color}, var(--studio-brand-accent))` : undefined }} />;
  const Mark = row.computer ? STUDIO_COMPUTER_ICONS[row.computer.kind] : Layers;
  return <Mark size={16} aria-hidden />;
}

export function PlaceContents({ row, owner, current }: { row: PlaceRow; owner?: boolean; current?: boolean }) {
  return <>
    <PlaceMark row={row} />
    <Cut className="st-lib-place-name">{row.label}
      {row.computer && <span className="st-lib-host-dot" data-connection={row.computer.connection} aria-hidden />}
    </Cut>
    {(owner && !current) ? <small>Tabs</small> : row.unavailable ? <small>Unavailable</small>
      : row.scope.kind === "computer" && row.running != null ? <small>{row.running} running</small>
      : row.computer?.meta ?? row.count ?? null}
  </>;
}

export function Places({ scopes, initial, onChoose, onDirectory, onClose, onCreate }: {
  scopes: PlacesByDirectory; initial: Directory; onChoose: (row: PlaceRow) => void; onDirectory: (name: Directory) => void;
  onClose: () => void; onCreate?: (name: Directory) => void;
}) {
  const [directory, setDirectory] = useState(initial);
  const [query, setQuery] = useState("");
  const matches = scopes[directory].filter(row => row.label.toLowerCase().includes(query.trim().toLowerCase()));
  return <Sheet title="Go to" onClose={onClose}>
    <div className="st-lib-segments" aria-label="Places">
      {domain.map(name => <Row key={name} onClick={() => { setDirectory(name); setQuery(""); }} aria-pressed={name === directory}>{name}</Row>)}
    </div>
    <PickerList key={directory} label="Search places" placeholder={`Find ${directory.toLowerCase()}…`} query={query} onQuery={setQuery}
      items={matches.map(row => ({ id: placeId(row), label: row.label, content: <PlaceContents row={row} /> }))}
      onSelect={id => { const row = matches.find(place => placeId(place) === id); if (row) onChoose(row); }}
      empty={<p>No matches.</p>}
      controls={<div className="st-lib-switch-actions">
        {onCreate && <Row onClick={() => onCreate(directory)}><Plus />{newPlaceLabels[directory]}</Row>}
        <Row onClick={() => onDirectory(directory)}>Manage all {directory.toLowerCase()} <ArrowUpRight /></Row>
      </div>} />
  </Sheet>;
}
