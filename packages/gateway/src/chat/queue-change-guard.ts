/**
 * Whether a queue change was made from a Chat its sender had not fully seen.
 *
 * Streamed text advances the Chat revision several times a second, so requiring
 * the exact `baseRevision` refuses every change until the agent stops writing.
 * The base still tells whether the thing being changed moved on: `changedRevisions`
 * holds the Chat revisions that last changed it, null when nothing has.
 *
 * The caller holds the Chat row lock.
 */
export function isUnseenQueueChange(input: {
  baseRevision: number;
  currentRevision: number;
  changedRevisions: readonly (number | null)[];
}): boolean {
  return input.baseRevision > input.currentRevision
    || input.changedRevisions.some((revision) => revision !== null && Number(revision) > input.baseRevision);
}
