import { parseInline, type Ids, type Inline } from "./inline";

export type Align = "left" | "center" | "right" | null;

export type ListItem = { readonly id: number; readonly checked: boolean | null; readonly blocks: readonly Block[] };

export type Block =
  | { readonly id: number; readonly type: "heading"; readonly level: number; readonly children: readonly Inline[] }
  | { readonly id: number; readonly type: "paragraph"; readonly children: readonly Inline[] }
  | { readonly id: number; readonly type: "code"; readonly lang: string; readonly text: string }
  | { readonly id: number; readonly type: "quote"; readonly blocks: readonly Block[] }
  | {
      readonly id: number;
      readonly type: "list";
      readonly ordered: boolean;
      readonly start: number;
      readonly items: readonly ListItem[];
    }
  | { readonly id: number; readonly type: "rule" }
  | {
      readonly id: number;
      readonly type: "table";
      readonly align: readonly Align[];
      readonly head: readonly { readonly id: number; readonly children: readonly Inline[] }[];
      readonly rows: readonly {
        readonly id: number;
        readonly cells: readonly { readonly id: number; readonly children: readonly Inline[] }[];
      }[];
    };

const fence = /^ {0,3}(`{3,}|~{3,})\s*([\w+#.-]*)/;
const heading = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?(?:[ \t]+#+)?[ \t]*$/;
const rule = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
const quote = /^ {0,3}> ?/;
const item = /^( {0,3})([-*+]|\d{1,9}[.)])([ \t]+|$)(.*)$/;
const delimiter = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/;
const task = /^\[([ xX])\][ \t]+/;
const maxDepth = 8;

const blank = (line: string) => line.trim() === "";

const startsBlock = (line: string) =>
  fence.test(line) || heading.test(line) || rule.test(line) || quote.test(line) || item.test(line);

const cells = (line: string) =>
  line
    .trim()
    .replace(/^\|/, "")
    .replace(/(?<!\\)\|$/, "")
    .split(/(?<!\\)\|/)
    .map((cell) => cell.trim().replace(/\\\|/g, "|"));

const alignOf = (cell: string): Align => {
  const left = cell.startsWith(":");
  const right = cell.endsWith(":");
  return left && right ? "center" : right ? "right" : left ? "left" : null;
};

const dedent = (line: string, width: number) => {
  let cut = 0;
  while (cut < width && (line[cut] === " " || line[cut] === "\t")) cut++;
  return line.slice(cut);
};

const parseLines = (lines: readonly string[], ids: Ids, depth: number): Block[] => {
  const blocks: Block[] = [];
  let at = 0;
  const inline = (text: string) => parseInline(text, ids);
  while (at < lines.length) {
    const line = lines[at] ?? "";
    if (blank(line)) {
      at++;
      continue;
    }
    const open = fence.exec(line);
    if (open) {
      const marker = open[1] ?? "```";
      const body: string[] = [];
      at++;
      while (at < lines.length && !(lines[at] ?? "").trim().startsWith(marker)) body.push(lines[at++] ?? "");
      at++;
      blocks.push({ id: ids.next++, type: "code", lang: open[2] ?? "", text: body.join("\n") });
      continue;
    }
    const title = heading.exec(line);
    if (title) {
      blocks.push({
        id: ids.next++,
        type: "heading",
        level: (title[1] ?? "#").length,
        children: inline(title[2] ?? ""),
      });
      at++;
      continue;
    }
    if (rule.test(line)) {
      blocks.push({ id: ids.next++, type: "rule" });
      at++;
      continue;
    }
    if (quote.test(line) && depth < maxDepth) {
      const body: string[] = [];
      while (at < lines.length && quote.test(lines[at] ?? "")) body.push((lines[at++] ?? "").replace(quote, ""));
      blocks.push({ id: ids.next++, type: "quote", blocks: parseLines(body, ids, depth + 1) });
      continue;
    }
    const first = item.exec(line);
    if (first && depth < maxDepth) {
      const ordered = /\d/.test(first[2] ?? "");
      const items: ListItem[] = [];
      while (at < lines.length) {
        const current = item.exec(lines[at] ?? "");
        if (!current || /\d/.test(current[2] ?? "") !== ordered) break;
        const width = (current[1] ?? "").length + (current[2] ?? "").length + Math.max(1, (current[3] ?? "").length);
        const body = [current[4] ?? ""];
        at++;
        while (at < lines.length) {
          const next = lines[at] ?? "";
          const indented = /^\s/.test(next) && next.search(/\S/) >= width;
          if (indented || (blank(next) && /^\s+\S/.test(lines[at + 1] ?? ""))) body.push(dedent(next, width));
          else if (!blank(next) && !startsBlock(next) && !blank(body.at(-1) ?? "")) body.push(next);
          else break;
          at++;
        }
        const checkbox = task.exec(body[0] ?? "");
        if (checkbox) body[0] = (body[0] ?? "").replace(task, "");
        const checked = checkbox ? checkbox[1] !== " " : null;
        items.push({ id: ids.next++, checked, blocks: parseLines(body, ids, depth + 1) });
        while (at < lines.length && blank(lines[at] ?? "") && item.test(lines[at + 1] ?? "")) at++;
      }
      blocks.push({ id: ids.next++, type: "list", ordered, start: Number.parseInt(first[2] ?? "1", 10) || 1, items });
      continue;
    }
    const next = lines[at + 1] ?? "";
    if (line.includes("|") && delimiter.test(next) && next.includes("-")) {
      const align = cells(next).map(alignOf);
      const head = cells(line).map((cell) => ({ id: ids.next++, children: inline(cell) }));
      const rows: { id: number; cells: { id: number; children: Inline[] }[] }[] = [];
      at += 2;
      while (at < lines.length && !blank(lines[at] ?? "") && (lines[at] ?? "").includes("|")) {
        const row = cells(lines[at++] ?? "").slice(0, head.length);
        rows.push({ id: ids.next++, cells: row.map((cell) => ({ id: ids.next++, children: inline(cell) })) });
      }
      blocks.push({ id: ids.next++, type: "table", align, head, rows });
      continue;
    }
    const body = [line];
    at++;
    while (at < lines.length && !blank(lines[at] ?? "") && !startsBlock(lines[at] ?? "")) body.push(lines[at++] ?? "");
    blocks.push({ id: ids.next++, type: "paragraph", children: inline(body.join("\n")) });
  }
  return blocks;
};

export const parseMarkdown = (source: string): Block[] =>
  parseLines(source.replace(/\r\n?/g, "\n").replace(/\t/g, "    ").split("\n"), { next: 0 }, 0);
