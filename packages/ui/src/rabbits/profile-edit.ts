import type { RabbitPatchRequest, RabbitProfile } from "@matrix-os/contracts/rabbits";

export type RabbitProfileFields = Omit<RabbitPatchRequest, "baseRevision">;

/**
 * Optimistic profile edits (FR-4, quality bar §8): the user's value shows at
 * once, the server reconciles by revision, and a conflict keeps the user's
 * value visible until they choose "Use mine" or "Use theirs".
 */
export interface ProfileEditState {
  server: RabbitProfile | null;
  /** Unsaved or in-flight local values, layered over `server`. */
  local: RabbitProfileFields;
  /** Fields sent in the request that is in flight. */
  inFlight: RabbitProfileFields | null;
  conflict: RabbitProfile | null;
  error: string | null;
  /** A save failed: no automatic retry until the user edits again or presses Retry. */
  held: boolean;
}

export type ProfileEditAction =
  | { type: "loaded"; profile: RabbitProfile }
  | { type: "edit"; fields: RabbitProfileFields }
  | { type: "sent" }
  | { type: "saved"; profile: RabbitProfile }
  | { type: "conflict"; current: RabbitProfile }
  | { type: "failed"; message: string }
  | { type: "notice"; message: string }
  | { type: "retry" }
  /** Edits kept from an earlier visit that never saved: shown again as a conflict against the current profile. */
  | { type: "restore"; fields: RabbitProfileFields; current: RabbitProfile }
  | { type: "use_theirs" }
  | { type: "use_mine" };

export const initialProfileEdit: ProfileEditState = { server: null, local: {}, inFlight: null, conflict: null, error: null, held: false };

function same(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * Drops local fields the server now holds, and fields the saved request carried unchanged: the server acknowledged
 * them, so a different value in its readback is a newer edit from elsewhere and must not be overwritten by a replay.
 * Edits made while the request was in flight stay.
 */
function settle(local: RabbitProfileFields, profile: RabbitProfile, acknowledged: RabbitProfileFields | null = null): RabbitProfileFields {
  const next: Record<string, unknown> = {};
  const sent = (acknowledged ?? {}) as Record<string, unknown>;
  for (const [key, value] of Object.entries(local)) {
    if (key in sent && same(value, sent[key])) continue;
    if (!same(value, (profile as Record<string, unknown>)[key])) next[key] = value;
  }
  return next as RabbitProfileFields;
}

export function profileEditReducer(state: ProfileEditState, action: ProfileEditAction): ProfileEditState {
  switch (action.type) {
    case "loaded":
      return { ...state, server: action.profile, local: settle(state.local, action.profile) };
    case "edit":
      return { ...state, local: { ...state.local, ...action.fields }, error: null, held: false };
    case "sent":
      // One request at a time, and only when there is something to send.
      return pendingPatch(state) ? { ...state, inFlight: { ...state.local } } : state;
    case "saved":
      // An answer with nothing in flight is stale; it must not overwrite newer local edits.
      if (!state.inFlight) return state;
      return { ...state, server: action.profile, local: settle(state.local, action.profile, state.inFlight), inFlight: null, conflict: null };
    case "conflict":
      if (!state.inFlight) return state;
      // Never drop the user's edit: it stays in `local` and stays visible.
      return { ...state, server: action.current, inFlight: null, conflict: action.current };
    case "failed":
      return { ...state, inFlight: null, error: action.message, held: true };
    case "restore":
      return { ...state, server: action.current, local: action.fields, inFlight: null, conflict: action.current, held: false };
    case "retry":
      return { ...state, error: null, held: false };
    case "notice":
      return { ...state, error: action.message };
    case "use_theirs":
      return { ...state, local: {}, conflict: null };
    case "use_mine":
      return { ...state, conflict: null };
    default: {
      const unreachable: never = action;
      return unreachable;
    }
  }
}

/** What the view renders: server values with local edits on top. */
export function visibleProfile(state: ProfileEditState): RabbitProfile | null {
  return state.server ? ({ ...state.server, ...state.local } as RabbitProfile) : null;
}

/** The request to send now, if any: local edits not yet in flight, against the current server revision. */
export function pendingPatch(state: ProfileEditState): RabbitPatchRequest | null {
  if (!state.server || state.inFlight || state.conflict || state.held || Object.keys(state.local).length === 0) return null;
  return { baseRevision: state.server.revision, ...state.local } as RabbitPatchRequest;
}
