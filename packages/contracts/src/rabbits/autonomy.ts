import { z } from "zod/v4";
import { RabbitAutonomySchema } from "#rabbits/hatch";

/** FR-16 action classes. `edit_path:<glob>` is a relative glob without `..`. */
export const RABBIT_ACTION_CLASSES = [
  "merge_pr", "push_main", "push_code", "spend_over_daily", "spend_money", "message_external", "send_message",
  "post_github_comment", "use_saved_passwords",
] as const;
export const RabbitActionClassSchema = z.union([
  z.enum(RABBIT_ACTION_CLASSES),
  z.string().regex(/^edit_path:(?!\/)(?!.*\.\.)[A-Za-z0-9_.*\/{},-]{1,200}$/).refine(isWellFormedPathGlob, { message: "Invalid path pattern" }),
]);

/**
 * Brace groups are balanced and not nested, and a comma appears only inside one: "{a,b}.md" is two names,
 * "a,b.md" is refused rather than silently read as an alternation that could match other paths.
 */
function isWellFormedPathGlob(action: string): boolean {
  let inBraces = false;
  for (const char of action.slice("edit_path:".length)) {
    if (char === "{") { if (inBraces) return false; inBraces = true; }
    else if (char === "}") { if (!inBraces) return false; inBraces = false; }
    else if (char === "," && !inBraces) return false;
  }
  return !inBraces;
}
export type RabbitActionClass = z.infer<typeof RabbitActionClassSchema>;
export type RabbitAutonomy = z.infer<typeof RabbitAutonomySchema>;

export const RabbitActionRuleSchema = z.enum(["allow", "ask", "deny"]);
export type RabbitActionRule = z.infer<typeof RabbitActionRuleSchema>;

export const RabbitActionOverrideSchema = z.object({
  rule: RabbitActionRuleSchema,
  /** Spend classes only: the rule applies above this amount. */
  thresholdMicroUsd: z.number().int().min(0).max(1_000_000_000_000).optional(),
}).strict();
/** Action classes whose rules may carry an amount threshold. */
export const RABBIT_SPEND_ACTIONS: ReadonlySet<string> = new Set(["spend_over_daily", "spend_money"]);
export const RabbitActionOverridesSchema = z.record(z.string(), RabbitActionOverrideSchema)
  .refine((value) => Object.keys(value).length <= 32, { message: "At most 32 overrides" })
  .refine((value) => Object.keys(value).every((key) => RabbitActionClassSchema.safeParse(key).success), { message: "Unknown action class" })
  .refine((value) => Object.entries(value).every(([key, override]) => override.thresholdMicroUsd === undefined || RABBIT_SPEND_ACTIONS.has(key)),
    { message: "Only spend rules take an amount" });
export type RabbitActionOverrides = z.infer<typeof RabbitActionOverridesSchema>;

const RISKY = new Set<string>(["merge_pr", "push_main", "spend_over_daily", "spend_money", "message_external", "use_saved_passwords"]);
const ALWAYS_ASK_BELOW_FULL = new Set<string>(["push_main", "spend_money", "use_saved_passwords"]);

/** Level defaults (R.11): ask_all asks for every effect; ask_risky asks for risky ones; act_report asks only for the most sensitive. */
export function levelDefault(level: RabbitAutonomy, action: string): RabbitActionRule {
  switch (level) {
    case "ask_all": return "ask";
    case "ask_risky": return RISKY.has(action) ? "ask" : "allow";
    case "act_report": return ALWAYS_ASK_BELOW_FULL.has(action) ? "ask" : "allow";
    case "full": return "allow";
    default: {
      const unreachable: never = level;
      return unreachable;
    }
  }
}

function classKey(action: string): string {
  return action.startsWith("edit_path:") ? "edit_path" : action;
}

export interface ResolveActionRuleInput {
  level: RabbitAutonomy;
  action: string;
  /** Amount for spend classes, in micro-USD. */
  amountMicroUsd?: number;
  overrides: RabbitActionOverrides;
  /** The owner's approval rules (34.13): a ceiling; only ask or deny tighten. */
  ownerRules: Partial<Record<string, "ask" | "deny">>;
  /** Org policy denies (WS-11). */
  orgDenies: readonly string[];
}

/** Server-enforced effective rule: org deny > owner rule > override > level default (FR-16). */
export function resolveActionRule(input: ResolveActionRuleInput): RabbitActionRule {
  const key = classKey(input.action);
  if (input.orgDenies.includes(input.action) || input.orgDenies.includes(key)) return "deny";
  const owner = input.ownerRules[input.action] ?? input.ownerRules[key];
  if (owner) return owner;
  const override = input.overrides[input.action] ?? input.overrides[key];
  if (override) {
    // A threshold applies the rule above that amount; with no amount known, a restrictive rule still applies.
    if (override.thresholdMicroUsd === undefined) return override.rule;
    if (input.amountMicroUsd === undefined ? override.rule !== "allow" : input.amountMicroUsd > override.thresholdMicroUsd) return override.rule;
  }
  return levelDefault(input.level, key);
}

/**
 * R.10 "Grant and continue": the classes a standing Allow may answer in place of the owner's approval of each call,
 * with the words the card shows for them. Every other class keeps its per-call approval whatever the rule says:
 * the risky classes (messages to people outside, money, saved passwords, main) are never granted in one click.
 */
const STANDING_GRANT_COPY: Readonly<Record<string, string>> = {
  push_code: "pushing code",
  post_github_comment: "commenting on GitHub",
  send_message: "sending messages",
};
export const RABBIT_STANDING_GRANT_CLASSES: readonly string[] = Object.keys(STANDING_GRANT_COPY);

export function isStandingGrantClass(action: string): boolean {
  return Object.hasOwn(STANDING_GRANT_COPY, action);
}

/**
 * The card's grant line, from allowlisted words and the rabbit's name only: "Allow pushing code for Medic only".
 * With no class to grant it names the single step: "Allow this one step for Medic".
 */
export function rabbitGrantLabel(input: { name: string; actionClasses: readonly string[] }): string {
  const name = input.name.replace(/\s+/g, " ").trim().slice(0, 60) || "this rabbit";
  const words = input.actionClasses.filter(isStandingGrantClass).map((action) => STANDING_GRANT_COPY[action]!);
  if (words.length === 0) return `Allow this one step for ${name}`;
  const list = words.length === 1 ? words[0]! : `${words.slice(0, -1).join(", ")} and ${words.at(-1)!}`;
  return `Allow ${list} for ${name} only`;
}

export const RabbitAutonomyRequestSchema = z.object({
  baseRevision: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
  autonomy: RabbitAutonomySchema,
  overrides: RabbitActionOverridesSchema.optional(),
}).strict();
