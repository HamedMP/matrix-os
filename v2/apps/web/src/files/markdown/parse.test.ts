import { expect, it } from "vite-plus/test";

import { parseInline, safeHref } from "./inline";
import { parseMarkdown, type Block } from "./parse";

const strip = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(strip);
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => key !== "id")
      .map(([key, v]) => [key, strip(v)]),
  );
};

const inline = (source: string) => strip(parseInline(source, { next: 0 }));
const blocks = (source: string) => strip(parseMarkdown(source));

it("keeps only http, https and mailto links", () => {
  expect(safeHref("https://matrix-os.com/a")).toBe("https://matrix-os.com/a");
  expect(safeHref("mailto:hi@example.com")).toBe("mailto:hi@example.com");
  expect(safeHref("javascript:alert(1)")).toBeNull();
  expect(safeHref("JaVaScRiPt:alert(1)")).toBeNull();
  expect(safeHref("data:text/html,<b>x</b>")).toBeNull();
  expect(safeHref("file:///etc/passwd")).toBeNull();
  expect(safeHref("#/settings")).toBeNull();
  expect(safeHref("../other.md")).toBeNull();
});

it("parses inline emphasis, code, links and escapes", () => {
  expect(inline("a **b** *c* `d` ~~e~~ \\*f")).toEqual([
    { type: "text", text: "a " },
    { type: "strong", children: [{ type: "text", text: "b" }] },
    { type: "text", text: " " },
    { type: "em", children: [{ type: "text", text: "c" }] },
    { type: "text", text: " " },
    { type: "code", text: "d" },
    { type: "text", text: " " },
    { type: "del", children: [{ type: "text", text: "e" }] },
    { type: "text", text: " " },
    { type: "text", text: "*" },
    { type: "text", text: "f" },
  ]);
  expect(inline("[x](javascript:alert(1))")).toEqual([
    { type: "link", href: null, children: [{ type: "text", text: "x" }] },
    { type: "text", text: ")" },
  ]);
  expect(inline("see https://a.dev/x.")).toEqual([
    { type: "text", text: "see " },
    { type: "link", href: "https://a.dev/x", children: [{ type: "text", text: "https://a.dev/x" }] },
    { type: "text", text: "." },
  ]);
  expect(inline("snake_case_name")).toEqual([{ type: "text", text: "snake_case_name" }]);
});

it("parses headings, fences, quotes, lists, tasks and tables", () => {
  const source = [
    "# Matrix OS",
    "",
    "Run it **anywhere**.",
    "",
    "```ts",
    "const x = 1;",
    "```",
    "",
    "> quoted",
    "",
    "- [x] done",
    "- [ ] todo",
    "  nested line",
    "",
    "1. one",
    "2. two",
    "",
    "| Team | Spend |",
    "| :--- | ---: |",
    "| Eng | $2,104 |",
    "",
    "---",
  ].join("\n");
  const types = parseMarkdown(source).map((block: Block) => block.type);
  expect(types).toEqual(["heading", "paragraph", "code", "quote", "list", "list", "table", "rule"]);
  const parsed = blocks(source);
  expect(parsed).toMatchObject({ 2: { type: "code", lang: "ts", text: "const x = 1;" } });
  expect(parsed).toMatchObject({
    4: {
      items: [
        { checked: true, blocks: [{ type: "paragraph", children: [{ type: "text", text: "done" }] }] },
        { checked: false, blocks: [{ type: "paragraph", children: [{ type: "text", text: "todo nested line" }] }] },
      ],
    },
  });
  expect(parsed).toMatchObject({ 6: { align: ["left", "right"] } });
});

it("stays linear on long unmatched input", () => {
  const started = performance.now();
  parseMarkdown("*a ".repeat(20_000));
  parseMarkdown(`${"[".repeat(5000)}x`);
  expect(performance.now() - started).toBeLessThan(2000);
});
