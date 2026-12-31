import { describe, expect, it } from "vitest";
import { resolveElement } from "../../../packages/gateway/src/live-control/element-match.js";

const el = (index: number, role: string, name: string) => ({ index, role, name });

// Outcome: a command planned against one reading of the screen only ever acts on
// the same control in the reading taken just before it runs. The fault to catch
// is acting on whatever now sits at the old number.
describe("a planned element is found again before it is acted on", () => {
  const planned = [el(0, "textbox", "New task"), el(1, "button", "Add"), el(2, "checkbox", "Write spec"), el(3, "checkbox", "Review PR")];

  it("follows the element to its new number when the list shifted", () => {
    const fresh = [el(0, "link", "Skip to content"), el(1, "textbox", "New task"), el(2, "button", "Add"), el(3, "checkbox", "Write spec"), el(4, "checkbox", "Review PR")];
    expect(resolveElement(planned, 2, fresh)).toEqual({ ok: true, element: fresh[3] });
  });

  it("does not act on the control that took the old number", () => {
    const fresh = [el(0, "textbox", "New task"), el(1, "button", "Add"), el(2, "button", "Delete all"), el(3, "checkbox", "Review PR")];
    expect(resolveElement(planned, 2, fresh)).toEqual({ ok: false, reason: "screen_changed" });
  });

  it("keeps the same one of several identical controls", () => {
    const rows = [el(0, "button", "Edit"), el(1, "button", "Delete"), el(2, "button", "Edit"), el(3, "button", "Delete")];
    const shifted = [el(0, "button", "New"), ...rows.map((row) => el(row.index + 1, row.role, row.name))];
    expect(resolveElement(rows, 3, shifted)).toEqual({ ok: true, element: shifted[4] });
  });

  it("refuses when the number of identical controls changed, since the one meant is no longer knowable", () => {
    const rows = [el(0, "button", "Delete"), el(1, "button", "Delete")];
    expect(resolveElement(rows, 1, [el(0, "button", "Delete")])).toEqual({ ok: false, reason: "screen_changed" });
    expect(resolveElement(rows, 0, [...rows, el(2, "button", "Delete")])).toEqual({ ok: false, reason: "screen_changed" });
  });

  it("treats a name that differs only in spacing or case as the same control, and a different role as another one", () => {
    expect(resolveElement(planned, 1, [el(0, "button", "  add ")])).toEqual({ ok: true, element: el(0, "button", "  add ") });
    expect(resolveElement(planned, 1, [el(0, "link", "Add")])).toEqual({ ok: false, reason: "screen_changed" });
  });

  it("rejects a number the planner was never given", () => {
    expect(resolveElement(planned, 9, planned)).toEqual({ ok: false, reason: "unknown_element" });
  });
});
