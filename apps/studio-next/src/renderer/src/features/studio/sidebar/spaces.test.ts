import { describe, expect, it } from "vitest";
import { createSpace, deleteSpace, EMPTY_SPACES, moveToSpace, parseSpacesDoc, recolorSpace, renameSpace, spaceColorFor, MAX_LOCAL_SPACES } from "./spaces";

describe("local spaces (this device, until terminal.spaces.* exists)", () => {
  it("creates a space on one computer with a stable id and a name capped at 60", () => {
    const { doc, id } = createSpace(EMPTY_SPACES, { computer: "primary", name: `  ${"x".repeat(80)} `, color: "blue" }, () => "abc123");
    expect(id).toBe("us_abc123");
    expect(doc.spaces).toEqual([{ id: "us_abc123", computer: "primary", name: "x".repeat(60), color: "blue" }]);
  });

  it("refuses an empty name and stops at the cap", () => {
    expect(createSpace(EMPTY_SPACES, { computer: "primary", name: "   ", color: "red" }).id).toBeNull();
    let doc = EMPTY_SPACES;
    for (let index = 0; index < MAX_LOCAL_SPACES + 3; index += 1) doc = createSpace(doc, { computer: "primary", name: `s${index}`, color: "red" }, () => `n${index}`).doc;
    expect(doc.spaces).toHaveLength(MAX_LOCAL_SPACES);
  });

  it("moving a row into a space is per row; moving to null returns it to its derived space", () => {
    const { doc, id } = createSpace(EMPTY_SPACES, { computer: "primary", name: "support", color: "red" }, () => "s1");
    const moved = moveToSpace(doc, "primary|tws_a:tt_b", id!);
    expect(moved.members["primary|tws_a:tt_b"]).toBe("us_s1");
    expect(moveToSpace(moved, "primary|tws_a:tt_b", null).members).toEqual({});
  });

  it("deleting a space clears its members (it never ends a session)", () => {
    const { doc, id } = createSpace(EMPTY_SPACES, { computer: "primary", name: "support", color: "red" }, () => "s1");
    const next = deleteSpace(moveToSpace(doc, "k1", id!), id!);
    expect(next.spaces).toEqual([]);
    expect(next.members).toEqual({});
  });

  it("rename and colour also work on derived spaces (kept as local overrides)", () => {
    const renamed = renameSpace(EMPTY_SPACES, "primary:tws_x", "factory");
    expect(renamed.names["primary:tws_x"]).toBe("factory");
    expect(recolorSpace(renamed, "primary:tws_x", "green").colors["primary:tws_x"]).toBe("green");
  });

  it("reads a stored doc defensively", () => {
    expect(parseSpacesDoc(null)).toEqual(EMPTY_SPACES);
    expect(parseSpacesDoc({ version: 1, spaces: [{ id: "bad id", computer: "p", name: "x", color: "red" }], members: {}, colors: {}, names: {} }).spaces).toEqual([]);
  });

  it("gives every space a stable colour from its id", () => {
    expect(spaceColorFor("primary:tws_1")).toBe(spaceColorFor("primary:tws_1"));
  });
});
