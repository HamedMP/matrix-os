import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  createFixtureResearchClient,
  formatResearchMeta,
  parseResearchResult,
  RESEARCH_FIGMA_PRESENTATION,
  RESEARCH_FIXTURE_QUESTION,
  RESEARCH_FIXTURE_RESULT,
  RESEARCH_LIMITS,
  researchFixtureAvailable,
  researchTabTitle,
  researchTopic,
  resolveCitations,
  searchedSummary,
  ResearchError,
} from "../../../packages/ui/src/office-research/research-model";

/** WS-7's example answer (requests/ws7-to-ws10-research-brain-ask.md). */
const WS7_EXAMPLE = {
  status: "answered", answer: "The review is on Friday [1].", cited: [1],
  sources: [{ n: 1, type: "note", itemId: "fixture-review", title: "Project review", path: "Projects/Review.md" as string | null, excerpt: "Review on Friday.", occurredAt: "2026-12-08T10:00:00.000Z" }],
  scope: { searched: { note: 12 }, droppedGoogle: 0 }, route: { label: "Fixture route" }, durationMs: 35,
};

/** Bridge input is untrusted: a malformed or oversized result must never reach the view (fault: unbounded render). */
describe("parseResearchResult (BrainAskResult)", () => {
  it("accepts WS-7's example and the Figma fixture", () => {
    expect(parseResearchResult(WS7_EXAMPLE).answer).toBe("The review is on Friday [1].");
    expect(parseResearchResult(structuredClone(RESEARCH_FIXTURE_RESULT)).sources).toHaveLength(4);
  });

  it("accepts the email and calendar source types WS-7 added", () => {
    const raw = structuredClone(WS7_EXAMPLE);
    raw.sources[0]!.type = "email";
    raw.sources[0]!.path = null;
    expect(parseResearchResult(raw).sources[0]!.type).toBe("email");
  });

  it("refuses an answer past the length cap", () => {
    expect(() => parseResearchResult({ ...WS7_EXAMPLE, answer: "x".repeat(RESEARCH_LIMITS.answerChars + 1) })).toThrow(ResearchError);
  });

  it("refuses more than eight sources", () => {
    const source = WS7_EXAMPLE.sources[0]!;
    const sources = Array.from({ length: 9 }, (_, i) => ({ ...source, n: i + 1, itemId: `s${i}` }));
    expect(() => parseResearchResult({ ...WS7_EXAMPLE, sources })).toThrow(ResearchError);
  });

  it("refuses an unknown source type or status", () => {
    const raw = structuredClone(WS7_EXAMPLE);
    (raw.sources[0] as { type: string }).type = "jira";
    expect(() => parseResearchResult(raw)).toThrow(ResearchError);
    expect(() => parseResearchResult({ ...WS7_EXAMPLE, status: "maybe" })).toThrow(ResearchError);
  });

  it("refuses answered with no answer, and drops an answer on any other status", () => {
    expect(() => parseResearchResult({ ...WS7_EXAMPLE, answer: null })).toThrow(ResearchError);
    expect(parseResearchResult({ ...WS7_EXAMPLE, status: "ungrounded" }).answer).toBeNull();
  });

  it("keeps only cited numbers that name a returned source", () => {
    expect(parseResearchResult({ ...WS7_EXAMPLE, cited: [1, 4] }).cited).toEqual([1]);
  });
});

describe("resolveCitations", () => {
  const sources = parseResearchResult(structuredClone(RESEARCH_FIXTURE_RESULT)).sources;

  it("moves resolved [n] markers out of the prose into chips, in first-use order", () => {
    const { text, chips } = resolveCitations("B is true [2]. A is true [1]; B again [2].", sources);
    expect(text).toBe("B is true. A is true; B again.");
    expect(chips.map((chip) => chip.n)).toEqual([2, 1]);
  });

  it("leaves a marker that names no source as text", () => {
    expect(resolveCitations("Odd [7].", sources)).toEqual({ text: "Odd [7].", chips: [] });
  });

  it("renders the Figma prose from the fixture", () => {
    expect(resolveCitations(RESEARCH_FIXTURE_RESULT.answer!, sources).text).toBe(
      "Across 3 sources: the MSA v4 (§7) promises 99.9% monthly uptime with service credits; a Sep email from Rosa asked for 99.95%, which we declined; ticket OPS-188 tracks two outages in Nov (total 41 min, within SLA).",
    );
  });
});

describe("result lines", () => {
  it("shows the route and duration, and nothing without a route", () => {
    expect(formatResearchMeta({ label: "Opus 5" }, 14_000)).toBe("Opus 5 · 14s");
    expect(formatResearchMeta({ label: "Fixture route" }, 35)).toBe("Fixture route · 35 ms");
    expect(formatResearchMeta(null, 14_000)).toBeNull();
  });

  it("summarizes the searched scope", () => {
    expect(searchedSummary({ note: 312 })).toBe("312 notes searched");
    expect(searchedSummary({ note: 1, email: 40 })).toBe("1 note and 40 emails searched");
    expect(searchedSummary({})).toBeNull();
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
  it("uses the seeded Figma topic for the fixture", () => {
    expect(researchTabTitle(researchTopic(RESEARCH_FIXTURE_QUESTION, RESEARCH_FIGMA_PRESENTATION))).toBe("Research · Acme uptime");
  });
  it("falls back to the first words of the question", () => {
    expect(researchTopic("Which vendors renew in January next year?")).toBe("Which vendors renew in");
  });
});

describe("research.css", () => {
  it("uses tokens only: no hex color literals", () => {
    const css = readFileSync(path.resolve(__dirname, "../../../packages/ui/src/office-research/research.css"), "utf8");
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });
});
