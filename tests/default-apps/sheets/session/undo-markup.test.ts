import { describe, expect, it } from "vitest";
import { openXlsx } from "../../../../home/apps/_shared/office-engine/index";
import { type SheetSession, openSheetSession } from "../../../../home/apps/sheets/src/session";
import { buildXlsx } from "../../../office/xlsx/workbook/helpers";
import { harness } from "./fakes";

const RICH = '<c r="A1" t="inlineStr" cm="1"><is><r><rPr><b/></rPr><t>Bold</t></r><r><t xml:space="preserve"> text</t></r></is></c>';
const SHARED_RICH = '<c r="B1" t="inlineStr" vm="2"><is><r><rPr><i/></rPr><t>Ital</t></r><r><t>ic</t></r></is></c>';
const PHONETIC = '<c r="C1" ph="1"><v>4</v></c>';

async function openRich(): Promise<{ session: SheetSession; sheet: string; saved: () => Promise<string> }> {
  const h = harness();
  h.files.put(
    "Rich.xlsx",
    await buildXlsx({
      sheets: [{ name: "S", rows: `<row r="1">${RICH}<c r="B1" t="s" vm="2"><v>0</v></c>${PHONETIC}</row>` }],
      sharedStrings: "<si><r><rPr><i/></rPr><t>Ital</t></r><r><t>ic</t></r></si>",
    }),
  );
  const session = await openSheetSession(h.deps, "Rich.xlsx");
  const saved = async (): Promise<string> => {
    expect(await session.save()).toMatchObject({ status: "saved" });
    const reopened = await openXlsx(h.files.bytes("Rich.xlsx"));
    const xml = await reopened.package.getPartText("/xl/worksheets/sheet1.xml");
    return /<row r="1".*?<\/row>/.exec(xml)?.[0] ?? "";
  };
  return { session, sheet: session.getState().activeSheetId, saved };
}

// Outcome: undoing an edit of a cell with rich text or cell metadata gives the cell back exactly,
// also in the saved file. Fault: the undo record kept only value, formula and style, so undo
// brought the words back as plain text and dropped the cell metadata for good.
describe("undo of cells with rich text and metadata", () => {
  it("puts back the runs and metadata of typed-over and cleared cells, and saves them", async () => {
    const { session, sheet, saved } = await openRich();
    expect(session.setCellInput(sheet, { row: 0, col: 0 }, "plain")).toEqual({ ok: true });
    expect(session.clear(sheet, [{ start: { row: 0, col: 1 }, end: { row: 0, col: 2 } }])).toEqual({ ok: true });

    expect(session.undo()).toEqual({ ok: true });
    expect(session.undo()).toEqual({ ok: true });
    expect(session.cell(sheet, 0, 0).value).toBe("Bold text");

    const row = await saved();
    expect(row).toContain(RICH);
    expect(row).toContain(SHARED_RICH);
    expect(row).toContain(PHONETIC);
  });

  it("redoes the edit exactly after undo restored the markup", async () => {
    const { session, sheet, saved } = await openRich();
    session.setCellInput(sheet, { row: 0, col: 0 }, "plain");
    session.undo();
    expect(session.redo()).toEqual({ ok: true });
    expect(session.cell(sheet, 0, 0).value).toBe("plain");

    const row = await saved();
    expect(row).not.toContain("cm=");
    expect(row).not.toContain("<b/>");

    // And back once more after the save.
    session.undo();
    expect(await saved()).toContain(RICH);
  });

  it("keeps the markup of a cell whose style alone changed, through undo and redo", async () => {
    const { session, sheet, saved } = await openRich();
    session.setStyle(sheet, [{ start: { row: 0, col: 0 }, end: { row: 0, col: 0 } }], { font: { italic: true } });
    session.undo();
    expect(await saved()).toContain(RICH);
    session.redo();
    const row = await saved();
    expect(row).toContain("<rPr><b/></rPr><t>Bold</t>");
    expect(row).toContain('cm="1"');
  });
});
