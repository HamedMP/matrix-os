import { parse, postprocess, preprocess } from "micromark";
import { gfmTable } from "micromark-extension-gfm-table";

export interface ChatTableCell {
  text: string;
  offset: number;
}

export interface ChatMarkdownTable {
  /** One-based last line, also the zero-based index of the next line. */
  endLine: number;
  alignment: ("left" | "center" | "right")[];
  rows: ChatTableCell[][];
}

const extensions = [gfmTable()];

export function readChatMarkdownTables(source: string, lines: string[]): (ChatMarkdownTable | undefined)[] {
  const tables: (ChatMarkdownTable | undefined)[] = [];
  // Most replies have no table delimiter. Avoid a second Markdown pass for them.
  if (!lines.some((line) => line.includes("-") && /^[ \t|:-]+$/.test(line))) return tables;

  // Micromark drops a leading BOM before assigning source offsets.
  const sourceStart = source.charCodeAt(0) === 0xFEFF ? 1 : 0;
  const events = postprocess(parse({ extensions }).document().write(preprocess()(source, undefined, true)));
  let containerDepth = 0;
  let table: ChatMarkdownTable | undefined;
  let row: ChatTableCell[] | undefined;

  for (const [phase, token] of events) {
    const { type, start, end } = token;
    // The native renderer handles top-level blocks. Leave nested blocks to its
    // existing quote and list rendering.
    if (type === "blockQuote" || type === "listOrdered" || type === "listUnordered") {
      containerDepth += phase === "enter" ? 1 : -1;
      continue;
    }
    if (containerDepth > 0) continue;
    if (phase === "exit") {
      if (type === "table") table = undefined;
      continue;
    }

    switch (type) {
      case "table":
        table = { endLine: end.line, alignment: [], rows: [] };
        tables[start.line - 1] = table;
        break;
      case "tableRow":
        row = [];
        table?.rows.push(row);
        break;
      case "tableDelimiterRow":
        row = undefined;
        break;
      case "tableHeader":
      case "tableData":
        row?.push({ text: "", offset: start.offset + sourceStart });
        break;
      case "tableContent": {
        const offset = start.offset + sourceStart;
        const text = source.slice(offset, end.offset + sourceStart);
        const cell = row?.at(-1);
        if (cell) {
          cell.text = text;
          cell.offset = offset;
        } else {
          table?.alignment.push(text.endsWith(":") ? (text.startsWith(":") ? "center" : "right") : "left");
        }
        break;
      }
    }
  }

  return tables;
}
