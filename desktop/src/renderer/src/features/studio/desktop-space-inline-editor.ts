import { StudioSpaceLinkedProjectSchema, type StudioSpace } from "@matrix-os/contracts/studio";
import { createStudioSpaceInlineMode, type InlineCreateMode, type InlineCreateModeId, type InlineCreatePlace, type SidebarOwnerSpaces, type SidebarSources, type StudioSpacesController } from "@matrix-os/ui/studio";

export interface DesktopSidebarInlineEditor {
  place: InlineCreatePlace;
  initialMode: InlineCreateModeId;
  spaceMode?: InlineCreateMode;
  spaceAuthority?: string;
  restoreFocus?: () => void;
}

export interface DesktopInlineSpaceTarget {
  computerId?: string;
  project?: { id: string };
  restoreFocus?: () => void;
}

export function createDesktopInlineSpaceEditor(input: {
  controller: StudioSpacesController;
  authorityKey: string;
  ownerSpaces: SidebarOwnerSpaces;
  sources: SidebarSources;
  defaultComputerId: string;
  onCreated: (space: StudioSpace) => void;
}, options?: DesktopInlineSpaceTarget): DesktopSidebarInlineEditor | null {
  const { controller, authorityKey, ownerSpaces, sources, defaultComputerId, onCreated } = input;
  const authority = controller.captureAuthority();
  if (!authority || controller.getSnapshot().status !== "ready") return null;
  const computerId = options?.computerId;
  const computer = computerId ? ownerSpaces.computers[computerId] : undefined;
  if (computerId && !computer) return null;
  const folder = options?.project ? sources.computers.find(({ id }) => id === computerId)?.projects.find(({ id }) => id === options.project?.id)?.folder : undefined;
  const linked = StudioSpaceLinkedProjectSchema.safeParse({ folder: { computer, path: folder } });
  if (options?.project && !linked.success) return null;
  const spaceMode = createStudioSpaceInlineMode({
    controller,
    scope: computer ? { placement: { kind: "computer", computer }, ...(linked.success ? { linkedProject: linked.data } : {}) } : undefined,
    isScopeCurrent: () => controller.captureAuthority() === authority && controller.getSnapshot().status === "ready",
    onCreated,
  });
  return {
    place: { computerId: computerId ?? defaultComputerId, parentFolder: folder ?? "" }, initialMode: "space",
    spaceMode, spaceAuthority: authorityKey, restoreFocus: options?.restoreFocus,
  };
}
