import type { DraftPlaces, LibraryChatDraft, DraftPlacement } from "../sessions";
import type { PlacesByDirectory } from "./Places";

export interface LibraryDraftState {
  draft: LibraryChatDraft;
  places: DraftPlaces;
  activeSpace?: string;
  onChange(next: LibraryChatDraft): void;
  openProject(id: string, computerId: string): void;
  openComputer(id: string): void;
  openSpace(id: string): void;
}

export function draftPlaces(scopes: PlacesByDirectory): DraftPlaces {
  const projects: { id: string; label: string; computerIds: string[] }[] = [];
  const byId: Record<string, (typeof projects)[number]> = Object.create(null);
  for (const { scope, label } of scopes.Projects) {
    if (scope.kind !== "project" || !scope.computerId) continue;
    let project = byId[scope.id];
    if (!project) {
      project = { id: scope.id, label, computerIds: [] };
      byId[scope.id] = project;
      projects.push(project);
    }
    if (!project.computerIds.includes(scope.computerId)) project.computerIds.push(scope.computerId);
  }
  return {
    computers: scopes.Computers.map(row => ({ id: row.scope.id, label: row.label, unavailable: row.unavailable })),
    projects,
    spaces: scopes.Spaces.filter(row => row.scope.id.startsWith("user:")).map(row => ({ id: row.scope.id, label: row.label,
      color: row.color ? `var(--studio-computer-${row.color}, var(--studio-brand-accent))` : undefined })),
  };
}

export function initialDraft(id: string, placement: DraftPlacement): LibraryChatDraft {
  return { id, placement, text: "", attachments: [] };
}
import { StudioSpaceItemSchema, type StudioSpaceComputer } from "@matrix-os/contracts/studio";
import type { StudioSpacesController } from "../../shell/studio-spaces";

export async function saveDraftSpace(
  controller: StudioSpacesController,
  authority: ReturnType<StudioSpacesController["captureAuthority"]>,
  computer: StudioSpaceComputer | undefined,
  spaceId: string | null,
  chatId: string,
) {
  if (!spaceId?.startsWith("user:")) return;
  const canDispatch = () => authority !== null && controller.captureAuthority() === authority;
  if (!canDispatch()) return;
  const item = StudioSpaceItemSchema.safeParse({ kind: "chat", computer, chatId });
  const space = controller.getSnapshot().spaces.find(({ id }) => `user:${id}` === spaceId);
  if (!space || !item.success) throw new Error("Chat Space is unavailable");
  await controller.setMembership({ id: space.id, baseRevision: space.revision, item: item.data, present: true }, { canDispatch });
}
