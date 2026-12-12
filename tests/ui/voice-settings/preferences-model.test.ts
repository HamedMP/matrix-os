import { describe, expect, it } from "vitest";
import { DEFAULT_VOICE_PREFERENCES, type VoicePreferences } from "@matrix-os/contracts/voice-preferences";
import { INITIAL_PREFERENCES_STATE, reducePreferences, type PreferencesState } from "../../../packages/ui/src/voice-settings/preferences-model";
import { forAll } from "../matrix-agent/property";

const loaded = reducePreferences(INITIAL_PREFERENCES_STATE, { type: "loaded", preferences: DEFAULT_VOICE_PREFERENCES });
const theirs: VoicePreferences = { ...DEFAULT_VOICE_PREFERENCES, revision: 5, voice: { ...DEFAULT_VOICE_PREFERENCES.voice, persona: "atlas" } };

describe("voice preferences optimistic model", () => {
  it("applies an edit at once and confirms it on save", () => {
    const edited = reducePreferences(loaded, { type: "edit", patch: { voice: { persona: "sage" } } });
    expect(edited.shown?.voice.persona).toBe("sage");
    expect(edited.pending).toHaveLength(1);
    const saved = reducePreferences(edited, { type: "saved", preferences: { ...edited.shown!, revision: 1 } });
    expect(saved).toMatchObject({ pending: [], server: { revision: 1 }, shown: { voice: { persona: "sage" } } });
  });

  it("keeps the owner's value on a conflict until they choose", () => {
    const edited = reducePreferences(loaded, { type: "edit", patch: { voice: { persona: "sage" } } });
    const conflict = reducePreferences(edited, { type: "conflict", current: theirs });
    expect(conflict.shown?.voice.persona).toBe("sage");
    const mine = reducePreferences(conflict, { type: "use_mine" });
    expect(mine).toMatchObject({ conflict: null, server: { revision: 5 }, shown: { voice: { persona: "sage" } } });
    expect(mine.pending).toHaveLength(1);
    const theirsChosen = reducePreferences(conflict, { type: "use_theirs" });
    expect(theirsChosen).toMatchObject({ pending: [], shown: { voice: { persona: "atlas" } } });
  });

  it("never drops an unconfirmed edit for any order of saves and conflicts", () => {
    const personas = ["juniper", "sage", "ember", "atlas"] as const;
    forAll(300, (g) => {
      let state: PreferencesState = loaded;
      let last: (typeof personas)[number] | null = null;
      for (let step = 0; step < 20; step += 1) {
        const roll = g.int(0, 3);
        if (roll <= 1) {
          last = g.pick(personas);
          state = reducePreferences(state, { type: "edit", patch: { voice: { persona: last } } });
        } else if (roll === 2 && state.pending.length > 0 && !state.conflict) {
          const confirmed = { ...state.server!, revision: state.server!.revision + 1, voice: { ...state.server!.voice, persona: state.pending[0]!.voice!.persona! } };
          state = reducePreferences(state, { type: "saved", preferences: confirmed });
        } else if (state.pending.length > 0) {
          state = reducePreferences(state, { type: "conflict", current: { ...theirs, revision: (state.server?.revision ?? 0) + 7 } });
          state = reducePreferences(state, { type: g.bool() ? "use_mine" : "use_theirs" });
          if (state.pending.length === 0) last = null;
        }
        // While an edit is pending, the screen shows the newest one.
        if (last && state.pending.length > 0) expect(state.shown?.voice.persona).toBe(last);
      }
    });
  });

  it("a slow first load never clears edits made after another view's save", () => {
    const fromSave = reducePreferences(INITIAL_PREFERENCES_STATE, { type: "external", preferences: theirs });
    const edited = reducePreferences(fromSave, { type: "edit", patch: { talk: { turnMode: "push_to_talk" } } });
    const late = reducePreferences(edited, { type: "loaded", preferences: DEFAULT_VOICE_PREFERENCES });
    expect(late.shown?.talk.turnMode).toBe("push_to_talk");
    expect(late.shown?.voice.persona).toBe("atlas");
    expect(late.pending).toHaveLength(1);
  });

  it("adopts a newer save from another view, never over pending edits", () => {
    const newer = { ...DEFAULT_VOICE_PREFERENCES, revision: 2, voice: { ...DEFAULT_VOICE_PREFERENCES.voice, captions: false } };
    expect(reducePreferences(loaded, { type: "external", preferences: newer }).shown?.voice.captions).toBe(false);
    const editing = reducePreferences(loaded, { type: "edit", patch: { voice: { persona: "sage" } } });
    expect(reducePreferences(editing, { type: "external", preferences: newer })).toBe(editing);
    expect(reducePreferences(loaded, { type: "external", preferences: { ...newer, revision: 0 } })).toBe(loaded);
  });
});
