import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { createDocx, createXlsx, documentThumbnail, openDocx, parseA1, sheetThumbnail, THUMBNAIL_MAX_COLS, THUMBNAIL_MAX_LINES, THUMBNAIL_MAX_ROWS } from "../../../packages/office/src/index";
import { OfficeThumbnailSchema } from "../../../packages/contracts/src/office-home";

const word = fc.stringMatching(/^[A-Za-z]{5,12}$/);
const paragraph = fc.array(word, { minLength: 1, maxLength: 40 }).map((words) => words.join(" "));

describe("documentThumbnail (HOME-4)", () => {
  // Fault: the thumbnail leaks document text to the home (privacy).
  it("never contains any text of the document, and stays within its bounds", async () => {
    await fc.assert(fc.asyncProperty(fc.array(paragraph, { minLength: 1, maxLength: 30 }), async (paragraphs) => {
      const document = await openDocx(await createDocx({ paragraphs }).save());
      const thumbnail = documentThumbnail(document);
      expect(OfficeThumbnailSchema.safeParse(thumbnail).success).toBe(true);
      expect(thumbnail.lines.length).toBeLessThanOrEqual(THUMBNAIL_MAX_LINES);
      const serialized = JSON.stringify(thumbnail);
      for (const text of paragraphs) for (const token of text.split(" ")) expect(serialized.includes(token)).toBe(false);
    }), { numRuns: 40 });
  });

  // Fault: an empty document reports lines, or revision counts are dropped.
  it("reports no lines for an empty document and the revision state of the file", async () => {
    const thumbnail = documentThumbnail(await openDocx(await createDocx({ paragraphs: [] }).save()));
    expect(thumbnail.lines).toEqual([]);
    expect(thumbnail.revisionCount).toBe(0);
    expect(typeof thumbnail.trackChanges).toBe("boolean");
  });
});

describe("sheetThumbnail (HOME-4)", () => {
  // Fault: values or labels leak into the sheet thumbnail, or the grid exceeds its bounds.
  it("is a bounded 0/1 grid of the first visible sheet with no cell values", async () => {
    await fc.assert(fc.property(fc.array(fc.tuple(fc.integer({ min: 0, max: 30 }), fc.integer({ min: 0, max: 20 }), word), { minLength: 1, maxLength: 60 }), (cells) => {
      const workbook = createXlsx();
      const sheet = workbook.listSheets()[0]!.id;
      for (const [row, col, value] of cells) workbook.setCell(sheet, { row, col }, value);
      const thumbnail = sheetThumbnail(workbook);
      expect(OfficeThumbnailSchema.safeParse(thumbnail).success).toBe(true);
      expect(thumbnail.cols).toBeLessThanOrEqual(THUMBNAIL_MAX_COLS);
      expect(thumbnail.rows).toBeLessThanOrEqual(THUMBNAIL_MAX_ROWS);
      expect(thumbnail.filled).toHaveLength(thumbnail.cols * thumbnail.rows);
      expect(thumbnail.filled).toMatch(/^[01]*$/);
      const serialized = JSON.stringify(thumbnail);
      for (const [, , value] of cells) expect(serialized.includes(value)).toBe(false);
    }), { numRuns: 60 });
  });

  // Fault: a header row of labels above numbers is not recognised.
  it("marks a header row of labels above numbers", () => {
    const workbook = createXlsx();
    const sheet = workbook.listSheets()[0]!.id;
    workbook.setCell(sheet, parseA1("A1"), "Region");
    workbook.setCell(sheet, parseA1("B1"), "Revenue");
    workbook.setCell(sheet, parseA1("A2"), "North");
    workbook.setCell(sheet, parseA1("B2"), 1200);
    const thumbnail = sheetThumbnail(workbook);
    expect(thumbnail).toMatchObject({ cols: 2, rows: 2, filled: "1111", headerRow: true });
  });

  // Fault: an empty sheet claims a grid.
  it("reports an empty grid for an empty workbook", () => {
    expect(sheetThumbnail(createXlsx())).toEqual({ kind: "sheet", cols: 0, rows: 0, filled: "", headerRow: false });
  });
});
