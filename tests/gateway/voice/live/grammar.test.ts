import { describe, expect, it } from "vitest";
import { matchConfirmGrammar, matchEndOfAnswer } from "../../../../packages/gateway/src/voice/live/grammar.js";

describe("end-of-answer grammar (HR-2)", () => {
  it("ends on that's it and returns the answer without it", () => {
    expect(matchEndOfAnswer("I live with Sam and I always forget birthdays, that's it.")).toEqual({ ended: true, answer: "I live with Sam and I always forget birthdays" });
    expect(matchEndOfAnswer("That’s it")).toEqual({ ended: true, answer: "" });
    expect(matchEndOfAnswer("Maya and I are going to Lisbon. I'm done")).toMatchObject({ ended: true, answer: "Maya and I are going to Lisbon." });
  });

  it("does not end mid-answer", () => {
    expect(matchEndOfAnswer("that's it for the chores, then there's work").ended).toBe(false);
    expect(matchEndOfAnswer("I work at a design studio").ended).toBe(false);
  });

  it("keeps the answer when punctuation joins it to the closing phrase", () => {
    expect(matchEndOfAnswer("I live with Sam-that’s it.")).toEqual({ ended: true, answer: "I live with Sam" });
    expect(matchEndOfAnswer("I  live with Sam, that is all!")).toEqual({ ended: true, answer: "I  live with Sam" });
  });
});

describe("confirm grammar (TK-8)", () => {
  it.each([["yes", "confirm"], ["Yes, delete it", "confirm"], ["confirm", "confirm"], ["no", "cancel"], ["Cancel.", "cancel"]] as const)("%s → %s", (text, expected) => {
    expect(matchConfirmGrammar(text)).toBe(expected);
  });

  it.each(["yes but wait", "yes, actually not that one", "maybe", "", "what branch is it?", "no wait yes"])("leaves the card for %j", (text) => {
    expect(matchConfirmGrammar(text)).toBeNull();
  });
});
