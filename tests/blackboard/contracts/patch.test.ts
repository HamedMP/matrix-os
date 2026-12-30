// Spec 2797 → "Every change is a revision. Each patch is stored with its
// inverse, so undo and restore always work." Faults caught: an inverse that
// does not restore the exact document, a patch reaching object prototypes, an
// unbounded patch, and a failed op leaving the document half-changed.
import { describe, expect, it } from "vitest";
import { applyPatchWithInverse, BLACKBOARD_LIMITS, PatchError, type JsonPatchOp } from "@matrix-os/contracts/blackboard";
import { moneyView } from "../fixtures/money-view.js";

describe("JSON patch with inverse", () => {
  it("applies add, replace and remove, and the inverse restores the original exactly", () => {
    const before = moneyView();
    const ops: JsonPatchOp[] = [
      { op: "replace", path: "/name", value: "Spending" },
      { op: "add", path: "/root/children/-", value: { id: "n_note", type: "text", props: { text: "Note" } } },
      { op: "remove", path: "/root/children/0" },
      { op: "add", path: "/state/year", value: "2026" },
      { op: "replace", path: "/root/children/0/props/label", value: "By category" },
    ];
    const { document: after, inverse } = applyPatchWithInverse(before, ops);
    expect(after.name).toBe("Spending");
    expect(after.root.children?.map((child) => child.id)).toEqual(["n_cats", "n_rows", "n_note"]);
    expect(after.state).toEqual({ month: "2026-12", year: "2026" });
    expect(applyPatchWithInverse(after, inverse).document).toEqual(before);
  });

  it("does not change the input document", () => {
    const before = moneyView();
    const copy = structuredClone(before);
    applyPatchWithInverse(before, [{ op: "replace", path: "/name", value: "X" }]);
    expect(before).toEqual(copy);
  });

  it("replaces the whole document at the root path", () => {
    const next = { ...moneyView(), name: "Fresh" };
    const { document, inverse } = applyPatchWithInverse(moneyView(), [{ op: "replace", path: "", value: next }]);
    expect(document.name).toBe("Fresh");
    expect(applyPatchWithInverse(document, inverse).document).toEqual(moneyView());
  });

  it("unescapes ~0 and ~1 in paths", () => {
    const { document } = applyPatchWithInverse({ state: {} } as Record<string, unknown>, [{ op: "add", path: "/state/a~1b~0c", value: 1 }]);
    expect(document).toEqual({ state: { "a/b~c": 1 } });
  });

  it("refuses prototype keys, missing parents, bad indexes and too many ops", () => {
    expect(() => applyPatchWithInverse({}, [{ op: "add", path: "/__proto__/polluted", value: true }])).toThrow(PatchError);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(() => applyPatchWithInverse({}, [{ op: "add", path: "/constructor", value: 1 }])).toThrow(PatchError);
    expect(() => applyPatchWithInverse({}, [{ op: "add", path: "/a/b", value: 1 }])).toThrow(PatchError);
    expect(() => applyPatchWithInverse({ list: [1] }, [{ op: "add", path: "/list/5", value: 1 }])).toThrow(PatchError);
    expect(() => applyPatchWithInverse({ a: 1 }, [{ op: "remove", path: "/missing" }])).toThrow(PatchError);
    const many = Array.from({ length: BLACKBOARD_LIMITS.maxPatchOps + 1 }, (_, index) => ({ op: "add" as const, path: `/k${index}`, value: index }));
    expect(() => applyPatchWithInverse({}, many)).toThrow(PatchError);
  });

  it("applies all ops or none: a failing op leaves no partial change", () => {
    const before = moneyView();
    expect(() => applyPatchWithInverse(before, [{ op: "replace", path: "/name", value: "X" }, { op: "remove", path: "/nope" }])).toThrow(PatchError);
    expect(before.name).toBe("Money");
  });
});
