import type { BoardDraft, BoardSession } from "./board-data";

type Element = BoardDraft["elements"][number];

function same(left: Element | undefined, right: Element | undefined): boolean {
  return left === right || Boolean(left && right && left.version === right.version
    && left.versionNonce === right.versionNonce && left.index === right.index);
}

function elementsById(elements: readonly Element[] | null | undefined): Map<string, Element> {
  // Inputs are the existing bounded editor snapshots. A deleted element is absent in the committed scene.
  return new Map(elements?.filter((element) => !element.isDeleted).map((element) => [element.id, element]) ?? []);
}

export function mergeSharedBoard(base: BoardSession, local: BoardDraft, remote: BoardSession): BoardDraft | null {
  const original = elementsById(base.initialData.elements);
  const theirs = elementsById(remote.initialData.elements);
  const ours = elementsById(local.elements);
  const merged: Element[] = [];
  // Prefer the current saved ordering, then order concurrent additions by their editor indices.
  const identifiers = new Set([...theirs.keys(), ...ours.keys(), ...original.keys()]);
  for (const id of identifiers) {
    const before = original.get(id);
    const theirEdit = theirs.get(id);
    const ourEdit = ours.get(id);
    const localChanged = !same(before, ourEdit);
    if (localChanged && !same(before, theirEdit) && !same(ourEdit, theirEdit)) return null;
    const chosen = localChanged ? ourEdit : theirEdit;
    if (chosen) merged.push(chosen);
  }
  if (merged.every((element) => element.index !== null)) {
    merged.sort((left, right) => left.index! < right.index! ? -1 : left.index! > right.index! ? 1 : 0);
  }
  const baseBackground = base.initialData.appState?.viewBackgroundColor ?? "#ffffff";
  const remoteBackground = remote.initialData.appState?.viewBackgroundColor ?? "#ffffff";
  if (local.background !== baseBackground && remoteBackground !== baseBackground && local.background !== remoteBackground) return null;
  return {
    elements: merged,
    files: Object.assign(Object.create(null), local.files, remote.initialData.files),
    background: local.background === baseBackground ? remoteBackground : local.background,
  };
}
