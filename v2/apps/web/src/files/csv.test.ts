import { expect, it } from "vite-plus/test";

import { csvLimits, parseDelimited } from "./csv";

const texts = (source: string, delimiter: "," | "\t" = ",", maxRows?: number) => {
  const table = parseDelimited(source, delimiter, maxRows);
  return { rows: table.rows.map((row) => row.cells.map((cell) => cell.text)), truncated: table.truncated };
};

it("parses quoted fields, escaped quotes, embedded delimiters and newlines", () => {
  expect(texts('Team,Spend,Note\r\nEng,"$2,104","said ""hi""\nthere"\nOps,$612,\n').rows).toEqual([
    ["Team", "Spend", "Note"],
    ["Eng", "$2,104", 'said "hi"\nthere'],
    ["Ops", "$612", ""],
  ]);
});

it("parses tab-separated values and a last line without a newline", () => {
  expect(texts("a\tb\n1\t2", "\t").rows).toEqual([
    ["a", "b"],
    ["1", "2"],
  ]);
});

it("stops at the row limit and says the table was cut", () => {
  expect(texts("a\nb\nc\nd\n", ",", 2)).toEqual({ rows: [["a"], ["b"]], truncated: true });
  expect(texts("a\nb\n", ",", 2)).toEqual({ rows: [["a"], ["b"]], truncated: false });
});

it("caps columns and very long cells", () => {
  const wide = Array.from({ length: csvLimits.columns + 5 }, (_, index) => String(index)).join(",");
  const parsed = texts(`${wide}\n${"x".repeat(csvLimits.cellChars + 10)}\n`);
  expect(parsed.rows[0]).toHaveLength(csvLimits.columns);
  expect(parsed.truncated).toBe(true);
  expect(parsed.rows[1]?.[0]).toHaveLength(csvLimits.cellChars + 1);
});

it("gives rows and cells stable ids for rendering", () => {
  const table = parseDelimited("a,b\nc,d\n", ",");
  expect(table.rows.map((row) => [row.id, ...row.cells.map((cell) => cell.id)])).toEqual([
    ["r0", "c0", "c1"],
    ["r1", "c0", "c1"],
  ]);
});
