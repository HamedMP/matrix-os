// @vitest-environment jsdom
/**
 * Outcome: a cell that holds text which typing would read as a number, a
 * percentage, a date, a boolean or a formula opens in the editor with a
 * leading `'`, so changing it and pressing Enter keeps it text.
 * Fault: the editor decided what to quote with its own pattern, which missed
 * grouped numbers: text "1,234" opened bare, and editing it to "1,235"
 * stored the number 1235.
 */
import { describe, expect, it } from "vitest";
import { createSheetGridController } from "../../../../home/apps/sheets/src/grid";
import { updateEditText } from "../../../../home/apps/sheets/src/grid/actions-edit";
import { createSheetSession } from "../../../../home/apps/sheets/src/session";
import { createXlsx } from "../../../../home/apps/sheets/src/session/engine";
import { harness } from "../session/fakes";

function setup(cells: Array<string | number>) {
  const workbook = createXlsx();
  const sheet = workbook.listSheets()[0]!.id;
  workbook.setRange(sheet, { row: 0, col: 0 }, cells.map((value) => [value]));
  const session = createSheetSession(harness().deps, { workbook });
  const controller = createSheetGridController(session);
  return { session, controller, sheet };
}

function editAt(controller: ReturnType<typeof setup>["controller"], row: number): string | undefined {
  controller.select({ row, col: 0 });
  controller.startEdit();
  return controller.context.store.getState().edit?.text;
}

describe("editing text that would type as something else", () => {
  const texts = ["1,234", "12%", "TRUE", "false", "2026-01-02", "=x", "'quoted", " 42 ", "1e3"];

  it("opens each such text with a leading apostrophe and keeps it text when committed unchanged", () => {
    const { session, controller, sheet } = setup(texts);
    texts.forEach((text, row) => {
      expect(editAt(controller, row)).toBe(`'${text}`);
      expect(controller.commitEdit()).toBe(true);
      expect(session.cell(sheet, row, 0).value).toBe(text);
    });
  });

  it("keeps an edited grouped number text as text", () => {
    const { session, controller, sheet } = setup(["1,234"]);
    expect(editAt(controller, 0)).toBe("'1,234");
    updateEditText(controller.context, "'1,235", 6, 6);
    expect(controller.commitEdit()).toBe(true);
    expect(session.cell(sheet, 0, 0).value).toBe("1,235");
  });

  it("opens plain text and real numbers without an apostrophe", () => {
    const { session, controller, sheet } = setup(["hello", "1,2", 1234, "abc "]);
    expect(editAt(controller, 0)).toBe("hello");
    controller.cancelEdit();
    expect(editAt(controller, 1)).toBe("1,2");
    controller.cancelEdit();
    expect(editAt(controller, 2)).toBe("1234");
    updateEditText(controller.context, "1235", 4, 4);
    expect(controller.commitEdit()).toBe(true);
    expect(session.cell(sheet, 2, 0).value).toBe(1235);
    expect(editAt(controller, 3)).toBe("abc ");
  });
});
