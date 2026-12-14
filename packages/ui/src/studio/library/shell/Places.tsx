"use client";

import { Layers } from "lucide-react";
import { STUDIO_COMPUTER_ICONS } from "../../icon-map";
import { studioSidebarV1ScopeKey, type StudioSidebarV1ScopeRow } from "../../model/sidebar-v1";
import { Cut, SpaceMark } from "../ui";
import type { Directory } from "./nav";

export type PlaceRow = StudioSidebarV1ScopeRow;
export type PlacesByDirectory = Record<Directory, readonly PlaceRow[]>;
export const placeId = (row: PlaceRow) => studioSidebarV1ScopeKey(row.scope);
export const placeDirectory = (row: PlaceRow): Directory => row.scope.kind === "project" ? "Projects" : row.scope.kind === "space" ? "Spaces" : "Computers";
export const placeKind = (row: PlaceRow) => row.scope.kind === "all" ? "Computer" : { computer: "Computer", project: "Project", space: "Space" }[row.scope.kind];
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
      {row.computer && <span className="st-lib-host-dot" data-connection={row.computer.connection} role="img"
        aria-label={row.computer.connection} />}
    </Cut>
    {(owner && !current) ? <small>Tabs</small> : row.unavailable ? <small>Unavailable</small>
      : row.scope.kind === "computer" && row.running != null ? <small>{row.running} running</small>
      : row.computer?.meta ?? row.count ?? null}
  </>;
}
