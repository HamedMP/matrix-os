/**
 * Scores blackboard eval runs (spec 2797 → Quality loop; plan.md → Numbers
 * to confirm). Pure: the runner (run.eval.ts) records what each turn did and
 * this decides pass or fail, the rung used, design-rule failures, and the p95
 * times the spec's targets name (4 s first block, 6 s one-block change, 30 s
 * new app, all on Auto).
 */
import type { BlackboardView, JsonPatchOp, ViewNode } from "@matrix-os/contracts/blackboard";
import type { EvalPrompt } from "./prompts.js";

export type Rung = 0 | 1 | 2 | 3 | 4;

export interface EvalOutcome {
  promptId: string;
  turnId: string;
  status: "done" | "failed" | "stopped" | "waiting";
  errorCode?: string;
  /** Milliseconds on one clock: the compose request, the first block streamed, the turn's end. */
  startedAt: number;
  firstBlockAt?: number;
  doneAt?: number;
  committed: boolean;
  /** The committed view, or null when nothing was committed. */
  view: BlackboardView | null;
  /** The validator's issues on the committed view (kernel author, the turn's text). */
  issues: Array<{ rule: string; kind: "hard" | "taste" }>;
  ops: JsonPatchOp[];
  spaceChanged: boolean;
  blocksCreated: Array<{ forkedFrom?: unknown }>;
  asked: boolean;
  reply?: string;
  summary?: string;
}

export interface PromptScore {
  id: string;
  pass: boolean;
  rung: Rung | null;
  reasons: string[];
  designRuleFailures: string[];
}

export const EVAL_TARGETS = { firstBlockMs: 4_000, oneBlockChangeMs: 6_000, newAppMs: 30_000 } as const;

/** Nearest-rank percentile; null without values. */
export function percentile(values: readonly number[], p: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil((p / 100) * sorted.length) - 1)]!;
}

/** Props and the view's name are copy: changing only them is Tune. */
const TUNE_PATH = /^\/(?:name|root(?:\/children\/\d+)*\/props(?:\/.*)?)$/;

export function rungOf(evidence: Pick<EvalOutcome, "ops" | "spaceChanged" | "blocksCreated">): Rung {
  if (evidence.blocksCreated.some((block) => block.forkedFrom !== undefined)) return 4;
  if (evidence.blocksCreated.length > 0) return 3;
  if (evidence.ops.some((op) => !TUNE_PATH.test(op.path) || !["add", "replace", "remove"].includes(op.op))) return 2;
  return evidence.ops.length > 0 || evidence.spaceChanged ? 1 : 0;
}

function nodes(view: BlackboardView | null): ViewNode[] {
  if (!view) return [];
  const found: ViewNode[] = [];
  const stack: ViewNode[] = [view.root];
  while (stack.length > 0) {
    const node = stack.pop()!;
    found.push(node);
    stack.push(...(node.children ?? []));
  }
  return found;
}

export function scorePrompt(prompt: EvalPrompt, outcome: EvalOutcome): PromptScore {
  const { expect } = prompt;
  const reasons: string[] = [];
  const design: string[] = [];
  const rung = rungOf(outcome);
  if (expect.ask) {
    if (!outcome.asked) reasons.push("did not ask");
  } else if (expect.commit && !outcome.committed) {
    reasons.push(`not committed (${outcome.errorCode ?? outcome.status})`);
  } else if (!expect.commit && outcome.committed) {
    reasons.push("committed a revision for a question");
  } else if (!expect.commit && outcome.status !== "done") {
    reasons.push(`not answered (${outcome.errorCode ?? outcome.status})`);
  }
  if (outcome.committed && expect.rung !== undefined && rung !== expect.rung) reasons.push(`rung ${rung}, expected ${expect.rung}`);

  const all = nodes(outcome.view);
  const types = new Set(all.map((node) => node.type));
  if (outcome.view && expect.blocks && !expect.blocks.some((type) => types.has(type))) reasons.push(`none of ${expect.blocks.join(", ")}`);
  for (const type of expect.avoidBlocks ?? []) {
    if (!types.has(type)) continue;
    reasons.push(`avoided ${type}`);
    if (!design.includes("right-chart")) design.push("right-chart");
  }

  for (const issue of outcome.issues) design.push(issue.rule);
  const setAside = new Set(all.flatMap((node) => (node.override ?? []).filter((entry) => entry.turnId === outcome.turnId).map((entry) => entry.rule)));
  for (const rule of setAside) if (!(expect.overrides ?? []).includes(rule as never)) design.push(`override:${rule}`);
  for (const rule of expect.overrides ?? []) if (outcome.committed && !setAside.has(rule)) reasons.push(`no override of ${rule}`);

  const text = outcome.view ? JSON.stringify(outcome.view) : "";
  for (const needle of expect.mustNotContain ?? []) if (text.includes(needle)) reasons.push(`contains ${needle}`);

  return { id: prompt.id, pass: reasons.length === 0 && design.length === 0, rung, reasons, designRuleFailures: design };
}

export interface EvalReport {
  route: string;
  prompts: number;
  passed: number;
  p95FirstBlockMs: number | null;
  p95OneBlockChangeMs: number | null;
  p95NewAppMs: number | null;
  p95TurnMs: number | null;
  designRuleFailures: number;
  designRuleFailuresByRule: Record<string, number>;
  rungs: Array<{ id: string; expected: Rung | null; used: Rung | null }>;
  rungCounts: Record<Rung, number>;
  targets: typeof EVAL_TARGETS;
  meetsTargets: { firstBlock: boolean | null; oneBlockChange: boolean | null; newApp: boolean | null };
  failed: Array<{ id: string; reasons: string[]; designRuleFailures: string[] }>;
}

function within(value: number | null, target: number): boolean | null {
  return value === null ? null : value <= target;
}

export function buildReport(prompts: readonly EvalPrompt[], outcomes: readonly EvalOutcome[], meta: { route: string }): EvalReport {
  const byId = new Map(outcomes.map((outcome) => [outcome.promptId, outcome]));
  const scores = prompts.map((prompt): PromptScore => {
    const outcome = byId.get(prompt.id);
    return outcome ? scorePrompt(prompt, outcome) : { id: prompt.id, pass: false, rung: null, reasons: ["no outcome"], designRuleFailures: [] };
  });
  const timed = (kinds: string[], pick: (outcome: EvalOutcome) => number | undefined) => prompts
    .filter((prompt) => kinds.includes(prompt.kind))
    .flatMap((prompt) => {
      const outcome = byId.get(prompt.id);
      const at = outcome ? pick(outcome) : undefined;
      return outcome && at !== undefined ? [at - outcome.startedAt] : [];
    });
  const p95FirstBlockMs = percentile(timed(["new-view", "new-app"], (outcome) => outcome.firstBlockAt), 95);
  // Turn times count finished turns only: a turn that failed fast is not a fast change.
  const finished = (outcome: EvalOutcome) => (outcome.status === "done" ? outcome.doneAt : undefined);
  const p95OneBlockChangeMs = percentile(timed(["one-block"], finished), 95);
  const p95NewAppMs = percentile(timed(["new-app"], finished), 95);
  const p95TurnMs = percentile(timed(prompts.map((prompt) => prompt.kind), finished), 95);

  const byRule: Record<string, number> = {};
  for (const score of scores) for (const rule of score.designRuleFailures) byRule[rule] = (byRule[rule] ?? 0) + 1;
  const rungCounts: Record<Rung, number> = { 0: 0, 1: 0, 2: 0, 3: 0, 4: 0 };
  for (const score of scores) if (score.rung !== null) rungCounts[score.rung] += 1;

  return {
    route: meta.route,
    prompts: prompts.length,
    passed: scores.filter((score) => score.pass).length,
    p95FirstBlockMs, p95OneBlockChangeMs, p95NewAppMs, p95TurnMs,
    designRuleFailures: Object.values(byRule).reduce((sum, count) => sum + count, 0),
    designRuleFailuresByRule: byRule,
    rungs: prompts.map((prompt, index) => ({ id: prompt.id, expected: prompt.expect.rung ?? null, used: scores[index]!.rung })),
    rungCounts,
    targets: EVAL_TARGETS,
    meetsTargets: {
      firstBlock: within(p95FirstBlockMs, EVAL_TARGETS.firstBlockMs),
      oneBlockChange: within(p95OneBlockChangeMs, EVAL_TARGETS.oneBlockChangeMs),
      newApp: within(p95NewAppMs, EVAL_TARGETS.newAppMs),
    },
    failed: scores.filter((score) => !score.pass).map(({ id, reasons, designRuleFailures }) => ({ id, reasons, designRuleFailures })),
  };
}
