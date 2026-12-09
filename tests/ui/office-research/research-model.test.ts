import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  createFixtureResearchClient,
  parseResearchAnswer,
  RESEARCH_FIXTURE_ANSWER,
  RESEARCH_LIMITS,
  researchFixtureAvailable,
  researchTabTitle,
  researchTopic,
  ResearchError,
} from "../../../packages/ui/src/office-research/research-model";

const valid = () => structuredClone(RESEARCH_FIXTURE_ANSWER);

/** Bridge input is untrusted: a malformed or oversized answer must never reach the view (fault: unbounded render). */
describe("parseResearchAnswer", () => {
  it("accepts the Figma fixture unchanged", () => {
    expect(parseResearchAnswer(valid())).toEqual(RESEARCH_FIXTURE_ANSWER);
  });

  it("refuses an answer past the length cap", () => {
    const raw = { ...valid(), answer: "x".repeat(RESEARCH_LIMITS.answerChars + 1) };
    expect(() => parseResearchAnswer(raw)).toThrow(ResearchError);
  });

  it("refuses more sources than the cap", () => {
    const source = valid().sources[0]!;
    const raw = { ...valid(), sources: Array.from({ length: RESEARCH_LIMITS.sources + 1 }, (_, i) => ({ ...source, id: `s${i}` })) };
    expect(() => parseResearchAnswer(raw)).toThrow(ResearchError);
  });

  it("refuses an unknown origin", () => {
    const raw = valid();
    (raw.sources[0] as { origin: string }).origin = "dropbox";
    expect(() => parseResearchAnswer(raw)).toThrow(ResearchError);
  });

  it("drops a citation whose source is not in the list", () => {
    const raw = valid();
    raw.citations.push({ id: "c-ghost", label: "Ghost", sourceId: "nope" });
    expect(parseResearchAnswer(raw).citations.map((c) => c.id)).not.toContain("c-ghost");
  });
});

describe("research availability (hidden without WS-7)", () => {
  it("is off with no MATRIX_FLAGS list", () => {
    expect(researchFixtureAvailable(undefined, true)).toBe(false);
  });
  it("is on under the explicit fixture flag, in any build", () => {
    expect(researchFixtureAvailable("studio_v2,studio_v2_research_fixture", false)).toBe(true);
  });
  it("is on in a dev build when MATRIX_FLAGS turns Research on", () => {
    expect(researchFixtureAvailable("all", true)).toBe(true);
    expect(researchFixtureAvailable("studio_v2,studio_v2_research", true)).toBe(true);
  });
  it("stays off in a production build without the fixture flag", () => {
    expect(researchFixtureAvailable("all", false)).toBe(false);
  });
  it("stays off when Research is forced off", () => {
    expect(researchFixtureAvailable("all,-studio_v2_research", true)).toBe(false);
  });
  it("the fixture client reports what it was built with", () => {
    expect(createFixtureResearchClient({ available: false }).available()).toBe(false);
    expect(createFixtureResearchClient({ available: true }).available()).toBe(true);
  });
});

describe("tab title", () => {
  it("uses the answer topic, as in Figma", () => {
    expect(researchTabTitle(researchTopic(RESEARCH_FIXTURE_ANSWER, "anything"))).toBe("Research · Acme uptime");
  });
  it("falls back to the first words of the question", () => {
    const { topic: _topic, ...rest } = RESEARCH_FIXTURE_ANSWER;
    expect(researchTopic(rest, "Which vendors renew in January next year?")).toBe("Which vendors renew in");
  });
});

describe("research.css", () => {
  it("uses tokens only: no hex color literals", () => {
    const css = readFileSync(path.resolve(__dirname, "../../../packages/ui/src/office-research/research.css"), "utf8");
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });
});
