import type { LucideIcon } from "lucide-react";
import type { CanonicalComposerSelection } from "../../../canonical-composer-selection.js";

export interface DraftPlacement {
  computerId: string;
  projectId: string | null;
  spaceId: string | null;
  checkoutId?: string;
  pendingCheckout?: string;
}

export interface LibraryChatDraft {
  id: string;
  chatId?: string;
  text: string;
  attachments: readonly string[];
  placement: DraftPlacement;
  selection?: CanonicalComposerSelection;
  spaceChanges?: { removed: readonly string[]; added: readonly string[] };
}

export interface DraftPlaces {
  computers: readonly { id: string; label: string; unavailable?: boolean; unavailableReason?: string; icon?: LucideIcon }[];
  projects: readonly { id: string; label: string; computerIds: readonly string[] }[];
  spaces: readonly { id: string; label: string; chatIds?: readonly string[]; icon?: string | null; color?: string | null }[];
}

export function projectHost(places: DraftPlaces, projectId: string | null, computerId: string) {
  const project = places.projects.find(({ id }) => id === projectId);
  const available = places.computers.filter(computer =>
    !computer.unavailable && (projectId === null || project?.computerIds.includes(computer.id)),
  );
  return available.find(({ id }) => id === computerId)?.id ?? available[0]?.id;
}

export function chatSpaces(places: DraftPlaces, draft: LibraryChatDraft) {
  return places.spaces.filter(space => !draft.spaceChanges?.removed.includes(space.id) &&
    (space.id === draft.placement.spaceId || draft.spaceChanges?.added.includes(space.id) ||
      space.chatIds?.includes(draft.id) || (draft.chatId && space.chatIds?.includes(draft.chatId))));
}

export function draftSpace(places: DraftPlaces, draft: LibraryChatDraft, activeSpace?: string | null) {
  const members = chatSpaces(places, draft);
  return [activeSpace, draft.placement.spaceId].find(id => members.some(space => space.id === id)) ?? members[0]?.id ?? null;
}

type PlacementPatch = Partial<Pick<DraftPlacement, "projectId" | "computerId" | "spaceId">>;

/** The host keeps this draft keyed by tab id and applies the placement change to its existing place model. */
export function changeDraft(places: DraftPlaces, draft: LibraryChatDraft, patch: PlacementPatch, activeSpace?: string | null): LibraryChatDraft {
  if (draft.chatId) return draft;
  const previous = draft.placement;
  const projectId = patch.projectId === undefined ? previous.projectId : patch.projectId;
  const computerId = patch.computerId ?? projectHost(places, projectId, previous.computerId);
  if (!computerId || projectHost(places, projectId, computerId) !== computerId) return draft;

  const before = draftSpace(places, draft, activeSpace);
  const spaceId = patch.spaceId === undefined ? before : patch.spaceId;
  if (spaceId !== null && !places.spaces.some(space => space.id === spaceId)) return draft;

  const sameCheckout = previous.computerId === computerId && previous.projectId === projectId;
  if (sameCheckout && before === spaceId) return draft;

  const placement: DraftPlacement = { ...(sameCheckout ? previous : {}), computerId, projectId, spaceId };
  if (before === spaceId) return { ...draft, placement };

  let removed = draft.spaceChanges?.removed ?? [];
  let added = draft.spaceChanges?.added ?? [];
  if (before !== null) {
    if (added.includes(before)) added = added.filter(id => id !== before);
    else if (!removed.includes(before)) removed = [...removed, before];
  }
  if (spaceId !== null) {
    if (removed.includes(spaceId)) removed = removed.filter(id => id !== spaceId);
    else if (!added.includes(spaceId)) added = [...added, spaceId];
  }
  return { ...draft, placement, spaceChanges: { removed, added } };
}
