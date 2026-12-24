/**
 * Why a compose turn could not save its view, said to the owner (spec 2797 →
 * Steps 6). Only Matrix's own fixed sentences, chosen by the rule the view
 * broke: never the model's words or a block name it made up, so the turn's
 * stored outcome and the composer's message stay owner-safe.
 */
import type { BlackboardToolResult } from "@matrix-os/kernel";

const OWNER_REASONS: Readonly<Record<string, string>> = {
  "unknown-type": "it used a block Matrix does not have",
  props: "it gave a block a setting that block does not have",
  children: "it put the wrong number of blocks inside another",
  "unknown-binding": "it asked for data the view cannot read",
  "binding-field": "it asked for data the view cannot read",
  expression: "it asked for data the view cannot read",
  "numbers-from-data": "it typed figures instead of reading them from your data",
};

export const BROKE_RULES = "the view broke Matrix's design rules";
/** The model's answer was not a view, a patch or a reply. */
export const UNREADABLE = "the AI's answer was not something Matrix can draw";

/** The first issue Matrix has a sentence for, else the general one. */
export function ownerReason(result: { issues?: BlackboardToolResult["issues"] }): string {
  const issues = Array.isArray(result.issues) ? result.issues : [];
  for (const issue of issues) {
    const rule = (issue as { rule?: unknown } | null)?.rule;
    if (typeof rule === "string" && Object.hasOwn(OWNER_REASONS, rule)) return OWNER_REASONS[rule]!;
  }
  return BROKE_RULES;
}

/** The composer's message for a turn that saved nothing, with its reason. */
export function invalidMessage(reason: string): string {
  return `Matrix could not build that view: ${reason}. Try saying it another way.`;
}

/** Every message `invalidMessage` can make: the shell shows only these (shell/src/blackboard/compose/messages.ts). */
export const INVALID_MESSAGES: readonly string[] = [...new Set([...Object.values(OWNER_REASONS), BROKE_RULES, UNREADABLE])].map(invalidMessage);
