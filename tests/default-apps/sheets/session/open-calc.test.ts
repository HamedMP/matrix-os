import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { createXlsx } from "../../../../home/apps/_shared/office-engine/index";
import { openSheetSession } from "../../../../home/apps/sheets/src/session";
import { harness, settle } from "./fakes";

/**
 * Saves a workbook, then strips every cached formula result (`<v>` after an
 * `<f>`), as files written by tools that leave calculation to the reader do.
 */
async function withoutCachedResults(build: (workbook: ReturnType<typeof createXlsx>, sheet: string) => void): Promise<Uint8Array> {
  const workbook = createXlsx();
  const sheet = workbook.listSheets()[0]!.id;
  build(workbook, sheet);
  workbook.recalc();
  const parts = unzipSync(await workbook.save());
  for (const name of Object.keys(parts)) {
    if (!/^xl\/worksheets\/sheet\d+\.xml$/.test(name)) continue;
    const xml = strFromU8(parts[name]!);
    const stripped = xml.replace(/(<f>[^<]*<\/f>)<v>[^<]*<\/v>/g, "$1");
    expect(stripped).not.toBe(xml);
    parts[name] = strToU8(stripped);
  }
  return zipSync(parts);
}

// Outcome: a workbook whose formulas carry no cached results opens with their values calculated.
// Fault: the session adopts the workbook without calculating, so formula cells show blank.
describe("opening a workbook whose formulas have no cached results", () => {
  it("shows calculated values without marking the file changed or writing it", async () => {
    const h = harness();
    h.files.put(
      "Book.xlsx",
      await withoutCachedResults((workbook, sheet) => {
        workbook.setRange(sheet, { row: 0, col: 0 }, [[1], [2], [3]]);
        workbook.setFormula(sheet, { row: 0, col: 1 }, "SUM(A1:A3)");
        workbook.setFormula(sheet, { row: 1, col: 1 }, "B1*2");
      }),
    );
    const session = await openSheetSession(h.deps, "Book.xlsx");
    const sheet = session.getState().activeSheetId;
    expect(session.cell(sheet, 0, 1).value).toBe(6);
    expect(session.cell(sheet, 1, 1).value).toBe(12);
    expect(session.getState()).toMatchObject({ dirty: false, calcComplete: true, canUndo: false });
    h.timers.fire();
    await settle();
    expect(h.files.writes).toEqual([]);
    session.dispose();
  });

  it("reports values out of date when calculating them on open runs past the budget", async () => {
    const h = harness();
    // More formula cells than one interactive calculation evaluates (the engine's 200 000).
    const rows = 210_000;
    const workbook = createXlsx();
    workbook.setFormula(workbook.listSheets()[0]!.id, { row: 0, col: 0 }, "1+1");
    const parts = unzipSync(await workbook.save());
    const name = Object.keys(parts).find((entry) => /^xl\/worksheets\/sheet\d+\.xml$/.test(entry))!;
    const cells: string[] = [];
    for (let row = 1; row <= rows; row++) cells.push(`<row r="${row}"><c r="A${row}"><f>${row}+1</f></c></row>`);
    parts[name] = strToU8(strFromU8(parts[name]!).replace(/<sheetData>[\s\S]*<\/sheetData>/, `<sheetData>${cells.join("")}</sheetData>`));
    h.files.put("Big.xlsx", zipSync(parts));
    const session = await openSheetSession(h.deps, "Big.xlsx");
    const sheet = session.getState().activeSheetId;
    expect(session.cell(sheet, 0, 0).value).toBe(2);
    expect(session.getState()).toMatchObject({ dirty: false, calcComplete: false });
    h.timers.fire();
    await settle();
    expect(h.files.writes).toEqual([]);
    session.dispose();
  }, 60_000);
});
