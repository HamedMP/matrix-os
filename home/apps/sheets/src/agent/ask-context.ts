/**
 * "Ask about this" on a cell (spec 2788 ASK-2): the cell's value and formula,
 * its precedents from the existing trace walk (bounded by `limits.ts`, then
 * cut to the first 50 with "and N more"), and the nearby header labels. Cell
 * text is untrusted: `buildPrompt` wraps every block before a model sees it.
 */
import { askAboutWorkbook } from "./ai";
import type { AgentContext, ExplainOutcome, SheetSelection } from "./context";
import { type CellAddress, type SheetId, type Workbook, formatA1 } from "./engine";
import { cleanAnswer } from "./explain";
import { buildPrompt, contentBudget } from "./prompt";
import { type TraceNode, traceValue } from "./trace";
import { clip, oneLine } from "./untrusted";

export const ASK_PRECEDENTS_MAX = 50;
/** How far up and left the header labels are looked for. */
const HEADER_SCAN = 50;

export interface CellAskContext {
  /** `B3`, for the context chip "Ask about B3". */
  anchor: string;
  /** `Model!B3`. */
  location: string;
  /** The context block, one fact per line. */
  text: string;
  precedentCount: number;
}

function isLabel(workbook: Workbook, sheet: SheetId, address: CellAddress): string | null {
  const value = workbook.getCell(sheet, address).value;
  return typeof value === "string" && value.trim() !== "" && Number.isNaN(Number(value)) ? value.trim() : null;
}

/** The nearest text label above the cell in its column and left of it in its row. */
export function headerLabels(workbook: Workbook, sheet: SheetId, address: CellAddress): { column: string | null; row: string | null } {
  let column: string | null = null;
  for (let row = address.row - 1; row >= Math.max(0, address.row - HEADER_SCAN) && column === null; row--) column = isLabel(workbook, sheet, { row, col: address.col });
  let rowLabel: string | null = null;
  for (let col = address.col - 1; col >= Math.max(0, address.col - HEADER_SCAN) && rowLabel === null; col--) rowLabel = isLabel(workbook, sheet, { row: address.row, col });
  return { column, row: rowLabel };
}

/**
 * The trace's cells, each once: range wrappers are not cells (their cells are
 * their children) and repeats were listed higher up. Returns how many inputs
 * the trace left out and whether a range was cut before its end.
 */
function flatten(node: TraceNode, out: TraceNode[]): { omitted: number; unscanned: boolean } {
  let omitted = node.omitted;
  let unscanned = node.unscanned;
  for (const child of node.children) {
    if (child.kind !== "repeat" && child.kind !== "range") out.push(child);
    const below = flatten(child, out);
    omitted += below.omitted;
    unscanned ||= below.unscanned;
  }
  return { omitted, unscanned };
}

export function cellAskContext(workbook: Workbook, sheet: SheetId, address: CellAddress): CellAskContext {
  const cell = workbook.getCell(sheet, address);
  const anchor = formatA1(address);
  const location = `${workbook.getSheet(sheet).name}!${anchor}`;
  const lines = [`${location}: ${oneLine(cell.display || "(empty)", 200)}`];
  lines.push(cell.formula === null ? "It is a typed-in value." : `Formula: =${oneLine(cell.formula, 500)}`);
  const headers = headerLabels(workbook, sheet, address);
  if (headers.column) lines.push(`Column header: ${oneLine(headers.column, 80)}`);
  if (headers.row) lines.push(`Row label: ${oneLine(headers.row, 80)}`);
  const precedents: TraceNode[] = [];
  const left = cell.formula !== null ? flatten(traceValue(workbook, sheet, address).root, precedents) : { omitted: 0, unscanned: false };
  if (precedents.length > 0) {
    lines.push(`It depends on ${precedents.length} cell${precedents.length === 1 ? "" : "s"}:`);
    for (const node of precedents.slice(0, ASK_PRECEDENTS_MAX)) {
      lines.push(`- ${node.location}${node.formula ? ` = ${oneLine(node.formula, 200)}` : ""} → ${oneLine(node.display || "(empty)", 120)}`);
    }
    // "and N more" counts every input not listed: the cut at 50 plus what the trace bounds left out.
    const more = Math.max(0, precedents.length - ASK_PRECEDENTS_MAX) + left.omitted;
    if (more > 0) lines.push(`and ${more} more${left.unscanned ? " (at least; a range was too large to read in full)" : ""}`);
  }
  return { anchor, location, text: lines.join("\n"), precedentCount: precedents.length };
}

/**
 * The prompt for one question about a cell. The task and rules are fixed app text: the
 * sheet name and cell content are workbook-controlled and live only in the wrapped
 * untrusted block, and the owner's question goes in as the request (Codex P1).
 */
export function cellAskPrompt(workbook: Workbook, sheet: SheetId, address: CellAddress, question: string): string {
  const context = cellAskContext(workbook, sheet, address);
  const parts = {
    task: "Answer the owner's question about the cell described in the data block (its first line names it).",
    rules: [
      "Answer in plain language, in at most eight short sentences or bullet points.",
      "Cite the cells you rely on by address, as written in the data block. Do not propose changes and do not answer in JSON.",
    ],
    request: oneLine(question, 1_000),
  };
  const label = "The cell and what it depends on";
  const text = clip(context.text, Math.max(1, contentBudget(parts, [label])));
  return buildPrompt({ ...parts, blocks: [{ label, text }] });
}

/** Answers a question about one cell, with its context; the reply is only shown, never applied. */
export async function askAboutCell(ctx: AgentContext, selection: SheetSelection, question: string): Promise<ExplainOutcome> {
  const workbook = ctx.session.workbook;
  const location = cellAskContext(workbook, selection.sheet, selection.range.start).location;
  const reply = await askAboutWorkbook(ctx, cellAskPrompt(workbook, selection.sheet, selection.range.start, question));
  const { row, col } = selection.range.start;
  return { text: cleanAnswer(reply), subject: location, highlights: [], cell: { sheet: selection.sheet, row, col } };
}
