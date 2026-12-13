import { Folder } from "lucide-react";
import { STUDIO_COMPUTER_ICONS } from "../icon-map.js";
import { studioSidebarV1ScopeKey, type StudioSidebarV1Model, type StudioSidebarV1Scope, type StudioSidebarV1ScopeRow } from "../model/sidebar-v1.js";
import type { StudioPaletteItem } from "./StudioPalette.js";

const KIND_LABEL: Record<string, string> = { computer: "Computer", space: "Space", project: "Project" };

/** The sidebar's own mark for a scope row: the computer tile in its kind colour, the space colour, or a folder. */
function placeMark(row: StudioSidebarV1ScopeRow) {
  if (row.computer) {
    const Icon = STUDIO_COMPUTER_ICONS[row.computer.kind];
    return <span className="st-v1-computer-mark" data-kind={row.computer.kind}><Icon aria-hidden /></span>;
  }
  if (row.scope.kind === "space") return <span className="st-v1-space-dot" data-color={row.color} />;
  return <Folder aria-hidden strokeWidth={1.75} />;
}

/**
 * ⌘K Go to (Hamed 2026-12-13): computers, spaces and projects from the V1 sidebar model, each with the mark and
 * colour the sidebar shows. Choosing one selects that scope, as a sidebar click does. Each scope appears once.
 */
export function studioPalettePlaces(model: StudioSidebarV1Model, onSelect: (scope: StudioSidebarV1Scope) => void): StudioPaletteItem[] {
  const seen = new Set<string>();
  const items: StudioPaletteItem[] = [];
  const visit = (row: StudioSidebarV1ScopeRow, parent?: StudioSidebarV1ScopeRow) => {
    const key = studioSidebarV1ScopeKey(row.scope);
    if (row.scope.kind !== "all" && KIND_LABEL[row.scope.kind] && !seen.has(key)) {
      seen.add(key);
      items.push({
        id: `place:${key}`,
        label: row.label,
        mark: placeMark(row),
        context: [KIND_LABEL[row.scope.kind], parent?.computer ? parent.label : row.path].filter(Boolean).join(" · "),
        keywords: [KIND_LABEL[row.scope.kind]!.toLowerCase()],
        run: () => onSelect(row.scope),
      });
    }
    for (const child of row.children ?? []) visit(child, row);
  };
  for (const section of model.sections) for (const row of section.rows) visit(row);
  return items;
}
