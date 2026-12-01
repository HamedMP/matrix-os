/**
 * Joining assistant cards that share revisions.
 *
 * Every assistant request writes as the same author, and the engine adds an
 * edit next to or inside a pending insertion of that author to the insertion
 * itself. So a later request can extend a revision an earlier card owns: both
 * cards would then hold the same revision id, and resolving one card would
 * also resolve the other's proposal. The store joins such cards into one
 * before it shows the later one, so no card ever controls another card's
 * change.
 */

import type { ChangeSummaryItem, CommentSummaryItem } from "../../agent/index";
import type { ChangeOutcome } from "./card-revisions";

export interface JoinableCard {
  id: string;
  type: "edit";
  title: string;
  documentKey: number;
  summary: string | null;
  changes: ChangeSummaryItem[];
  comments: CommentSummaryItem[];
  revisionIds: string[];
  notes: string[];
  resolutions: Readonly<Record<string, ChangeOutcome>>;
  pieces?: Readonly<Record<string, string>>;
}

/** The title a joined card shows when its requests had different titles. */
export const JOINED_TITLE = "Proposed changes";

/** True when `card` owns one of `ids`, directly or as a piece split off its revisions. */
export function sharesRevisions(card: JoinableCard, ids: ReadonlySet<string>): boolean {
  return card.revisionIds.some((id) => ids.has(id)) || Object.keys(card.pieces ?? {}).some((id) => ids.has(id));
}

/** Longest summary a joined card keeps. */
const MAX_JOINED_SUMMARY_CHARS = 1_200;

function joinSummaries(summaries: readonly string[]): string | null {
  if (summaries.length === 0) return null;
  const joined = summaries.join(" ");
  return joined.length > MAX_JOINED_SUMMARY_CHARS ? `${joined.slice(0, MAX_JOINED_SUMMARY_CHARS - 1)}…` : joined;
}

function unique<T>(values: readonly T[]): T[] {
  return [...new Set(values)];
}

/** Separates the previews of the parts of one listed change. */
const PART_SEPARATOR = " … ";

function joinTexts(texts: readonly string[]): string {
  return texts.filter((text) => text !== "").join(PART_SEPARATOR);
}

/** One listed change made of `parts`, in document order: their revisions, and their previews joined. */
function mergeChanges(parts: readonly ChangeSummaryItem[]): ChangeSummaryItem {
  const [first, ...rest] = parts as [ChangeSummaryItem, ...ChangeSummaryItem[]];
  if (rest.length === 0) return first;
  const kinds = unique(parts.map((part) => part.kind));
  return {
    ...first,
    revisionIds: unique(parts.flatMap((part) => part.revisionIds)),
    kind: kinds.length === 1 ? first.kind : "replace",
    before: joinTexts(parts.map((part) => part.before)),
    after: joinTexts(parts.map((part) => part.after)),
  };
}

/**
 * The listed changes with every split insertion and its pieces in one change.
 * A piece the latest request extended is one of the card's own revisions, so
 * the document lists it as a change of its own; but resolving the original
 * revision's change resolves its pieces too (`changeRevisions`), so a piece
 * listed apart would be resolved before the owner reviewed it.
 */
export function groupPieces(changes: readonly ChangeSummaryItem[], pieces: Readonly<Record<string, string>>): ChangeSummaryItem[] {
  const groupOf = (id: string) => (Object.hasOwn(pieces, id) ? (pieces[id] as string) : id);
  const groups: ChangeSummaryItem[][] = [];
  const byGroup = new Map<string, ChangeSummaryItem[]>();
  for (const change of changes) {
    const found = unique(change.revisionIds.map(groupOf).map((group) => byGroup.get(group)).filter((parts) => parts !== undefined));
    const [target, ...others] = found;
    const parts = target ?? [];
    if (target === undefined) groups.push(parts);
    // A change that ties two groups together joins them into the first.
    for (const other of others) {
      parts.push(...other);
      groups.splice(groups.indexOf(other), 1);
    }
    parts.push(change);
    for (const part of parts) for (const id of part.revisionIds) byGroup.set(groupOf(id), parts);
  }
  return groups.map(mergeChanges);
}

/**
 * One card for the earlier cards and the latest one that extended their
 * revisions. Changes the owner already resolved keep their entry and outcome;
 * the pending ones are listed again from the document (`summarise`), so a
 * change two requests built together shows as one change with its full text,
 * and a split insertion shows as one change with all its pieces.
 */
export function joinCards<T extends JoinableCard>(
  earlier: readonly T[],
  latest: T,
  pending: ReadonlySet<string>,
  summarise: (revisionIds: readonly string[]) => ChangeSummaryItem[],
): T {
  const all = [...earlier, latest];
  const revisionIds = unique(all.flatMap((card) => card.revisionIds));
  const pieces: Record<string, string> = Object.assign({}, ...all.map((card) => card.pieces ?? {}));
  const open = (change: ChangeSummaryItem) =>
    change.revisionIds.some((id) => pending.has(id)) ||
    Object.entries(pieces).some(([piece, origin]) => pending.has(piece) && change.revisionIds.includes(origin));
  const resolved = earlier.flatMap((card) => card.changes.filter((change) => !open(change)));
  const resolutions: Record<string, ChangeOutcome> = Object.assign({}, ...earlier.map((card) => card.resolutions), latest.resolutions);
  const summaries = all.map((card) => card.summary).filter((summary): summary is string => summary !== null && summary !== "");
  const titles = unique(all.map((card) => card.title));
  const joined: T = {
    ...latest,
    title: titles.length === 1 ? latest.title : JOINED_TITLE,
    summary: joinSummaries(summaries),
    changes: [...resolved, ...groupPieces(summarise(unique([...revisionIds, ...Object.keys(pieces)]).filter((id) => pending.has(id))), pieces)],
    comments: all.flatMap((card) => card.comments),
    revisionIds,
    notes: unique(all.flatMap((card) => card.notes)),
    resolutions,
  };
  if (Object.keys(pieces).length > 0) joined.pieces = pieces;
  else delete joined.pieces;
  return joined;
}
