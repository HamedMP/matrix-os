import { describe, expect, it } from "vitest";
import { askStatusLine, citationParts } from "./ask-model";

describe("brain ask", () => {
  it("splits adjacent citations and keeps the text between them", () => {
    expect(citationParts("May 14–21 [1][2]. Budget [4].")).toEqual([
      { kind: "text", text: "May 14–21 " },
      { kind: "cite", n: 1 },
      { kind: "cite", n: 2 },
      { kind: "text", text: ". Budget " },
      { kind: "cite", n: 4 },
      { kind: "text", text: "." },
    ]);
  });

  it("reports what was actually searched", () => {
    expect(askStatusLine({ scope: { searched: { note: 6000, app: 654 }, droppedGoogle: 0 }, durationMs: 2100 })).toBe("searched 6,654 items · 2.1 s");
  });
});
