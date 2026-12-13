import { ArrowUpRight, Bookmark, BookmarkMinus, Layers } from "lucide-react";
import type { StudioSidebarOwnerSpace } from "../model/sidebar-v1.js";
import { IconButton } from "../primitives/IconButton.js";
import { SectionHeader } from "./SectionHeader.js";

export interface StudioSidebarOwnerSpacesProps {
  spaces: readonly StudioSidebarOwnerSpace[];
  selectedId: string | null;
  onSelectSpace(id: string | null): void;
  onOpenSpace(id: string): void;
  onPinSpace?(id: string, pinned: boolean): void;
}

function SpaceSection({ label, spaces, selectedId, onSelectSpace, onOpenSpace, onPinSpace }: StudioSidebarOwnerSpacesProps & { label: string }) {
  return (
    <section aria-label={label} className="ph-no-capture">
      <SectionHeader label={label} />
      <ul className="st-owner-space-list">
        {spaces.map((space) => (
          <li key={space.id} className="st-owner-space-row">
            <button type="button" className="st-row" aria-pressed={selectedId === space.id} onClick={() => onSelectSpace(space.id)}>
              <Layers aria-hidden />
              <span className="st-row-label">{space.label}</span>
            </button>
            {onPinSpace ? <IconButton icon={space.pinned ? BookmarkMinus : Bookmark} label={`${space.pinned ? "Unpin" : "Pin"} ${space.label}`} onClick={() => onPinSpace(space.id, !space.pinned)} /> : null}
            <IconButton icon={ArrowUpRight} label={`Open ${space.label} in tab`} onClick={() => onOpenSpace(space.id)} />
          </li>
        ))}
      </ul>
    </section>
  );
}

export function SidebarScopePane(props: StudioSidebarOwnerSpacesProps) {
  const pinned = props.spaces.filter((space) => space.pinned);
  if (props.spaces.length === 0) return null;
  return <>
    {pinned.length > 0 ? <SpaceSection {...props} label="Pinned" spaces={pinned} /> : null}
    <SpaceSection {...props} label="Spaces" />
  </>;
}
