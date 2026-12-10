// Outcome: typing a word in ⌘K ranks the command named with that word first.
// Fault detected (integrator bug ws3-cmdk-agents-query-ranks-game-center-first): cmdk's default fuzzy
// scorer put "Game Center" (a-g-e-n-t-s scattered) above "Open Agents", so Enter opened Game Center.
import { describe, expect, it } from "vitest";
import { paletteMatchScore } from "@matrix-os/ui/studio";

const rank = (values: string[], search: string) =>
  values.map((value) => ({ value, score: paletteMatchScore(value, search) }))
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score)
    .map((entry) => entry.value);

describe("paletteMatchScore", () => {
  it("ranks a whole-word match above a scattered-letter match", () => {
    expect(rank(["Game Center apps/games/index.html", "Open Agents agents", "Open Rabbits rabbits"], "Agents")[0]).toBe("Open Agents agents");
  });

  it("orders whole word > word prefix > substring > initials, case-insensitively", () => {
    const whole = paletteMatchScore("Open Terminal", "terminal");
    const prefix = paletteMatchScore("Open Terminal", "term");
    const substring = paletteMatchScore("Open Subterminal", "terminal");
    const initials = paletteMatchScore("Open Terminal Window", "otw");
    expect(whole).toBeGreaterThan(prefix);
    expect(prefix).toBeGreaterThan(substring);
    expect(substring).toBeGreaterThan(initials);
    expect(initials).toBeGreaterThan(0);
  });

  // cmdk 1.1.1 never re-sorts groups (it looks them up by internal id, but data-value is the heading), so a
  // weak match in an earlier group would sit above a strong one. Letters scattered inside words don't match.
  it("letters scattered inside words are not a match", () => {
    expect(paletteMatchScore("Game Center apps/games/index.html", "agents")).toBe(0);
    expect(paletteMatchScore("The Remote Machine", "termin")).toBe(0);
  });

  it("matches multi-word queries word by word and rejects non-matches", () => {
    expect(paletteMatchScore("Open Agents", "open ag")).toBeGreaterThan(paletteMatchScore("Game Center", "open ag"));
    expect(paletteMatchScore("Settings", "xyz")).toBe(0);
    expect(paletteMatchScore("Anything", "")).toBe(1);
  });
});
