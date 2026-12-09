import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  RABBIT_ACTION_CLASSES, RabbitActionClassSchema, RabbitActionOverridesSchema, levelDefault, resolveActionRule, type ResolveActionRuleInput,
} from "../../../packages/contracts/src/rabbits/index.js";

const base: ResolveActionRuleInput = { level: "act_report", action: "merge_pr", overrides: {}, ownerRules: {}, orgDenies: [] };
const levels = ["ask_all", "ask_risky", "act_report", "full"] as const;

describe("resolveActionRule (FR-16)", () => {
  it("has the level defaults for every action class", () => {
    expect(Object.fromEntries(levels.map((level) => [level, RABBIT_ACTION_CLASSES.filter((action) => levelDefault(level, action) === "ask")]))).toEqual({
      ask_all: [...RABBIT_ACTION_CLASSES],
      ask_risky: ["merge_pr", "push_main", "spend_over_daily", "spend_money", "message_external", "use_saved_passwords"],
      act_report: ["push_main", "spend_money", "use_saved_passwords"],
      full: [],
    });
  });

  it("act_report with merge: ask asks before merging (R.11)", () => {
    expect(resolveActionRule(base)).toBe("allow");
    expect(resolveActionRule({ ...base, overrides: { merge_pr: { rule: "ask" } } })).toBe("ask");
  });

  it("applies org deny > owner rule > override > level default", () => {
    fc.assert(fc.property(fc.constantFrom(...levels), fc.constantFrom(...RABBIT_ACTION_CLASSES),
      fc.option(fc.constantFrom("allow", "ask", "deny") as fc.Arbitrary<"allow" | "ask" | "deny">, { nil: undefined }),
      fc.option(fc.constantFrom("ask", "deny") as fc.Arbitrary<"ask" | "deny">, { nil: undefined }), fc.boolean(),
      (level, action, override, owner, orgDeny) => {
        const rule = resolveActionRule({ level, action, overrides: override ? { [action]: { rule: override } } : {},
          ownerRules: owner ? { [action]: owner } : {}, orgDenies: orgDeny ? [action] : [] });
        expect(rule).toBe(orgDeny ? "deny" : owner ?? override ?? levelDefault(level, action));
      }));
  });

  it("uses spend thresholds: below the amount the level default holds", () => {
    const overrides = { spend_over_daily: { rule: "ask" as const, thresholdMicroUsd: 5_000_000 } };
    expect(resolveActionRule({ ...base, level: "full", action: "spend_over_daily", overrides, amountMicroUsd: 4_000_000 })).toBe("allow");
    expect(resolveActionRule({ ...base, level: "full", action: "spend_over_daily", overrides, amountMicroUsd: 6_000_000 })).toBe("ask");
  });

  it("only accepts relative edit_path globs and known classes", () => {
    expect(RabbitActionClassSchema.safeParse("edit_path:src/**/*.ts").success).toBe(true);
    for (const bad of ["edit_path:/etc/passwd", "edit_path:../secrets", "edit_path:a/../../b", "delete_everything"]) {
      expect(RabbitActionClassSchema.safeParse(bad).success, bad).toBe(false);
    }
    expect(RabbitActionOverridesSchema.safeParse({ "edit_path:docs/**": { rule: "allow" } }).success).toBe(true);
    expect(RabbitActionOverridesSchema.safeParse({ nuke: { rule: "allow" } }).success).toBe(false);
  });
});

describe("override thresholds (round 2)", () => {
  it("refuses a threshold on a non-spend rule, and applies a restrictive spend rule when the amount is unknown", async () => {
    const { RabbitActionOverridesSchema, resolveActionRule } = await import("../../../packages/contracts/src/rabbits/index.js");
    expect(RabbitActionOverridesSchema.safeParse({ "edit_path:secrets/**": { rule: "deny", thresholdMicroUsd: 0 } }).success).toBe(false);
    expect(RabbitActionOverridesSchema.safeParse({ spend_money: { rule: "deny", thresholdMicroUsd: 1_000_000 } }).success).toBe(true);
    const base = { level: "full" as const, ownerRules: {}, orgDenies: [] };
    expect(resolveActionRule({ ...base, action: "spend_money", overrides: { spend_money: { rule: "deny", thresholdMicroUsd: 1_000_000 } } })).toBe("deny");
    expect(resolveActionRule({ ...base, action: "spend_money", amountMicroUsd: 500_000, overrides: { spend_money: { rule: "deny", thresholdMicroUsd: 1_000_000 } } })).toBe("allow");
  });
});

describe("edit_path patterns are validated on save (Codex P0)", () => {
  it("refuses commas outside braces and unbalanced or nested braces", async () => {
    const { RabbitActionClassSchema } = await import("../../../packages/contracts/src/rabbits/index.js");
    for (const ok of ["edit_path:{docs,specs}/**", "edit_path:src/*.ts", "edit_path:notes/{a,b}.md"]) expect(RabbitActionClassSchema.safeParse(ok).success, ok).toBe(true);
    for (const bad of ["edit_path:a,b.md", "edit_path:{docs,specs", "edit_path:docs}", "edit_path:{a,{b,c}}"]) expect(RabbitActionClassSchema.safeParse(bad).success, bad).toBe(false);
  });
});

describe("needs bar keeps blocked work visible", () => {
  it("chooses a blocking meter even when its level is unmeasured", async () => {
    const { rabbitNeedsBar } = await import("../../../packages/contracts/src/rabbits/index.js");
    const meter = (value: number | null, blocking = false) => ({ value, blocking, note: null });
    const bar = rabbitNeedsBar({ budget: meter(null, true), information: meter(100), permissions: meter(80), access: meter(90) } as never);
    expect(bar).toMatchObject({ kind: "budget", blocking: true });
  });
});
