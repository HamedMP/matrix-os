import { useLibrary } from "./LibraryContext.js";
import { studioSidebarV1ScopeKey } from "../model/sidebar-v1.js";
import { Box, Code, Feather, Leaf, Rocket, Star, Layers } from "lucide-react";
import type { StudioSidebarV1ScopeRow } from "../model/sidebar-v1.js";
import { STUDIO_COMPUTER_ICONS } from "../icon-map.js";
import { PageTabs } from "../primitives/PageTab.js";

export const symbols = { Rocket, Code, Star, Feather, Layers, Leaf, Box };

export function PlaceMark({ row }: { row: StudioSidebarV1ScopeRow }) {
  const identity = useLibrary()?.appearance?.(row);
  const color = row.scope.kind === "space" ? (row.color ?? identity?.color) : identity?.color;
  const key = studioSidebarV1ScopeKey(row.scope);
  if (identity?.symbol) {
    const Icon = symbols[identity.symbol];
    return (
      <Icon
        data-symbol={identity.symbol}
        data-place-key={key}
        data-color={color}
        className="st-library-symbol"
        size={16}
        strokeWidth={1.75}
        aria-hidden
      />
    );
  }
  const Machine = row.computer && STUDIO_COMPUTER_ICONS[row.computer.kind];
  if (Machine) return <Machine aria-hidden strokeWidth={1.75} />;
  if (row.scope.kind === "project")
    return (
      <span className="st-library-monogram" data-color={color} data-place-key={key} aria-hidden>
        {Array.from(row.label)[0]?.toLowerCase()}
      </span>
    );
  return (
    <Layers
      className="st-library-space st-space-square"
      data-place-key={key}
      data-color={color}
      aria-hidden
      strokeWidth={1.75}
    />
  );
}

export function PlaceNavigation({
  name,
  sections,
  selected,
  onChange,
}: {
  name: string;
  sections: string[];
  selected: string;
  onChange: (value: string) => void;
}) {
  return (
    <div className="st-place-navigation">
      <PageTabs
        label={name + " sections"}
        items={sections.map((label) => ({ id: label, label }))}
        value={selected}
        onChange={onChange}
      />
    </div>
  );
}

export function PlaceStat({ label, value, detail }: { label: string; value: string | number; detail?: string }) {
  return (
    <div className="st-scope-stat">
      <span className="st-scope-stat-label">{label}</span>
      <span className="st-scope-stat-value">{value}</span>
      {detail && <span className="st-scope-stat-detail">{detail}</span>}
    </div>
  );
}
