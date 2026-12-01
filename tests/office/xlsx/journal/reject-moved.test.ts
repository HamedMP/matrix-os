/**
 * Rejecting a proposed deletion after rows or columns moved on another sheet.
 *
 * Outcome protected: a formula on another sheet that the deletion broke comes
 * back where it is now, even when rows or columns were inserted or deleted on
 * its sheet after the proposal. Fault detected: the journal kept each broken
 * formula at the cell it had when the deletion was proposed, so after a row
 * was inserted above it the rejection looked at an empty cell, skipped it and
 * reported success while the moved cell stayed `#REF!`. The same held for the
 * links, formats and validations of other sheets.
 */

import { describe, expect, it } from "vitest";
import type { Workbook } from "../../../../packages/office/src/api/xlsx.js";
import { createXlsx, openXlsx } from "../../../../packages/office/src/xlsx/index.js";
import { buildXlsx } from "../workbook/helpers.js";
import { AGENT, a1, at, changes, sheetId } from "./helpers.js";

/** S!A1 holds 7; T!B1 reads it. Row 1 of S is proposed for deletion, which turns T!B1 into #REF!. */
function proposedDeletion(): Workbook {
  const workbook = createXlsx({ sheetNames: ["S", "T"] });
  const [s, t] = workbook.listSheets().map((info) => info.id) as [string, string];
  workbook.setCell(s, a1("A1"), 7);
  workbook.setFormula(t, a1("B1"), "S!A1");
  workbook.recalc();
  workbook.beginProposal(AGENT);
  workbook.deleteRows(s, 0, 1);
  workbook.endProposal();
  return workbook;
}

async function reopened(workbook: Workbook): Promise<Workbook> {
  return openXlsx(await workbook.save());
}

describe("rejecting a deletion whose broken formulas moved since", () => {
  it("puts the formula back where a row inserted above moved it", async () => {
    for (const session of ["same", "saved"] as const) {
      let workbook = proposedDeletion();
      if (session === "saved") workbook = await reopened(workbook);
      workbook.insertRows(sheetId(workbook, "T"), 0, 1);
      expect(at(workbook, "T", "B2").formula).toContain("#REF!");
      if (session === "saved") workbook = await reopened(workbook);
      const result = workbook.rejectChanges("all");
      expect(result.stale).toEqual([]);
      expect(at(workbook, "T", "B2").formula).toBe("S!A1");
      expect(at(workbook, "T", "B2").value).toBe(7);
      expect(at(workbook, "T", "B1").formula).toBeNull();
      expect(changes(workbook)).toEqual([]);
    }
  });

  it("puts the formula back where a column inserted to its left moved it", async () => {
    for (const session of ["same", "saved"] as const) {
      let workbook = proposedDeletion();
      if (session === "saved") workbook = await reopened(workbook);
      workbook.insertColumns(sheetId(workbook, "T"), 0, 2);
      if (session === "saved") workbook = await reopened(workbook);
      expect(workbook.rejectChanges("all").stale).toEqual([]);
      expect(at(workbook, "T", "D1").formula).toBe("S!A1");
      expect(at(workbook, "T", "D1").value).toBe(7);
    }
  });

  it("follows a row deleted above and a row inserted below without moving", async () => {
    const workbook = createXlsx({ sheetNames: ["S", "T"] });
    const [s, t] = workbook.listSheets().map((info) => info.id) as [string, string];
    workbook.setCell(s, a1("A1"), 7);
    workbook.setFormula(t, a1("B3"), "S!A1");
    workbook.beginProposal(AGENT);
    workbook.deleteRows(s, 0, 1);
    workbook.endProposal();
    workbook.deleteRows(t, 0, 1);
    workbook.insertRows(t, 5, 1);
    const later = await reopened(workbook);
    expect(later.rejectChanges("all").stale).toEqual([]);
    expect(at(later, "T", "B2").formula).toBe("S!A1");
  });

  it("reports the deletion instead of succeeding when the broken formula's cell was deleted", async () => {
    for (const session of ["same", "saved"] as const) {
      let workbook = proposedDeletion();
      const id = changes(workbook)[0]!.id;
      workbook.deleteRows(sheetId(workbook, "T"), 0, 1);
      if (session === "saved") workbook = await reopened(workbook);
      expect(changes(workbook).map((change) => change.stale)).toEqual([true]);
      const result = workbook.rejectChanges("all");
      expect(result.resolvedIds).toEqual([]);
      expect(result.stale).toEqual([id]);
      expect(changes(workbook).map((change) => change.id)).toEqual([id]);
    }
  });
});

const ORDERS_FEATURES =
  '<conditionalFormatting sqref="A1:A3"><cfRule type="expression" priority="1"><formula>A1&gt;Lists!$A$1</formula></cfRule></conditionalFormatting>' +
  '<dataValidations count="1"><dataValidation type="list" sqref="B1:B3"><formula1>Lists!$A$1:$A$3</formula1></dataValidation></dataValidations>' +
  '<hyperlinks><hyperlink ref="C1" location="Lists!A1"/><hyperlink ref="C2" location="Lists!B2"/></hyperlinks>';
const LISTS = '<row r="1"><c r="A1"><v>1</v></c></row><row r="2"><c r="A2"><v>2</v></c></row><row r="3"><c r="A3"><v>3</v></c></row>';

function linkedBook(): Promise<Uint8Array> {
  return buildXlsx({
    sheets: [
      { name: "Orders", rows: '<row r="1"><c r="A1"><v>5</v></c></row>', after: ORDERS_FEATURES },
      { name: "Lists", rows: LISTS },
    ],
  });
}

async function ordersFeatures(workbook: Workbook): Promise<string> {
  const sheet = await (await reopened(workbook)).package.getPartText("/xl/worksheets/sheet1.xml");
  return /<conditionalFormatting.*<\/hyperlinks>/.exec(sheet)?.[0] ?? "";
}

describe("rejecting a deletion whose broken links and formats moved since", () => {
  it("puts them back where rows inserted on their sheet moved them", async () => {
    // What the features look like after the same insertion with no deletion proposed.
    const plain = await openXlsx(await linkedBook());
    plain.insertRows(sheetId(plain, "Orders"), 0, 1);
    const expected = await ordersFeatures(plain);
    expect(expected).toContain('<hyperlink ref="C2" location="Lists!A1"/>');
    for (const session of ["same", "saved"] as const) {
      let workbook = await openXlsx(await linkedBook());
      workbook.beginProposal(AGENT);
      workbook.deleteRows(sheetId(workbook, "Lists"), 0, 1);
      workbook.endProposal();
      if (session === "saved") workbook = await reopened(workbook);
      workbook.insertRows(sheetId(workbook, "Orders"), 0, 1);
      expect(await ordersFeatures(workbook)).toContain("#REF!");
      if (session === "saved") workbook = await reopened(workbook);
      expect(workbook.rejectChanges("all").stale).toEqual([]);
      expect(await ordersFeatures(workbook)).toBe(expected);
    }
  });

  it("reports the deletion when a link it broke was deleted with its cell", async () => {
    const workbook = await openXlsx(await linkedBook());
    workbook.beginProposal(AGENT);
    workbook.deleteRows(sheetId(workbook, "Lists"), 0, 1);
    workbook.endProposal();
    const id = changes(workbook)[0]!.id;
    // Column C holds the links: the one to Lists!A1 goes with it.
    workbook.deleteColumns(sheetId(workbook, "Orders"), 2, 1);
    const later = await reopened(workbook);
    expect(changes(later).map((change) => change.stale)).toEqual([true]);
    expect(later.rejectChanges("all").stale).toEqual([id]);
    // Accepting it still works.
    expect(later.acceptChanges([id]).resolvedIds).toEqual([id]);
    expect(changes(later)).toEqual([]);
  });
});
