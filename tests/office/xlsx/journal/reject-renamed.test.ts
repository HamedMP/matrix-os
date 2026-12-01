/**
 * Rejecting a proposed deletion after the sheet it deleted from was renamed.
 *
 * Outcome protected: an owner who renames a sheet and then says no to a
 * deletion on it gets back formulas, defined names and other sheets' links
 * that name the sheet by its new name. Fault detected: the formulas and names
 * the deletion kept to put back were not rewritten by the rename, so `T!B1`
 * came back as `S!A1`, a sheet that no longer exists, and the defined name
 * stayed `#REF!`, while the result reported nothing stale.
 */

import { describe, expect, it } from "vitest";
import type { Workbook } from "../../../../packages/office/src/api/xlsx.js";
import { openXlsx } from "../../../../packages/office/src/xlsx/index.js";
import { buildXlsx } from "../workbook/helpers.js";
import { AGENT, at, changes, sheetId } from "./helpers.js";

function book(): Promise<Uint8Array> {
  return buildXlsx({
    sheets: [
      { name: "S", rows: '<row r="1"><c r="A1"><v>7</v></c></row><row r="2"><c r="A2"><v>8</v></c></row>' },
      {
        name: "T",
        rows: '<row r="1"><c r="B1"><f>S!A1</f><v>7</v></c></row>',
        after: '<hyperlinks><hyperlink ref="C1" location="S!A1"/></hyperlinks>',
      },
    ],
  });
}

async function tLinks(workbook: Workbook): Promise<string> {
  const sheet = await (await openXlsx(await workbook.save())).package.getPartText("/xl/worksheets/sheet2.xml");
  return /<hyperlinks>.*<\/hyperlinks>/.exec(sheet)?.[0] ?? "";
}

async function proposeDeletion(): Promise<Workbook> {
  const workbook = await openXlsx(await book());
  workbook.setDefinedName({ name: "First", scope: null, refersTo: "S!$A$1" });
  workbook.beginProposal(AGENT);
  workbook.deleteRows(sheetId(workbook, "S"), 0, 1);
  workbook.endProposal();
  expect(at(workbook, "T", "B1").formula).toBe("#REF!");
  return workbook;
}

async function expectRestored(workbook: Workbook): Promise<void> {
  expect(workbook.rejectChanges("all").stale).toEqual([]);
  workbook.recalc();
  expect(at(workbook, "T", "B1")).toMatchObject({ formula: "Renamed!A1", value: 7 });
  expect(workbook.listDefinedNames().find((name) => name.name === "First")?.refersTo).toBe("Renamed!$A$1");
  expect(await tLinks(workbook)).toBe('<hyperlinks><hyperlink ref="C1" location="Renamed!A1"/></hyperlinks>');
  expect(changes(workbook)).toEqual([]);
}

describe("rejecting a deletion after its sheet was renamed", () => {
  it("restores formulas, names and links under the new name", async () => {
    const workbook = await proposeDeletion();
    workbook.renameSheet(sheetId(workbook, "S"), "Renamed");
    await expectRestored(workbook);
  });

  it("renamed after the file was saved and opened again", async () => {
    const first = await proposeDeletion();
    const second = await openXlsx(await first.save());
    second.renameSheet(sheetId(second, "S"), "Renamed");
    await expectRestored(second);
  });

  it("renamed before the file was saved, rejected after it was opened again", async () => {
    const first = await proposeDeletion();
    first.renameSheet(sheetId(first, "S"), "Renamed");
    await expectRestored(await openXlsx(await first.save()));
  });
});
