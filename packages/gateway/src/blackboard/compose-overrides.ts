/**
 * Taste-rule overrides in a compose turn (spec 2797 → Design rules the
 * validator enforces). The validator accepts a node's `override` of a taste
 * rule; a compose turn may add one only when the owner's own words in this
 * turn ask for what the rule forbids, and only with this turn's id. Nothing
 * else the model reads (sample rows, view labels) can grant one. Overrides
 * already in the view from earlier turns stay as they are. Hard rules cannot
 * be named at all: the node schema accepts taste rules only.
 */
import { TASTE_RULES, type BlackboardView, type ViewNode } from "@matrix-os/contracts/blackboard";
import type { ViewIssue } from "./validate.js";

export type TasteRule = (typeof TASTE_RULES)[number];

/** How each rule reads in a summary the owner sees. */
export const TASTE_RULE_LABELS: Record<TasteRule, string> = {
  "one-hero": "one hero",
  restraint: "restraint",
  "right-chart": "right chart",
  "grid-integrity": "grid",
  copy: "copy",
  contrast: "contrast",
};

const COUNT = "(?:\\d{2,}|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|twenty|thirty|forty|fifty|dozens?(?: of)?|lots of|tons of|loads of|as many)";
const BLOCKS = "(?:charts?|graphs?|blocks?|cards?|tiles?|widgets?|stats?|figures?|panels?|tables?|lists?)";

/** Phrases that ask for what a rule forbids. Bounded, case-insensitive, read from the owner's request only. */
const ASKS: Record<TasteRule, RegExp[]> = {
  "one-hero": [
    /\b(?:two|three|four|both|several|multiple|many|all|every)\b[^.\n]{0,40}\bhero(?:es)?\b/i,
    /\bheroes\b/i,
  ],
  restraint: [
    new RegExp(`\\b${COUNT}\\b[^.\\n]{0,30}\\b${BLOCKS}\\b`, "i"),
    /\b(?:cram|pack|squeeze)\b[^.\n]{0,40}\b(?:everything|all|in)\b/i,
    /\b(?:everything|all of (?:it|them))\s+on\s+one\s+(?:screen|page|view)\b/i,
  ],
  "right-chart": [
    /\b(?:pie|donut|doughnut|line|area|bar|stacked|funnel|scatter|heat ?map|bullet|ring|radar|spark ?line)\s+(?:charts?|graphs?|plots?)\b/i,
    /\b(?:sparklines?|heatmaps?|pie)\b/i,
  ],
  "grid-integrity": [
    /\b(?:gaps?|empty space|blank space|uneven|ragged|asymmetric(?:al)?|leave (?:a |some )?space)\b/i,
  ],
  copy: [
    /\b(?:all caps|uppercase|upper case|lowercase|lower case|shouting|emojis?|long (?:labels?|titles?|names?)|welcome to)\b/i,
  ],
  contrast: [
    /\b(?:pale|faint|low[- ]contrast|light gr[ae]y|washed[- ]out|barely visible|subtle text|dim text|grey on grey)\b/i,
  ],
};

/** The taste rules the owner's request asks to set aside. */
export function requestedOverrides(text: string): Set<TasteRule> {
  const bounded = text.slice(0, 8_000);
  return new Set(TASTE_RULES.filter((rule) => ASKS[rule].some((pattern) => pattern.test(bounded))));
}

function overrideKeys(view: BlackboardView): Map<string, Array<{ rule: string; turnId: string }>> {
  const found = new Map<string, Array<{ rule: string; turnId: string }>>();
  const stack: ViewNode[] = [view.root];
  while (stack.length > 0) {
    const node = stack.pop()!;
    if (node.override?.length) found.set(node.id, node.override);
    stack.push(...(node.children ?? []));
  }
  return found;
}

/** Hard issues for overrides this turn added that the owner did not ask for, or that carry another turn's id. */
export function overrideIssues(view: BlackboardView, base: BlackboardView, turn: { id: string; text: string }): ViewIssue[] {
  const before = overrideKeys(base);
  const asked = requestedOverrides(turn.text);
  const issues: ViewIssue[] = [];
  for (const [nodeId, overrides] of overrideKeys(view)) {
    const kept = before.get(nodeId) ?? [];
    for (const entry of overrides) {
      if (kept.some((old) => old.rule === entry.rule && old.turnId === entry.turnId)) continue;
      if (entry.turnId !== turn.id) {
        issues.push({ rule: "override", kind: "hard", nodeId, message: "An override must carry this turn's id" });
      } else if (!asked.has(entry.rule as TasteRule)) {
        issues.push({ rule: "override", kind: "hard", nodeId, message: `The owner did not ask to set aside the ${entry.rule} rule` });
      }
    }
  }
  return issues;
}

/** The rules this turn set aside, for its summary. */
export function turnOverrides(view: BlackboardView, turnId: string): TasteRule[] {
  const rules = new Set<TasteRule>();
  for (const overrides of overrideKeys(view).values()) {
    for (const entry of overrides) if (entry.turnId === turnId) rules.add(entry.rule as TasteRule);
  }
  return TASTE_RULES.filter((rule) => rules.has(rule));
}

const SUMMARY_MAX = 120;

/** The summary with notes appended (". Set aside: one hero"), kept within the 120 characters Versions stores. */
export function summaryWithNotes(summary: string, notes: string[]): string {
  if (notes.length === 0) return summary;
  const base = summary.trim().replace(/[.\s]+$/, "");
  const suffix = `. ${notes.join(". ")}`.slice(0, SUMMARY_MAX - 1);
  return `${base.slice(0, Math.max(0, SUMMARY_MAX - suffix.length))}${suffix}`;
}
