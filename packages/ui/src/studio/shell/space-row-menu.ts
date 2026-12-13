import { Palette, Pencil } from "lucide-react";
import { COMPUTER_IDENTITY_COLORS, STUDIO_LEGACY_SPACE_COLORS } from "@matrix-os/contracts/studio";
import type { StudioSidebarV1ScopeRow } from "../model/sidebar-v1.js";
import type { MenuSection } from "./Menu.js";
import type { StudioSpacesController } from "./studio-spaces.js";

const COLORS = [...new Set([...COMPUTER_IDENTITY_COLORS, ...STUDIO_LEGACY_SPACE_COLORS])];
const colorName = (color: string) => color.slice(0, 1).toUpperCase() + color.slice(1);

/**
 * A space row's right-click items (Hamed 2026-12-13): Colour, saved against the space's current revision, and
 * Rename…, which opens the space page where the name is edited. Only owner spaces; adopted Herdr spaces have neither.
 */
export function studioSpaceRowMenu(options: {
  controller: StudioSpacesController | undefined;
  openScope?: (scope: { kind: "space"; id: string }) => void;
  onError: (message: string) => void;
}): (row: StudioSidebarV1ScopeRow) => MenuSection[] | null {
  return (row) => {
    const { controller } = options;
    if (row.scope.kind !== "space" || !controller) return null;
    const id = row.scope.id.replace(/^user:/, "");
    const snapshot = controller.getSnapshot();
    const space = snapshot.status === "ready" ? snapshot.spaces.find((entry) => entry.id === id) : undefined;
    if (!space) return null;
    const setColor = (color: string | null) => {
      void controller.update({ id, baseRevision: space.revision, color } as Parameters<StudioSpacesController["update"]>[0])
        .catch((error: unknown) => {
          console.warn("[studio-spaces] colour update failed", error instanceof Error ? error.name : "UnknownError");
          options.onError("Couldn't change the Space colour. Try again.");
        });
    };
    return [{ id: "space", items: [
      { id: "space-color", label: "Colour", icon: Palette, onSelect: () => undefined, children: [
        { id: "space-color-default", label: "Default", checked: space.color === null, onSelect: () => setColor(null) },
        ...COLORS.map((color) => ({ id: `space-color-${color}`, label: colorName(color), checked: space.color === color, onSelect: () => setColor(color) })),
      ] },
      ...(options.openScope ? [{ id: "space-rename", label: "Rename…", icon: Pencil, onSelect: () => options.openScope?.({ kind: "space", id: row.scope.id }) }] : []),
    ] }];
  };
}
