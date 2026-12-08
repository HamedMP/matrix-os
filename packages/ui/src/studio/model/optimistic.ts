/**
 * Optimistic edits on one server-backed value (spec 2781 §4 "Optimistic UI"): an edit shows at once, goes
 * to the server on the revision the client holds, and is then confirmed or returned under a notice with
 * Retry. It never disappears silently. Pure reducers; the caller owns transport and timers.
 *
 * Model: specs/2781-studio-shell/models/OptimisticUi.tla (same action names);
 * model-based test: tests/studio/optimistic-ui.model.test.ts.
 *
 * Rules the model checks:
 * - Edits go out one at a time, oldest first, so the client's own edits never conflict with each other.
 * - The server must compare-and-set on `baseRevision` and treat a repeated `id` as already committed.
 * - A server state lands only when its revision is newer; pending edits stay applied on top of it.
 * - An answer for an older attempt of a retried edit is ignored.
 * `apply` must give the same result when the value already contains the edit (set, add, remove; not toggle),
 * because a push can deliver a commit before its response does.
 */

/** Pending edits plus notices never exceed this; a further edit is refused under the overflow notice. */
export const OPTIMISTIC_MAX_PENDING = 32;

export interface OptimisticOp<E> {
  readonly id: string;
  readonly edit: E;
  /** 1 for the first send; Retry raises it so a late answer to an older attempt is ignored. */
  readonly attempt: number;
  /** Only the oldest pending edit is ever in flight. */
  readonly sent: boolean;
}

export type OptimisticNoticeReason = "conflict" | "failed";

/** A rolled-back edit, shown with Retry and Dismiss. */
export interface OptimisticNotice<E> {
  readonly id: string;
  readonly edit: E;
  readonly attempt: number;
  readonly reason: OptimisticNoticeReason;
}

export interface OptimisticState<T, E> {
  /** The server revision of `confirmed`; it never goes back. */
  readonly revision: number;
  readonly confirmed: T;
  readonly pending: readonly OptimisticOp<E>[];
  readonly notices: readonly OptimisticNotice<E>[];
  /** Edits refused at the cap since the overflow notice was last dismissed; the notice shows while > 0. */
  readonly refused: number;
}

export interface OptimisticRequest<E> {
  readonly id: string;
  readonly attempt: number;
  readonly baseRevision: number;
  readonly edit: E;
}

/** The server's answer: committed (`ok`) or a revision conflict, with its current revision and value. */
export interface OptimisticResponse<T> {
  readonly id: string;
  readonly attempt: number;
  readonly ok: boolean;
  readonly revision: number;
  readonly value: T;
}

export function createOptimisticValue<T, E>(confirmed: T, revision = 0): OptimisticState<T, E> {
  return { revision, confirmed, pending: [], notices: [], refused: 0 };
}

/** What the user sees: the confirmed value with every pending edit applied, oldest first. */
export function optimisticView<T, E>(state: OptimisticState<T, E>, apply: (value: T, edit: E) => T): T {
  return state.pending.reduce((value, op) => apply(value, op.edit), state.confirmed);
}

/** A user edit. It shows at once; past the cap it is refused and counted for the overflow notice. */
export function submitOptimistic<T, E>(state: OptimisticState<T, E>, id: string, edit: E): OptimisticState<T, E> {
  if (state.pending.some((op) => op.id === id) || state.notices.some((notice) => notice.id === id)) return state;
  if (state.pending.length + state.notices.length >= OPTIMISTIC_MAX_PENDING) return { ...state, refused: state.refused + 1 };
  return { ...state, pending: [...state.pending, { id, edit, attempt: 1, sent: false }] };
}

/** The next request to send, if the oldest pending edit is not in flight yet. */
export function nextOptimisticRequest<T, E>(state: OptimisticState<T, E>): { state: OptimisticState<T, E>; request: OptimisticRequest<E> | null } {
  const [head, ...rest] = state.pending;
  if (!head || head.sent) return { state, request: null };
  return {
    state: { ...state, pending: [{ ...head, sent: true }, ...rest] },
    request: { id: head.id, attempt: head.attempt, baseRevision: state.revision, edit: head.edit },
  };
}

/** A server state from a push, a snapshot or a response. Stale, repeated and invalid revisions are dropped. */
export function observeOptimistic<T, E>(state: OptimisticState<T, E>, revision: number, value: T): OptimisticState<T, E> {
  if (!Number.isSafeInteger(revision) || revision <= state.revision) return state;
  return { ...state, revision, confirmed: value };
}

function inFlight<T, E>(state: OptimisticState<T, E>, id: string, attempt: number): OptimisticOp<E> | null {
  const head = state.pending[0];
  return head && head.sent && head.id === id && head.attempt === attempt ? head : null;
}

function rollBack<T, E>(state: OptimisticState<T, E>, op: OptimisticOp<E>, reason: OptimisticNoticeReason): OptimisticState<T, E> {
  return { ...state, pending: state.pending.slice(1), notices: [...state.notices, { id: op.id, edit: op.edit, attempt: op.attempt, reason }] };
}

/** The response to a request: confirmed, or rolled back under a "conflict" notice. */
export function settleOptimistic<T, E>(state: OptimisticState<T, E>, response: OptimisticResponse<T>): OptimisticState<T, E> {
  const observed = observeOptimistic(state, response.revision, response.value);
  const op = inFlight(observed, response.id, response.attempt);
  if (!op) return observed;
  return response.ok ? { ...observed, pending: observed.pending.slice(1) } : rollBack(observed, op, "conflict");
}

/** The request timed out or the network failed: rolled back under a "failed" notice. It may still commit. */
export function failOptimistic<T, E>(state: OptimisticState<T, E>, id: string, attempt: number): OptimisticState<T, E> {
  const op = inFlight(state, id, attempt);
  return op ? rollBack(state, op, "failed") : state;
}

/** Retry on a notice: the same edit and id go to the back of the queue as a new attempt. */
export function retryOptimistic<T, E>(state: OptimisticState<T, E>, id: string): OptimisticState<T, E> {
  const notice = state.notices.find((n) => n.id === id);
  if (!notice) return state;
  return {
    ...state,
    notices: state.notices.filter((n) => n.id !== id),
    pending: [...state.pending, { id, edit: notice.edit, attempt: notice.attempt + 1, sent: false }],
  };
}

/** Dismiss on a notice: the user gives the edit up. */
export function dismissOptimistic<T, E>(state: OptimisticState<T, E>, id: string): OptimisticState<T, E> {
  return state.notices.some((n) => n.id === id) ? { ...state, notices: state.notices.filter((n) => n.id !== id) } : state;
}

export function dismissOptimisticOverflow<T, E>(state: OptimisticState<T, E>): OptimisticState<T, E> {
  return state.refused === 0 ? state : { ...state, refused: 0 };
}
