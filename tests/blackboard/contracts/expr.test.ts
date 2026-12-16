// Spec 2797 → Expressions. Faults caught: a binding that runs unbounded work,
// a bad path that throws instead of drawing the empty state, and pipes that
// disagree between gateway and shell (both use this one evaluator).
import { describe, expect, it } from "vitest";
import {
  BLACKBOARD_LIMITS,
  evaluateExpression,
  parseExpression,
  renderTemplate,
  type ExpressionScope,
} from "@matrix-os/contracts/blackboard";

const spend = [
  { id: "e1", date: "2026-12-01T10:00:00Z", merchant: "Cafe", category: "Food", amount: 4 },
  { id: "e2", date: "2026-12-01T18:00:00Z", merchant: "Shop", category: "Home", amount: 20 },
  { id: "e3", date: "2026-12-03T09:00:00Z", merchant: "Cafe", category: "Food", amount: 6 },
];

const scope: ExpressionScope = {
  data: { spend, state: { month: "2026-12" }, row: spend[1], count: 1 },
  locale: "en-US",
  timeZone: "UTC",
  now: Date.parse("2026-12-03T12:00:00Z"),
};

const run = (source: string, overrides: Partial<ExpressionScope> = {}) =>
  evaluateExpression(source, { ...scope, ...overrides });

describe("expression parser", () => {
  it("parses a path and pipes", () => {
    expect(parseExpression("spend | filter:category=Food | sum:amount")).toEqual({
      ok: true,
      expression: {
        path: ["spend"],
        pipes: [
          { name: "filter", args: ["category=Food"] },
          { name: "sum", args: ["amount"] },
        ],
      },
    });
  });

  it("refuses function-call syntax, unknown pipes and over-long input", () => {
    expect(parseExpression("spend.map(x => x)").ok).toBe(false);
    expect(parseExpression("spend | eval:1").ok).toBe(false);
    expect(parseExpression(`spend${" | count".repeat(200)}`).ok).toBe(false);
  });
});

describe("expression evaluation", () => {
  it("reads paths", () => {
    expect(run("state.month")).toBe("2026-12");
    expect(run("row.merchant")).toBe("Shop");
  });

  it("aggregates rows", () => {
    expect(run("spend | count")).toBe(3);
    expect(run("spend | sum:amount")).toBe(30);
    expect(run("spend | avg:amount")).toBe(10);
    expect(run("spend | min:amount")).toBe(4);
    expect(run("spend | max:amount")).toBe(20);
  });

  it("filters, sorts, limits and picks", () => {
    expect(run("spend | filter:category=Food | sum:amount")).toBe(10);
    expect(run("spend | sort:-amount | first | pick:merchant")).toBe("Shop");
    expect(run("spend | sort:amount | last | pick:amount")).toBe(20);
    expect(run("spend | limit:2 | count")).toBe(2);
    expect(run("spend | pick:merchant")).toEqual(["Cafe", "Shop", "Cafe"]);
  });

  it("buckets rows by day into a series the charts can read", () => {
    expect(run("spend | bucket:day,date | sum:amount")).toEqual([
      { date: "2026-12-01", value: 24 },
      { date: "2026-12-03", value: 6 },
    ]);
  });

  it("formats values", () => {
    expect(run("spend | sum:amount | currency:EUR")).toBe("€30.00");
    expect(run("spend | avg:amount | number:1")).toBe("10.0");
    expect(run("state.missing | default:none")).toBe("none");
    expect(run("row.date | date:MMM d")).toBe("Dec 1");
    expect(run("row.date | ago")).toBe("2 days ago");
    expect(run("count | plural:item,items")).toBe("1 item");
    expect(run("spend | count | plural:item,items")).toBe("3 items");
  });

  it("formats a ratio as a percentage", () => {
    expect(run("ratio | percent", { data: { ratio: 0.25 } })).toBe("25%");
  });

  it("returns null for a bad path instead of throwing", () => {
    expect(run("nothing.here")).toBeNull();
    expect(run("spend | sum:missing")).toBe(0);
    expect(run("row.merchant | sum:amount")).toBeNull();
  });

  it("returns null when the expression passes the step budget", () => {
    const long = `spend${" | limit:3".repeat(BLACKBOARD_LIMITS.exprMaxSteps)}`;
    expect(run(long)).toBeNull();
    const withinBudget = `spend${" | limit:3".repeat(BLACKBOARD_LIMITS.exprMaxSteps - 2)} | count`;
    expect(run(withinBudget)).toBe(3);
  });

  it("stays inside the real time budget for a typical aggregate over 1,000 rows", () => {
    const rows = Array.from({ length: 1_000 }, (_, index) => ({ amount: index }));
    for (let run = 0; run < 1_000; run += 1) {
      expect(evaluateExpression("rows | sum:amount", { ...scope, data: { rows } })).toBe(499_500);
    }
  });

  it("returns null when evaluation passes the time budget", () => {
    let tick = 0;
    const clock = () => {
      tick += 20;
      return tick;
    };
    expect(run("spend | sort:-amount | limit:2 | count", { clock })).toBeNull();
  });

  it("keeps a block's data through short pauses such as garbage collection", () => {
    let tick = 0;
    const clock = () => {
      tick += 10;
      return tick;
    };
    expect(run("spend | sort:-amount | limit:2 | count", { clock })).toBe(2);
  });

  it("refuses to read more rows than the transform cap", () => {
    const rows = Array.from({ length: BLACKBOARD_LIMITS.maxTransformRows + 1 }, (_, index) => ({ amount: index }));
    expect(run("rows | count", { data: { rows } })).toBeNull();
  });

  it("does not reach object prototype members", () => {
    expect(run("spend.constructor")).toBeNull();
    expect(run("row.__proto__")).toBeNull();
  });
});

describe("templates", () => {
  it("fills each slot and leaves an empty string for null", () => {
    expect(renderTemplate("{{ row.merchant }} · {{ row.amount | currency:EUR }}", scope)).toBe("Shop · €20.00");
    expect(renderTemplate("Hi {{ nothing }}!", scope)).toBe("Hi !");
  });

  it("refuses too many slots", () => {
    const template = Array.from({ length: BLACKBOARD_LIMITS.maxTemplateSlots + 1 }, () => "{{ count }}").join("");
    expect(renderTemplate(template, scope)).toBeNull();
  });
});
