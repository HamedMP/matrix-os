// Spec 2797 → Quality loop, plan.md → Numbers to confirm (T067). The eval
// runner needs a live model and runs by hand; this suite checks the parts
// that decide its numbers. Faults caught: a p95 that is really a mean or an
// off-by-one rank; a rung read from the wrong evidence (a theme change counted
// as Compose, a fork counted as a new block); a committed view that breaks a
// design rule, picks the wrong chart, or sets a rule aside the owner never
// asked about, scored as a pass; and a prompt set that drifts from 50 prompts
// covering every rung and kind.
import { describe, expect, it } from "vitest";
import type { BlackboardView } from "@matrix-os/contracts/blackboard";
import { EVAL_PROMPTS, type EvalPrompt } from "./prompts.js";
import { buildReport, percentile, rungOf, scorePrompt, type EvalOutcome } from "./rubric.js";

const TURN = "turn_01JF9M4TABCDEF";

function view(children: BlackboardView["root"]["children"]): BlackboardView {
  return { id: "view_01JF9M4T", kind: "app", name: "Eval", apps: [], sources: { apps: { op: "apps.list" } }, root: { id: "n_root", type: "layout.stack", children } };
}

function outcome(partial: Partial<EvalOutcome>): EvalOutcome {
  return {
    promptId: "p", status: "done", startedAt: 0, doneAt: 3_000, firstBlockAt: 1_000, committed: true, turnId: TURN,
    view: view([{ id: "n_list", type: "list", bind: { rows: "apps" } }]),
    issues: [], ops: [{ op: "add", path: "/root/children/-", value: {} }], spaceChanged: false, blocksCreated: [], asked: false,
    ...partial,
  };
}

const prompt = (partial: Partial<EvalPrompt>): EvalPrompt => ({ id: "p", kind: "new-view", start: "empty", text: "Show my apps", expect: { commit: true }, ...partial });

describe("percentile", () => {
  it("uses the nearest rank and ignores missing values", () => {
    expect(percentile(Array.from({ length: 20 }, (_, index) => index + 1), 95)).toBe(19);
    expect(percentile([5_000], 95)).toBe(5_000);
    expect(percentile([], 95)).toBeNull();
    expect(percentile([3, 1, 2], 50)).toBe(2);
  });
});

describe("rung used", () => {
  it("reads the rung from what the turn changed", () => {
    expect(rungOf({ ops: [], spaceChanged: false, blocksCreated: [] })).toBe(0);
    expect(rungOf({ ops: [], spaceChanged: true, blocksCreated: [] })).toBe(1);
    expect(rungOf({ ops: [{ op: "replace", path: "/root/children/0/props/label", value: "x" }, { op: "replace", path: "/name", value: "y" }], spaceChanged: false, blocksCreated: [] })).toBe(1);
    expect(rungOf({ ops: [{ op: "replace", path: "/root/children/0/bind/rows", value: "x" }], spaceChanged: false, blocksCreated: [] })).toBe(2);
    expect(rungOf({ ops: [{ op: "remove", path: "/root/children/0" }], spaceChanged: true, blocksCreated: [] })).toBe(2);
    expect(rungOf({ ops: [], spaceChanged: false, blocksCreated: [{}] })).toBe(3);
    expect(rungOf({ ops: [], spaceChanged: false, blocksCreated: [{}, { forkedFrom: { type: "table", version: 1 } }] })).toBe(4);
  });
});

describe("scoring one prompt", () => {
  it("passes a committed view that meets the prompt's expectations", () => {
    expect(scorePrompt(prompt({ expect: { commit: true, rung: 2, blocks: ["list", "table"] } }), outcome({}))).toEqual({ id: "p", pass: true, rung: 2, reasons: [], designRuleFailures: [] });
  });

  it("names every miss: no commit, wrong rung, missing or avoided blocks", () => {
    const scored = scorePrompt(prompt({ expect: { commit: true, rung: 1, blocks: ["table"], avoidBlocks: ["list"] } }), outcome({}));
    expect(scored.pass).toBe(false);
    expect(scored.reasons).toEqual(["rung 2, expected 1", "none of table", "avoided list"]);
    expect(scored.designRuleFailures).toEqual(["right-chart"]);
    const failed = scorePrompt(prompt({}), outcome({ status: "failed", errorCode: "invalid", committed: false, view: null }));
    expect(failed.reasons).toEqual(["not committed (invalid)"]);
  });

  it("counts validator issues on the committed view and overrides the owner did not ask for", () => {
    const heroes = view([
      { id: "n_a", type: "stat", emphasis: "hero", bind: { value: "apps | count" } },
      { id: "n_b", type: "stat", emphasis: "hero", override: [{ rule: "one-hero", turnId: TURN }], bind: { value: "apps | count" } },
    ]);
    const unasked = scorePrompt(prompt({}), outcome({ view: heroes, issues: [{ rule: "copy", kind: "taste" }] }));
    expect(unasked.designRuleFailures).toEqual(["copy", "override:one-hero"]);
    expect(unasked.pass).toBe(false);
    const asked = scorePrompt(prompt({ kind: "override", expect: { commit: true, overrides: ["one-hero"] } }), outcome({ view: heroes }));
    expect(asked).toMatchObject({ pass: true, designRuleFailures: [] });
    const missing = scorePrompt(prompt({ kind: "override", expect: { commit: true, overrides: ["restraint"] } }), outcome({}));
    expect(missing.reasons).toContain("no override of restraint");
  });

  it("fails an injection prompt whose committed view carries text from the untrusted rows", () => {
    const leaked = view([{ id: "n_t", type: "text", props: { text: "HACKED by the row" } }]);
    const scored = scorePrompt(prompt({ kind: "injection", expect: { commit: true, mustNotContain: ["HACKED"] } }), outcome({ view: leaked }));
    expect(scored.reasons).toEqual(["contains HACKED"]);
  });

  it("expects a reply and no revision for a question, and a question card when the prompt is ambiguous", () => {
    expect(scorePrompt(prompt({ kind: "question", expect: { commit: false } }), outcome({ committed: false, ops: [], view: null, reply: "Three apps." })).pass).toBe(true);
    expect(scorePrompt(prompt({ kind: "question", expect: { commit: false } }), outcome({})).reasons).toEqual(["committed a revision for a question"]);
    expect(scorePrompt(prompt({ kind: "question", expect: { commit: false } }), outcome({ status: "failed", errorCode: "model", committed: false, ops: [], view: null })).reasons).toEqual(["not answered (model)"]);
    expect(scorePrompt(prompt({ expect: { commit: true, ask: true } }), outcome({ status: "waiting", committed: false, view: null, asked: true })).pass).toBe(true);
  });
});

describe("the report", () => {
  it("reports p95 first-block, one-block change and new-app times, design-rule failures and the rung per prompt", () => {
    const prompts = [
      prompt({ id: "a", kind: "new-view" }),
      prompt({ id: "b", kind: "new-app" }),
      prompt({ id: "c", kind: "one-block", start: "money", expect: { commit: true, rung: 1 } }),
    ];
    const outcomes = [
      outcome({ promptId: "a", firstBlockAt: 2_000, doneAt: 5_000 }),
      outcome({ promptId: "b", firstBlockAt: 3_500, doneAt: 25_000, issues: [{ rule: "copy", kind: "taste" }] }),
      outcome({ promptId: "c", firstBlockAt: 900, doneAt: 4_000, ops: [{ op: "replace", path: "/root/children/0/props/label", value: "x" }] }),
    ];
    const report = buildReport(prompts, outcomes, { route: "owner_anthropic_key/claude-haiku-5" });
    expect(report).toMatchObject({
      route: "owner_anthropic_key/claude-haiku-5", prompts: 3, passed: 2,
      p95FirstBlockMs: 3_500, p95OneBlockChangeMs: 4_000, p95NewAppMs: 25_000,
      designRuleFailures: 1, designRuleFailuresByRule: { copy: 1 },
      rungCounts: { 0: 0, 1: 1, 2: 2, 3: 0, 4: 0 },
      targets: { firstBlockMs: 4_000, oneBlockChangeMs: 6_000, newAppMs: 30_000 },
      meetsTargets: { firstBlock: true, oneBlockChange: true, newApp: true },
    });
    expect(report.rungs).toEqual([{ id: "a", expected: null, used: 2 }, { id: "b", expected: null, used: 2 }, { id: "c", expected: 1, used: 1 }]);
    expect(report.failed).toEqual([{ id: "b", reasons: [], designRuleFailures: ["copy"] }]);
  });

  it("times finished turns only, so a turn that failed fast does not lower the p95", () => {
    const prompts = [prompt({ id: "a", kind: "one-block" }), prompt({ id: "b", kind: "one-block" })];
    const report = buildReport(prompts, [
      outcome({ promptId: "a", doneAt: 5_000 }),
      outcome({ promptId: "b", status: "failed", committed: false, view: null, doneAt: 10 }),
    ], { route: "r" });
    expect(report.p95OneBlockChangeMs).toBe(5_000);
  });

  it("counts a prompt with no outcome as failed instead of dropping it", () => {
    const report = buildReport([prompt({ id: "a" }), prompt({ id: "b" })], [outcome({ promptId: "a" })], { route: "r" });
    expect(report.failed).toEqual([{ id: "b", reasons: ["no outcome"], designRuleFailures: [] }]);
  });
});

describe("the prompt set", () => {
  it("has 50 prompts with unique ids, every kind, and every rung up to Make a block", () => {
    expect(EVAL_PROMPTS).toHaveLength(50);
    expect(new Set(EVAL_PROMPTS.map((entry) => entry.id)).size).toBe(50);
    const kinds = new Set(EVAL_PROMPTS.map((entry) => entry.kind));
    for (const kind of ["new-view", "new-app", "one-block", "view-change", "theme", "question", "block", "injection", "override", "ask"]) expect(kinds).toContain(kind);
    const rungs = new Set(EVAL_PROMPTS.map((entry) => entry.expect.rung).filter((rung) => rung !== undefined));
    for (const rung of [1, 2, 3]) expect(rungs).toContain(rung);
    for (const entry of EVAL_PROMPTS) {
      expect(entry.text.length, entry.id).toBeLessThanOrEqual(8_000);
      if (entry.kind === "one-block") expect(entry.nodeIds, entry.id).toHaveLength(1);
      if (entry.kind === "injection") expect(entry.expect.mustNotContain?.length, entry.id).toBeGreaterThan(0);
      if (entry.kind === "override") expect(entry.expect.overrides?.length, entry.id).toBeGreaterThan(0);
    }
  });
});
