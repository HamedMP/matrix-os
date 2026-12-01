/**
 * Blank and text cells in the range that the *IFS functions aggregate.
 *
 * Outcome protected: MINIFS and MAXIFS give what Excel gives when a matching
 * cell of the min or max range is blank: Excel counts it as 0, so the minimum
 * of a blank and 5 is 0 and the maximum of a blank and -5 is 0. Text there is
 * ignored. SUMIFS, AVERAGEIFS and COUNTIFS keep their own rules: a blank adds
 * nothing to a sum and is left out of an average. Fault detected: every
 * reducer skipped matching blanks, so MINIFS gave 5 and MAXIFS gave -5.
 */

import { describe, expect, it } from "vitest";
import type { CellValue } from "../../../../../packages/office/src/api/xlsx.js";
import { createXlsx, parseA1 } from "../../../../../packages/office/src/xlsx/index.js";

/**
 * - A1 blank, A2 5          (blank and a positive number)
 * - B1:B2 "x", B3 "y"       (the criteria range)
 * - C1 blank, C2 -5, C3 -7  (blank and negative numbers)
 * - D1 "text", D2 -5        (text and a negative number)
 */
function evaluate(formula: string): CellValue {
  const workbook = createXlsx({ sheetNames: ["Data"] });
  const sheet = workbook.listSheets()[0]!.id;
  workbook.setRange(sheet, parseA1("A2"), [[5]]);
  workbook.setRange(sheet, parseA1("B1"), [["x"], ["x"], ["y"]]);
  workbook.setRange(sheet, parseA1("C2"), [[-5], [-7]]);
  workbook.setRange(sheet, parseA1("D1"), [["text"], [-5]]);
  workbook.setFormula(sheet, parseA1("H1"), formula);
  workbook.recalc();
  return workbook.getCell(sheet, parseA1("H1")).value;
}

const DIV0 = { kind: "error", code: "#DIV/0!" };

describe("blank and text cells in the aggregated range of the *IFS functions", () => {
  it.each<[string, CellValue]>([
    // MINIFS and MAXIFS count a matching blank as 0.
    ['MINIFS(A1:A2,B1:B2,"x")', 0],
    ['MAXIFS(C1:C2,B1:B2,"x")', 0],
    ['MAXIFS(A1:A2,B1:B2,"x")', 5],
    ['MINIFS(C1:C2,B1:B2,"x")', -5],
    // A blank whose row does not match is not counted.
    ['MAXIFS(C2:C3,B2:B3,"<>q")', -5],
    ['MAXIFS(C1:C3,B1:B3,"y")', -7],
    // Matching blanks beyond the cells the sheet uses count too.
    ['MAXIFS(C1:C10,B1:B10,"<>x")', 0],
    ['MAXIFS(C2:C3,B2:B3,"<>x")', -7],
    // Text is ignored.
    ['MAXIFS(D1:D2,B1:B2,"x")', -5],
    ['MINIFS(D1:D1,B1:B1,"x")', 0],
    // SUMIFS: a blank adds nothing.
    ['SUMIFS(A1:A2,B1:B2,"x")', 5],
    ['SUMIFS(C1:C10,B1:B10,"<>x")', -7],
    // AVERAGEIFS: blanks and text are left out of the average.
    ['AVERAGEIFS(A1:A2,B1:B2,"x")', 5],
    ['AVERAGEIFS(D1:D2,B1:B2,"x")', -5],
    ['AVERAGEIFS(C1:C10,B1:B10,"<>x")', -7],
    ['AVERAGEIFS(A1:A1,B1:B1,"x")', DIV0],
    // COUNTIFS counts positions, blank or not.
    ['COUNTIFS(B1:B2,"x")', 2],
    ['COUNTIFS(B1:B2,"x",A1:A2,"")', 1],
    ['COUNTIFS(B1:B10,"<>x",C1:C10,"")', 7],
  ])("%s -> %j", (formula, expected) => {
    expect(evaluate(formula)).toEqual(expected);
  });
});
