import { describe, expect, it } from "vitest";
import { createXlsx, parseA1 } from "../../../../home/apps/_shared/office-engine/index";
import { ASK_PRECEDENTS_MAX, cellAskContext, headerLabels } from "../../../../home/apps/sheets/src/agent/ask-context";

function model() {
  const workbook = createXlsx();
  const sheet = workbook.listSheets()[0]!.id;
  workbook.renameSheet(sheet, "Model");
  workbook.setCell(sheet, parseA1("A1"), "Region");
  workbook.setCell(sheet, parseA1("B1"), "Revenue");
  workbook.setCell(sheet, parseA1("A3"), "North");
  return { workbook, sheet };
}

describe("Sheets Ask about this context (ASK-2)", () => {
  // Fault: the context loses the formula, the value or the header labels the owner sees.
  it("names the cell, its value, its formula and its header labels", () => {
    const { workbook, sheet } = model();
    workbook.setCell(sheet, parseA1("C3"), 10);
    workbook.setCell(sheet, parseA1("D3"), 20);
    workbook.setFormula(sheet, parseA1("B3"), "C3+D3");
    workbook.recalc?.();
    const context = cellAskContext(workbook, sheet, parseA1("B3"));
    expect(context.anchor).toBe("B3");
    expect(context.text).toContain("Model!B3");
    expect(context.text).toContain("Formula: =C3+D3");
    expect(context.text).toContain("Column header: Revenue");
    expect(context.text).toContain("Row label: North");
    expect(context.precedentCount).toBe(2);
    expect(headerLabels(workbook, sheet, parseA1("B3"))).toEqual({ column: "Revenue", row: "North" });
  });

  // Fault: a formula over a large range floods the prompt with every precedent.
  it("cuts the precedents at 50 with 'and N more'", () => {
    const { workbook, sheet } = model();
    for (let row = 10; row < 80; row++) workbook.setCell(sheet, { row, col: 4 }, row);
    workbook.setFormula(sheet, parseA1("B3"), "SUM(E11:E80)");
    const context = cellAskContext(workbook, sheet, parseA1("B3"));
    const listed = context.text.split("\n").filter((line) => line.startsWith("- "));
    // The trace walk keeps up to 60 cells of a range (limits.ts), so more than 50 reach the cut.
    expect(context.precedentCount).toBeGreaterThan(ASK_PRECEDENTS_MAX);
    expect(listed).toHaveLength(ASK_PRECEDENTS_MAX);
    expect(context.text).toContain(`and ${context.precedentCount - ASK_PRECEDENTS_MAX} more`);
  });

  // Fault: a typed-in value is described as a formula, or gets invented precedents.
  it("describes a typed-in value without precedents", () => {
    const { workbook, sheet } = model();
    workbook.setCell(sheet, parseA1("B3"), 1200);
    const context = cellAskContext(workbook, sheet, parseA1("B3"));
    expect(context.text).toContain("It is a typed-in value.");
    expect(context.precedentCount).toBe(0);
  });
});
