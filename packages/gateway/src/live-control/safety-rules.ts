import type { LiveControlCommand, LiveControlElement, LiveControlReviewAction } from "@matrix-os/contracts/live-control";

export type SafetyDecision =
  | { decision: "allow" }
  | { decision: "review"; action: LiveControlReviewAction }
  | { decision: "refuse"; reason: "secret_field" | "unknown_element" };

export interface SafetyContext {
  /** The freshly resolved element the command acts on, when it names one. */
  element?: LiveControlElement;
  /** Whether keyboard focus is in a password or one-time-code field. */
  focusedSecure?: boolean;
  /** Name of the submit control of the form that has focus, if any. */
  submitLabel?: string;
}

// Whole words in a control's name. English only in version one (spec 2798, risks).
const REVIEW_RULES: Array<[LiveControlReviewAction, RegExp]> = [
  ["sign_out", /\b(sign out|log ?out)\b/],
  ["pay", /\b(pay|buy|purchase|place order|order now|checkout|check out|subscribe|donate|transfer|withdraw)\b/],
  ["delete", /\b(delete|remove|erase|discard|empty trash|clear all|deactivate|close account)\b/],
  ["publish", /\b(publish|post|tweet)\b/],
  ["send", /\b(send|reply|reply all|forward)\b/],
];

/** The review a control's own name calls for, if any. */
export function reviewActionFor(name: string | undefined): LiveControlReviewAction | undefined {
  if (!name) return undefined;
  const text = name.trim().replace(/\s+/g, " ").toLowerCase();
  return REVIEW_RULES.find(([, pattern]) => pattern.test(text))?.[0];
}

/** Controls that hold a value rather than trigger something. Their label is content
 * (a task called "Buy milk"), so it is not judged; any other role is. */
const VALUE_ROLES = new Set(["textbox", "searchbox", "checkbox", "radio", "switch", "combobox", "listbox", "slider", "spinbutton"]);
const triggers = (element: LiveControlElement) => !VALUE_ROLES.has(element.role.trim().toLowerCase());

const ALLOW: SafetyDecision = { decision: "allow" };
const review = (action: LiveControlReviewAction | undefined): SafetyDecision => (action ? { decision: "review", action } : ALLOW);

/**
 * Decides whether one command may run, needs the owner's yes, or is refused.
 * It reads only the command and what the screen adapter observed. Nothing the
 * planner writes about its own intent is an input.
 */
export function assessCommand(command: LiveControlCommand, context: SafetyContext): SafetyDecision {
  switch (command.kind) {
    case "click":
    case "select":
      if (!context.element) return { decision: "refuse", reason: "unknown_element" };
      return triggers(context.element) ? review(reviewActionFor(context.element.name)) : ALLOW;
    case "type":
      if (command.element !== undefined && !context.element) return { decision: "refuse", reason: "unknown_element" };
      if (context.element?.secure || (command.element === undefined && context.focusedSecure)) return { decision: "refuse", reason: "secret_field" };
      return ALLOW;
    case "press":
      return command.keys[command.keys.length - 1] === "enter" ? review(reviewActionFor(context.submitLabel)) : ALLOW;
    default:
      return ALLOW;
  }
}
