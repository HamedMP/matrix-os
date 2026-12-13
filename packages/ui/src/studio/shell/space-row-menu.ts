import { Layers } from "lucide-react";
import { StudioSpaceLinkedProjectSchema, studioSpaceComputerKey, type StudioSpaceComputer } from "@matrix-os/contracts/studio";
import { linkSpaceProject } from "./space-project-link.js";
import type { StudioSpaceProjectRepoResolver } from "./StudioSpaceSettingsControls.js";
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
  computers?: Readonly<Record<string, StudioSpaceComputer>>;
  resolveProjectRepo?: StudioSpaceProjectRepoResolver;
  openScope?: (scope: { kind: "space"; id: string }) => void;
  onError: (message: string) => void;
}): (row: StudioSidebarV1ScopeRow) => MenuSection[] | null {
  return (row) => {
    const { controller } = options;
    if (!controller) return null;
    if (row.scope.kind === "project") {
      const computer = row.scope.computerId && options.computers?.[row.scope.computerId];
      const link = StudioSpaceLinkedProjectSchema.safeParse({ folder: { computer, path: row.path } });
      const snapshot = controller.getSnapshot();
      if (!link.success || row.unavailable || snapshot.status !== "ready" || !snapshot.spaces.length) return null;
      const { folder } = link.data;
      const owner = controller.captureAuthority();
      const children = snapshot.spaces.map((space) => {
        const current = space.linkedProject?.folder;
        const same =
          current?.path === folder.path && studioSpaceComputerKey(current.computer) === studioSpaceComputerKey(folder.computer);
        return {
          id: "link-" + space.id,
          label: space.name,
          checked: same,
          disabled: Boolean(current),
          subtitle: current && !same ? "Another project is linked" : undefined,
          onSelect: () => {
            if (current || !owner || controller.captureAuthority() !== owner) return;
            void linkSpaceProject(controller, space, folder, AbortSignal.timeout(15000), options.resolveProjectRepo).catch(
              (error: unknown) => {
                if (controller.captureAuthority() !== owner) return;
                console.warn("[studio-spaces] project link failed", error instanceof Error ? error.name : "UnknownError");
                options.onError("Couldn’t link the project. Check the Space and try again.");
              },
            );
          },
        };
      });
      return [
        {
          id: "project-spaces",
          items: [{ id: "link-space", label: "Link to Space", icon: Layers, children, onSelect: () => undefined }],
        },
      ];
    }
    if (row.scope.kind !== "space") return null;
    const id = row.scope.id.replace(/^user:/, "");
    const snapshot = controller.getSnapshot();
    const space = snapshot.status === "ready" ? snapshot.spaces.find((entry) => entry.id === id) : undefined;
    if (!space) return null;
    const setColor = (color: string | null) => {
      void controller
        .update({ id, baseRevision: space.revision, color } as Parameters<StudioSpacesController["update"]>[0])
        .catch((error: unknown) => {
          console.warn("[studio-spaces] colour update failed", error instanceof Error ? error.name : "UnknownError");
          options.onError("Couldn't change the Space colour. Try again.");
        });
    };
    return [
      {
        id: "space",
        items: [
          {
            id: "space-color",
            label: "Colour",
            icon: Palette,
            onSelect: () => undefined,
            children: [
              { id: "space-color-default", label: "Default", checked: space.color === null, onSelect: () => setColor(null) },
              ...COLORS.map((color) => ({
                id: `space-color-${color}`,
                label: colorName(color),
                checked: space.color === color,
                onSelect: () => setColor(color),
              })),
            ],
          },
          ...(options.openScope
            ? [
                {
                  id: "space-rename",
                  label: "Rename…",
                  icon: Pencil,
                  onSelect: () => options.openScope?.({ kind: "space", id: row.scope.id }),
                },
              ]
            : []),
        ],
      },
    ];
  };
}
