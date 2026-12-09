import { describe, expect, it } from "vitest";
import { z } from "zod/v4";
import * as discovery from "../../../packages/contracts/src/discovery/index.js";
import { aggregateFindings, coverageFromAnswers, FORBIDDEN_AFFECT_FIELD, resolveEvidence, sanitizeSessionAnalysis, type TranscriptLine } from "../../../packages/contracts/src/discovery/analysis.js";

const lines: TranscriptLine[] = [
  { seq: 1, speaker: "interviewer", text: "Where does an invoice arrive first?" },
  { seq: 2, speaker: "respondent", text: "It comes into the AP inbox. I check the PO and the supplier." },
  { seq: 3, speaker: "interviewer", text: "What if there is no PO?" },
  { seq: 4, speaker: "respondent", text: "I email the buyer. If nobody answers in two days I ask Maya." },
];

function keysOf(schema: unknown, seen = new Set<unknown>()): string[] {
  if (!schema || typeof schema !== "object" || seen.has(schema)) return [];
  seen.add(schema);
  const def = (schema as { _zod?: { def?: Record<string, unknown> } })._zod?.def;
  if (!def) return [];
  const out: string[] = [];
  const shape = def.shape as Record<string, unknown> | undefined;
  if (shape) for (const [key, child] of Object.entries(shape)) out.push(key, ...keysOf(child, seen));
  for (const field of ["element", "innerType", "in", "out", "schema", "valueType"]) out.push(...keysOf(def[field], seen));
  for (const option of (def.options as unknown[] | undefined) ?? []) out.push(...keysOf(option, seen));
  return out;
}

describe("analysis contracts", () => {
  it("has no field anywhere in the Discover contracts that classifies emotion, sentiment or personality", () => {
    const schemas = Object.values(discovery).filter((value) => value instanceof z.ZodType);
    expect(schemas.length).toBeGreaterThan(20);
    const keys = schemas.flatMap((schema) => keysOf(schema));
    expect(keys.length).toBeGreaterThan(100);
    expect(keys.filter((key) => FORBIDDEN_AFFECT_FIELD.test(key))).toEqual([]);
  });

  it("drops sentiment and other unknown fields, and skips invalid findings instead of failing", () => {
    const result = sanitizeSessionAnalysis({
      summary: "AP codes invoices by hand.",
      sentiment: "negative",
      findings: [
        { statement: "Missing POs wait for the buyer", kind: "wait", importance: "key", evidence: [{ segmentSeq: 4 }], mood: "annoyed" },
        { statement: "", kind: "step", evidence: [] },
        { statement: "Feels stressed", kind: "emotion", evidence: [] },
      ],
      processes: [{ name: "Invoice coding", description: "", participants: ["Jonas Berg"], roles: ["AP clerk"] }],
    });
    expect(result).toEqual({
      summary: "AP codes invoices by hand.",
      topicsCovered: [],
      findings: [{ statement: "Missing POs wait for the buyer", kind: "wait", importance: "key", evidence: [{ segmentSeq: 4 }] }],
      processes: [{ name: "Invoice coding", description: "", roles: ["AP clerk"], tools: [] }],
    });
    expect(JSON.stringify(result)).not.toContain("Jonas");
  });

  it("resolves evidence only to the respondent's own lines, by sequence or quote", () => {
    expect(resolveEvidence({ segmentSeq: 4 }, lines)).toEqual({ segmentSeq: 4, quote: lines[3]!.text });
    expect(resolveEvidence({ quote: "I email the buyer." }, lines)).toEqual({ segmentSeq: 4, quote: "I email the buyer." });
    expect(resolveEvidence({ segmentSeq: 3 }, lines)).toBeNull();
    expect(resolveEvidence({ quote: "something nobody said" }, lines)).toBeNull();
    expect(resolveEvidence({ segmentSeq: 99 }, lines)).toBeNull();
  });

  it("merges findings across sessions by kind and statement, counts sessions, and drops claims without evidence", () => {
    const aggregated = aggregateFindings([
      { sessionId: "dss_aaaaaaaaaaaaaaaaaaaaaaaaaa", attribution: "AP clerk, Finance", lines, findings: [
        { statement: "Missing POs wait for the buyer", kind: "wait", importance: "supporting", evidence: [{ segmentSeq: 4 }] },
        { statement: "The ledger is slow", kind: "opinion", importance: "supporting", evidence: [{ quote: "not in the transcript" }] },
      ] },
      { sessionId: "dss_bbbbbbbbbbbbbbbbbbbbbbbbbb", attribution: "someone in Finance", lines, findings: [
        { statement: "missing POs  wait for the buyer", kind: "wait", importance: "key", evidence: [{ quote: "I email the buyer" }] },
        { statement: "Invoices arrive in the AP inbox", kind: "step", importance: "supporting", evidence: [{ segmentSeq: 2 }] },
      ] },
    ]);
    expect(aggregated.map((f) => [f.kind, f.importance, f.sessionIds.length])).toEqual([["wait", "key", 2], ["step", "supporting", 1]]);
    expect(aggregated[0]!.evidence.map((e) => e.attribution)).toEqual(["AP clerk, Finance", "someone in Finance"]);
  });

  it("derives topic coverage from answers when there is no analysis", () => {
    const asked = new Map([["a", 2], ["b", 1]]);
    expect(coverageFromAnswers(asked, new Map([["a", 2]]), "a")).toBe("full");
    expect(coverageFromAnswers(asked, new Map([["a", 1]]), "a")).toBe("partial");
    expect(coverageFromAnswers(asked, new Map(), "b")).toBe("not_covered");
    expect(coverageFromAnswers(asked, new Map(), "missing")).toBe("not_covered");
  });
});
