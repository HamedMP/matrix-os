import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { RabbitProfileSchema, type RabbitProfile } from "../../../packages/contracts/src/rabbits/index.js";
import {
  initialProfileEdit, pendingPatch, profileEditReducer, visibleProfile, type ProfileEditAction, type ProfileEditState,
} from "../../../packages/ui/src/rabbits/profile-edit.js";

const at = "2026-12-08T01:00:00.000Z";
const server = (revision: number, overrides: Partial<RabbitProfile> = {}): RabbitProfile => RabbitProfileSchema.parse({
  rabbitId: "bot_0123456789abcdef", handle: "pixel", name: "Pixel", career: "Assistant", isMatrixRabbit: false, scope: "personal",
  look: { colour: "sky", ears: "up", eyes: "pill", accessory: "headphones" }, status: { state: "idle", asOf: at },
  home: { computerId: null, label: "Main", kind: "matrix" }, today: { kind: "unknown" }, revision, createdAt: at, updatedAt: at,
  pronouns: null, purpose: null, aspirations: [], traitChips: [], autonomy: "ask_risky", actionOverrides: {}, pausedUntil: null,
  sliders: { careful_bold: 50, concise_thorough: 50, asks_does: 50, formal_casual: 50 }, ...overrides,
});
const run = (actions: ProfileEditAction[]) => actions.reduce(profileEditReducer, initialProfileEdit);

describe("acknowledged saves never replay over a newer edit (Codex r5 P1-4)", () => {
  it("drops the sent value once saved, even when the readback already holds another window's newer value", () => {
    const state = run([{ type: "loaded", profile: server(3) }, { type: "edit", fields: { career: "Designer" } }, { type: "sent" },
      // The server applied ours (rev 4), then another window wrote Writer (rev 5) before our readback.
      { type: "saved", profile: server(5, { career: "Writer" }) }]);
    expect(pendingPatch(state)).toBeNull();
    expect(visibleProfile(state)?.career).toBe("Writer");
  });

  it("keeps an edit made after the request was sent and sends it next", () => {
    const state = run([{ type: "loaded", profile: server(3) }, { type: "edit", fields: { career: "Designer" } }, { type: "sent" },
      { type: "edit", fields: { career: "Painter" } }, { type: "saved", profile: server(5, { career: "Writer" }) }]);
    expect(visibleProfile(state)?.career).toBe("Painter");
    expect(pendingPatch(state)).toEqual({ baseRevision: 5, career: "Painter" });
  });
});

describe("optimistic profile edits (FR-4)", () => {
  it("shows the edit at once and sends it against the server revision", () => {
    const state = run([{ type: "loaded", profile: server(3) }, { type: "edit", fields: { career: "Designer" } }]);
    expect(visibleProfile(state)?.career).toBe("Designer");
    expect(pendingPatch(state)).toEqual({ baseRevision: 3, career: "Designer" });
  });

  it("keeps the user's value visible on conflict; Use mine resubmits against the new revision", () => {
    let state = run([{ type: "loaded", profile: server(3) }, { type: "edit", fields: { career: "Designer" } }, { type: "sent" },
      { type: "conflict", current: server(4, { career: "Writer" }) }]);
    expect(visibleProfile(state)?.career).toBe("Designer");
    expect(state.conflict?.career).toBe("Writer");
    expect(pendingPatch(state)).toBeNull();
    state = profileEditReducer(state, { type: "use_mine" });
    expect(pendingPatch(state)).toEqual({ baseRevision: 4, career: "Designer" });
  });

  it("Use theirs drops the local edit and shows the server value", () => {
    const state = run([{ type: "loaded", profile: server(3) }, { type: "edit", fields: { career: "Designer" } }, { type: "sent" },
      { type: "conflict", current: server(4, { career: "Writer" }) }, { type: "use_theirs" }]);
    expect(visibleProfile(state)?.career).toBe("Writer");
    expect(pendingPatch(state)).toBeNull();
  });

  it("keeps an edit made while a save was in flight", () => {
    const state = run([{ type: "loaded", profile: server(3) }, { type: "edit", fields: { career: "Designer" } }, { type: "sent" },
      { type: "edit", fields: { pronouns: "she/her" } }, { type: "saved", profile: server(4, { career: "Designer" }) }]);
    expect(visibleProfile(state)).toMatchObject({ career: "Designer", pronouns: "she/her" });
    expect(pendingPatch(state)).toEqual({ baseRevision: 4, pronouns: "she/her" });
  });

  it("never loses the latest local value until the server acknowledges it, whatever the order of server answers", () => {
    const careers = ["Designer", "Writer", "Engineer", "Analyst"];
    const action: fc.Arbitrary<ProfileEditAction> = fc.oneof(
      fc.constantFrom(...careers).map((career) => ({ type: "edit" as const, fields: { career } })),
      fc.constant({ type: "sent" as const }),
      fc.tuple(fc.integer({ min: 1, max: 20 }), fc.constantFrom(...careers)).map(([revision, career]) => ({ type: "saved" as const, profile: server(revision, { career }) })),
      fc.tuple(fc.integer({ min: 1, max: 20 }), fc.constantFrom(...careers)).map(([revision, career]) => ({ type: "conflict" as const, current: server(revision, { career }) })),
      fc.constant({ type: "use_mine" as const }),
    );
    fc.assert(fc.property(fc.array(action, { maxLength: 30 }), (actions) => {
      let state: ProfileEditState = profileEditReducer(initialProfileEdit, { type: "loaded", profile: server(1) });
      let lastEdit: string | null = null;
      let acknowledged = false;
      for (const next of actions) {
        // A successful save of a request that carried the latest edit acknowledges it: the server holds it, and any
        // different value in the readback is a later write from elsewhere (Codex r5 P1-4).
        if (next.type === "saved" && lastEdit !== null && state.inFlight?.career === lastEdit) acknowledged = true;
        state = profileEditReducer(state, next);
        if (next.type === "edit") { lastEdit = next.fields.career ?? null; acknowledged = false; }
      }
      // Without "Use theirs", the last thing the user typed is what they see until the server acknowledges it.
      if (lastEdit && !acknowledged) expect(visibleProfile(state)?.career).toBe(lastEdit);
      // An acknowledged edit never replays over the server's value.
      if (lastEdit && acknowledged) expect(pendingPatch(state)?.career).toBeUndefined();
    }));
  });
});
