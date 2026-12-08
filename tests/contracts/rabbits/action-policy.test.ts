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
