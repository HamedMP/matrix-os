/**
 * Rejecting a proposed deletion whose saved cells a later proposal deleted.
 *
 * Outcome protected: when one proposal breaks a formula on another sheet and
 * a second proposal deletes that formula's row, rejecting both brings back
 * the rows and the formula. Fault detected: the journal marked the first
 * proposal as lost as soon as the second deleted the row, so rejecting all
 * restored the formula as `#REF!` and refused to restore the first deletion,
 * even though rejecting the second proposal gives the row back. A plain
 * deletion of a link the first proposal never changed blocked its undo too.
 */

import { describe, expect, it } from "vitest";
import type { Workbook } from "../../../../packages/office/src/api/xlsx.js";
import { createXlsx, openXlsx } from "../../../../packages/office/src/xlsx/index.js";
import { buildXlsx } from "../workbook/helpers.js";
import { AGENT, OWNER, a1, at, changes, sheetId } from "./helpers.js";

const SESSIONS = ["same", "saved"] as const;
type Session = (typeof SESSIONS)[number];

async function step(workbook: Workbook, session: Session): Promise<Workbook> {
  return session === "saved" ? openXlsx(await workbook.save()) : workbook;
}

/**
 * S!A1 holds 7 and T!B1 reads it. The first proposal deletes row 1 of S, which breaks T!B1; the second
 * deletes row 1 of T, which takes T!B1 with it.
 */
function twoDeletions(): { workbook: Workbook; first: string; second: string } {
  const workbook = createXlsx({ sheetNames: ["S", "T"] });
  const [s, t] = workbook.listSheets().map((info) => info.id) as [string, string];
  workbook.setCell(s, a1("A1"), 7);
  workbook.setFormula(t, a1("B1"), "S!A1");
  workbook.recalc();
  workbook.beginProposal(AGENT);
  workbook.deleteRows(s, 0, 1);
  workbook.endProposal();
  workbook.beginProposal(OWNER);
  workbook.deleteRows(t, 0, 1);
  workbook.endProposal();
  const [first, second] = changes(workbook).map((change) => change.id) as [string, string];
  return { workbook, first, second };
}

function expectOriginal(workbook: Workbook): void {
  expect(at(workbook, "S", "A1").value).toBe(7);
  expect(at(workbook, "T", "B1").formula).toBe("S!A1");
  expect(at(workbook, "T", "B1").value).toBe(7);
  expect(changes(workbook)).toEqual([]);
}

describe("rejecting a deletion whose broken formula a later proposal deleted", () => {
  it("restores both deletions and the formula when all are rejected", async () => {
    for (const session of SESSIONS) {
      const { workbook: made } = twoDeletions();
      const workbook = await step(made, session);
      const result = workbook.rejectChanges("all");
      expect(result.stale).toEqual([]);
      expectOriginal(workbook);
    }
  });

  it("holds the first deletion until the later one is rejected", async () => {
    for (const session of SESSIONS) {
      const { workbook: made, first, second } = twoDeletions();
      let workbook = await step(made, session);
      expect(changes(workbook).map((change) => change.stale)).toEqual([true, false]);
      let result = workbook.rejectChanges([first]);
      expect(result.resolvedIds).toEqual([]);
      expect(result.stale).toEqual([first]);
      workbook = await step(workbook, session);
      result = workbook.rejectChanges([second]);
      expect(result.resolvedIds).toEqual([second]);
      workbook = await step(workbook, session);
      expect(changes(workbook).map((change) => [change.id, change.stale])).toEqual([[first, false]]);
      result = workbook.rejectChanges([first]);
      expect(result.resolvedIds).toEqual([first]);
      expectOriginal(workbook);
    }
  });

  it("reports the first deletion once the later one is accepted", async () => {
    for (const session of SESSIONS) {
      const { workbook: made, first, second } = twoDeletions();
      let workbook = await step(made, session);
      expect(workbook.acceptChanges([second]).resolvedIds).toEqual([second]);
      workbook = await step(workbook, session);
      expect(changes(workbook).map((change) => [change.id, change.stale])).toEqual([[first, true]]);
      const result = workbook.rejectChanges("all");
      expect(result.resolvedIds).toEqual([]);
      expect(result.stale).toEqual([first]);
      expect(workbook.acceptChanges([first]).resolvedIds).toEqual([first]);
      expect(changes(workbook)).toEqual([]);
    }
  });
});

const ORDERS_FEATURES =
  '<conditionalFormatting sqref="A1:A3"><cfRule type="expression" priority="1"><formula>A1&gt;Lists!$A$1</formula></cfRule></conditionalFormatting>' +
  '<hyperlinks><hyperlink ref="C1" location="Lists!A1"/><hyperlink ref="D1" location="Orders!A1"/></hyperlinks>';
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
  const sheet = await (await openXlsx(await workbook.save())).package.getPartText("/xl/worksheets/sheet1.xml");
  return /<conditionalFormatting.*<\/hyperlinks>/.exec(sheet)?.[0] ?? "";
}

function proposeListsDeletion(workbook: Workbook): string {
  workbook.beginProposal(AGENT);
  workbook.deleteRows(sheetId(workbook, "Lists"), 0, 1);
  workbook.endProposal();
  return changes(workbook)[0]!.id;
}

describe("rejecting a deletion whose broken links moved since", () => {
  it("is not blocked when a link it did not change is deleted", async () => {
    const plain = await openXlsx(await linkedBook());
    plain.deleteColumns(sheetId(plain, "Orders"), 3, 1);
    const expected = await ordersFeatures(plain);
    expect(expected).toContain('location="Lists!A1"');
    expect(expected).not.toContain("D1");
    for (const session of SESSIONS) {
      let workbook = await openXlsx(await linkedBook());
      proposeListsDeletion(workbook);
      // Column D holds only the link to Orders!A1, which the deletion of Lists row 1 left alone.
      workbook.deleteColumns(sheetId(workbook, "Orders"), 3, 1);
      workbook = await step(workbook, session);
      expect(changes(workbook).map((change) => change.stale)).toEqual([false]);
      expect(workbook.rejectChanges("all").stale).toEqual([]);
      expect(await ordersFeatures(workbook)).toBe(expected);
    }
  });

  it("puts back a broken link a later proposal deleted once both are rejected", async () => {
    const original = await ordersFeatures(await openXlsx(await linkedBook()));
    for (const session of SESSIONS) {
      let workbook = await openXlsx(await linkedBook());
      const first = proposeListsDeletion(workbook);
      workbook.beginProposal(OWNER);
      workbook.deleteColumns(sheetId(workbook, "Orders"), 2, 1);
      workbook.endProposal();
      workbook = await step(workbook, session);
      // The first deletion waits for the later one, which deleted a link it broke.
      expect(new Map(changes(workbook).map((change) => [change.id, change.stale])).get(first)).toBe(true);
      expect(changes(workbook).filter((change) => change.stale)).toHaveLength(1);
      expect(workbook.rejectChanges("all").stale).toEqual([]);
      expect(await ordersFeatures(workbook)).toBe(original);
    }
  });
});
