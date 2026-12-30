// Spec 2797 → Component registry → DataShape. Fault caught: a binding whose
// data cannot feed the block reaching storage; the validator must name the rule.
import { describe, expect, it } from "vitest";
import { checkBinding, inferExpressionShape, parseShape, shapeAccepts } from "@matrix-os/contracts/blackboard";

const spendShape = parseShape("rows<{id: string, date: date, merchant: string, category: string, amount: number}>");
const sources = { spend: spendShape };

describe("data shapes", () => {
  it("parses the shape language", () => {
    expect(parseShape("number")).toEqual({ kind: "number" });
    expect(parseShape("rows<any>")).toEqual({ kind: "rows", of: { kind: "any" } });
    expect(parseShape("series<number>")).toEqual({ kind: "series", of: { kind: "number" } });
    expect(parseShape("stream<message>")).toEqual({ kind: "stream", of: "message" });
    expect(() => parseShape("rows<{date: nope}>")).toThrow();
  });

  it("accepts rows that carry every required field and refuses scalars", () => {
    const lineRows = parseShape("rows<{date: date, value: number}>");
    expect(shapeAccepts(lineRows, parseShape("rows<{date: date, value: number, extra: string}>"))).toBe(true);
    expect(shapeAccepts(lineRows, parseShape("rows<{date: date}>"))).toBe(false);
    expect(shapeAccepts(lineRows, parseShape("number"))).toBe(false);
    expect(shapeAccepts(parseShape("rows<any>"), spendShape)).toBe(true);
  });

  it("infers what an expression produces", () => {
    expect(inferExpressionShape("spend | sum:amount", sources)).toEqual({ kind: "number" });
    expect(inferExpressionShape("spend | bucket:day,date | sum:amount", sources)).toEqual(
      parseShape("rows<{date: date, value: number}>"),
    );
    expect(inferExpressionShape("spend | pick:merchant", sources)).toEqual({ kind: "series", of: { kind: "string" } });
    expect(inferExpressionShape("spend | sum:amount | currency:EUR", sources)).toEqual({ kind: "string" });
    expect(inferExpressionShape("state.month", sources)).toEqual({ kind: "any" });
  });
});

describe("binding check", () => {
  const lineRows = parseShape("rows<{date: date, value: number}>");

  it("lets a daily series bind to a line chart's rows", () => {
    expect(checkBinding({ nodeId: "n_line", prop: "rows", expression: "spend | bucket:day,date | sum:amount", accepts: lineRows, sources })).toBeNull();
  });

  it("refuses a number bound to a line chart's rows and names the rule", () => {
    expect(checkBinding({ nodeId: "n_line", prop: "rows", expression: "spend | sum:amount", accepts: lineRows, sources })).toEqual({
      nodeId: "n_line",
      rule: "binding-shape",
      message: "rows expects rows<{date: date, value: number}> but the binding gives number",
    });
  });

  it("refuses an expression that does not parse", () => {
    expect(checkBinding({ nodeId: "n_x", prop: "value", expression: "spend |", accepts: { kind: "number" }, sources })?.rule).toBe("expression");
  });
});
