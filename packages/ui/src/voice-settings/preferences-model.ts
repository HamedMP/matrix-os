import { applyVoicePreferencesPatch, type VoicePreferences, type VoicePreferencesPatch } from "@matrix-os/contracts/voice-preferences";

/**
 * Optimistic settings state: what the owner sees (`shown`) applies at once; `server`
 * is the last confirmed copy. A conflict keeps the owner's value visible until they
 * choose "Use mine" or "Use theirs". Pure, so every path is tested without a DOM.
 */
export interface PreferencesState {
  status: "loading" | "ready" | "error";
  server: VoicePreferences | null;
  shown: VoicePreferences | null;
  /** Patches not yet confirmed, in order. */
  pending: VoicePreferencesPatch[];
  conflict: VoicePreferences | null;
  saveFailed: boolean;
}

export const INITIAL_PREFERENCES_STATE: PreferencesState = { status: "loading", server: null, shown: null, pending: [], conflict: null, saveFailed: false };

export type PreferencesEvent =
  | { type: "loaded"; preferences: VoicePreferences }
  | { type: "load_failed" }
  | { type: "edit"; patch: VoicePreferencesPatch }
  | { type: "saved"; preferences: VoicePreferences }
  | { type: "conflict"; current: VoicePreferences }
  | { type: "save_failed" }
  | { type: "use_theirs" }
  | { type: "use_mine" }
  | { type: "retry" }
  /** Another view in this window saved newer preferences. */
  | { type: "external"; preferences: VoicePreferences };

function replay(base: VoicePreferences, patches: readonly VoicePreferencesPatch[]): VoicePreferences {
  return patches.reduce<VoicePreferences>((current, patch) => applyVoicePreferencesPatch(current, patch), base);
}

export function reducePreferences(state: PreferencesState, event: PreferencesEvent): PreferencesState {
  switch (event.type) {
    case "loaded":
      // A load that lost a race to a newer save (another view) is stale: keep that state and its edits.
      if (state.server && event.preferences.revision <= state.server.revision) return { ...state, status: "ready" };
      return { ...state, status: "ready", server: event.preferences, shown: replay(event.preferences, state.pending) };
    case "load_failed": return state.server ? state : { ...state, status: "error" };
    case "edit": {
      if (!state.shown) return state;
      return { ...state, shown: applyVoicePreferencesPatch(state.shown, event.patch), pending: [...state.pending, event.patch], saveFailed: false };
    }
    case "saved": {
      const pending = state.pending.slice(1);
      return { ...state, server: event.preferences, shown: replay(event.preferences, pending), pending };
    }
    case "conflict":
      // Never silently revert: the owner's edits stay on screen.
      return { ...state, conflict: event.current };
    case "save_failed":
      return { ...state, saveFailed: true };
    case "use_theirs":
      return state.conflict ? { ...state, server: state.conflict, shown: state.conflict, pending: [], conflict: null } : state;
    case "use_mine":
      // The pending patches are re-sent on top of their revision by the hook.
      return state.conflict ? { ...state, server: state.conflict, shown: replay(state.conflict, state.pending), conflict: null } : state;
    case "external":
      // Never over unconfirmed edits or an open conflict; only ever forward in revision.
      if (state.pending.length > 0 || state.conflict || (state.server && event.preferences.revision <= state.server.revision)) return state;
      return { ...state, status: "ready", server: event.preferences, shown: event.preferences };
    case "retry":
      return { ...state, saveFailed: false };
    default: { const unreachable: never = event; return unreachable; }
  }
}
