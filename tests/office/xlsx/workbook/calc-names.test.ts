/**
 * Defined names that use other names many times. The dependency graph and
 * the calculation each follow a name once per formula, not once per use, so
 * a chain of names that fans out stays cheap, and a chain that loops back on
 * itself ends with an error instead of running on.
 */

import { describe, expect, it } from "vitest";
import { MAX_NAME_WORK, buildGraph } from "../../../../packages/office/src/xlsx/workbook/calc-graph.js";
import { stateOf } from "../../../../packages/office/src/xlsx/workbook/workbook.js";
import { createXlsx, parseA1 } from "../../../../packages/office/src/xlsx/index.js";
import { valueAt } from "./helpers.js";

type Book = ReturnType<typeof createXlsx>;

/** `Fan_1` uses `Fan_2` `uses` times, and so on down to `Fan_<levels>`, which is `leaf`. */
function fanChain(book: Book, levels: number, uses: number, leaf: string, prefix = "Fan"): void {
  for (let i = 1; i < levels; i++) {
    book.setDefinedName({ name: `${prefix}_${i}`, refersTo: Array(uses).fill(`${prefix}_${i + 1}`).join("+"), scope: null });
  }
  book.setDefinedName({ name: `${prefix}_${levels}`, refersTo: leaf, scope: null });
}

function timed<T>(run: () => T): { result: T; ms: number } {
  const started = performance.now();
  const result = run();
  return { result, ms: performance.now() - started };
}

describe("a chain of names that fans out", () => {
  // Fault detected: every use of a name was expanded again, so 8 names that each use the next 20 times made
  // 1.28 billion dependency copies when the graph was built, and as many name evaluations when it was calculated.
  it("builds and calculates 8 names that each use the next 20 times", () => {
    const book = createXlsx({ sheetNames: ["S"] });
    const s = book.listSheets()[0]!.id;
    book.setCell(s, parseA1("A1"), 1);
    fanChain(book, 8, 20, "S!$A$1");
    book.setFormula(s, parseA1("B1"), "Fan_1");
    const first = timed(() => book.recalc());
    expect(first.ms).toBeLessThan(2_000);
    expect(first.result.complete).toBe(true);
    expect(valueAt(book, "S", "B1")).toBe(20 ** 7);
    // The formula still depends on the cell at the end of the chain.
    book.setCell(s, parseA1("A1"), 2);
    const second = timed(() => book.recalc());
    expect(second.ms).toBeLessThan(2_000);
    expect(valueAt(book, "S", "B1")).toBe(2 * 20 ** 7);
    expect(book.precedents(s, parseA1("B1"))).toEqual([{ sheet: s, start: parseA1("A1"), end: parseA1("A1") }]);
    expect(book.dependents(s, parseA1("A1"))).toEqual([{ sheet: s, ...parseA1("B1") }]);
  });

  it("keeps a fanned-out chain that ends in a constant cheap", () => {
    const book = createXlsx({ sheetNames: ["S"] });
    const s = book.listSheets()[0]!.id;
    fanChain(book, 8, 20, "1");
    book.setFormula(s, parseA1("B1"), "Fan_1*2");
    const run = timed(() => book.recalc());
    expect(run.ms).toBeLessThan(2_000);
    expect(valueAt(book, "S", "B1")).toBe(2 * 20 ** 7);
  });

  it("draws a volatile name anew at every use", () => {
    const book = createXlsx({ sheetNames: ["S"] });
    const s = book.listSheets()[0]!.id;
    book.setDefinedName({ name: "Draw", refersTo: "RAND()", scope: null });
    book.setFormula(s, parseA1("B1"), "Draw-Draw");
    book.recalc();
    // One shared draw would give exactly 0.
    expect(valueAt(book, "S", "B1")).not.toBe(0);
  });

  it("follows the names of other sheets and sheet-scoped names once each", () => {
    const book = createXlsx({ sheetNames: ["S", "T"] });
    const [s, t] = book.listSheets().map((info) => info.id) as [string, string];
    book.setCell(s, parseA1("A1"), 3);
    book.setCell(t, parseA1("A1"), 5);
    // A sheet-scoped name with the same name on each sheet, used from a global name.
    book.setDefinedName({ name: "Here", refersTo: "S!$A$1", scope: s });
    book.setDefinedName({ name: "Here", refersTo: "T!$A$1", scope: t });
    fanChain(book, 6, 10, "Here");
    book.setFormula(s, parseA1("B1"), "Fan_1");
    book.setFormula(t, parseA1("B1"), "Fan_1");
    const run = timed(() => book.recalc());
    expect(run.ms).toBeLessThan(2_000);
    expect(valueAt(book, "S", "B1")).toBe(3 * 10 ** 5);
    expect(valueAt(book, "T", "B1")).toBe(5 * 10 ** 5);
    book.setCell(t, parseA1("A1"), 1);
    book.recalc();
    expect(valueAt(book, "S", "B1")).toBe(3 * 10 ** 5);
    expect(valueAt(book, "T", "B1")).toBe(10 ** 5);
  });

  // Fault detected: with no total budget, many formulas that each use a name of many cells copied every cell
  // into every formula's dependencies.
  it("stops copying name dependencies past a total budget and records reads at run time instead", () => {
    const book = createXlsx({ sheetNames: ["S"] });
    const s = book.listSheets()[0]!.id;
    for (let r = 0; r < 250; r++) book.setCell(s, { row: r, col: 0 }, 1);
    const cells = Array.from({ length: 250 }, (_, r) => `S!$A$${r + 1}`);
    book.setDefinedName({ name: "Wide", refersTo: `SUM(${cells.slice(0, 125).join(",")})+SUM(${cells.slice(125).join(",")})`, scope: null });
    const count = 5_000;
    expect(count * 250).toBeGreaterThan(MAX_NAME_WORK);
    for (let r = 0; r < count; r++) book.setFormula(s, { row: r, col: 1 }, "Wide");
    const graph = buildGraph(stateOf(book));
    expect(graph.dynamic.length).toBeGreaterThan(0);
    expect(graph.dynamic.length).toBeLessThan(count);
    expect(graph.nodes.reduce((total, node) => total + node.deps.length, 0)).toBeLessThanOrEqual(MAX_NAME_WORK);
    const first = timed(() => book.recalc());
    expect(first.ms).toBeLessThan(10_000);
    expect(valueAt(book, "S", "B1")).toBe(250);
    expect(valueAt(book, "S", `B${count}`)).toBe(250);
    // The last formulas lie past the budget; an edit of a cell the name reads still reaches them.
    book.setCell(s, parseA1("A250"), 11);
    book.recalc();
    expect(valueAt(book, "S", "B1")).toBe(260);
    expect(valueAt(book, "S", `B${count}`)).toBe(260);
  });
});

describe("names that use one another in a loop", () => {
  it("ends a loop of names that fan out with an error, quickly", () => {
    const book = createXlsx({ sheetNames: ["S"] });
    const s = book.listSheets()[0]!.id;
    book.setDefinedName({ name: "Loop_a", refersTo: "Loop_b+Loop_b", scope: null });
    book.setDefinedName({ name: "Loop_b", refersTo: "Loop_a+Loop_a", scope: null });
    // Eight names that each use the next 20 times, the last one using the first again.
    fanChain(book, 8, 20, Array(20).fill("Ring_1").join("+"), "Ring");
    book.setFormula(s, parseA1("A1"), "Loop_a");
    book.setFormula(s, parseA1("A2"), 'IFERROR(Loop_a,"guarded")');
    book.setFormula(s, parseA1("A3"), "Ring_1");
    book.setFormula(s, parseA1("A4"), 'IFERROR(Ring_3,"guarded")');
    const run = timed(() => book.recalc());
    expect(run.ms).toBeLessThan(2_000);
    expect(valueAt(book, "S", "A1")).toEqual({ kind: "error", code: "#NUM!" });
    expect(valueAt(book, "S", "A2")).toBe("guarded");
    expect(valueAt(book, "S", "A3")).toEqual({ kind: "error", code: "#NUM!" });
    expect(valueAt(book, "S", "A4")).toBe("guarded");
    expect(run.result.complete).toBe(true);
  });
});
