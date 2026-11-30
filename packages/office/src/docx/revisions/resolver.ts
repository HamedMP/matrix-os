/** Resolves the XML elements of tracked changes, one by one, where they stand. */

import type { XmlElement } from "../../api/xml.js";
import { createElement, insertBefore, remove } from "../../xml/index.js";
import {
  clearMarkRevisions,
  contentSiblings,
  joinParagraphChain,
  pruneParagraphProps,
  removeBlock,
  sectionBreakOf,
} from "../edit/marks.js";
import { setContentDeleted } from "../edit/text.js";
import { fieldNodesToKeep, hoistAnchorsBefore, rescueAnchors } from "../edit/anchors.js";
import { elementParent, hasElementChildren, isAttached, removeEmptyWrappers } from "../edit/xml-util.js";
import type { BlockRecord, DocxIndex, RevisionGroup } from "../internal.js";
import { REVISION_CONTAINERS, attr, closest, rowCells, tableRows } from "../internal.js";
import { isCellMark, isPropertyChange, resolveCellMark, resolvePropertyChange } from "./properties.js";

const MOVE_MARKERS: ReadonlySet<string> = new Set([
  "w:moveFromRangeStart",
  "w:moveFromRangeEnd",
  "w:moveToRangeStart",
  "w:moveToRangeEnd",
]);

type Place = "content" | "mark" | "row" | "property" | "cell" | "record";

/** What a revision element is, read from where it sits. */
function placeOf(element: XmlElement): Place | null {
  const parent = elementParent(element);
  if (parent === null) return null;
  if (REVISION_CONTAINERS.has(element.name)) {
    if (parent.name === "w:trPr") return "row";
    if (parent.name === "w:rPr" && elementParent(parent)?.name === "w:pPr") return "mark";
    return "content";
  }
  if (isPropertyChange(element.name)) return "property";
  if (isCellMark(element.name)) return "cell";
  return element.name.endsWith("Change") ? "record" : null;
}

export class Resolver {
  private readonly content: XmlElement[] = [];
  private readonly marks: XmlElement[] = [];
  private readonly rows: XmlElement[] = [];
  private readonly properties: XmlElement[] = [];
  private readonly cells: XmlElement[] = [];
  private readonly records: XmlElement[] = [];
  private readonly moveNames = new Set<string>();
  /** Field characters that stay when the dropped content goes; see `fieldNodesToKeep`. */
  private fieldKeep: ReadonlySet<XmlElement> = new Set();

  constructor(
    private readonly index: DocxIndex,
    private readonly accept: boolean,
    private readonly touched: Set<XmlElement>,
  ) {}

  add(group: RevisionGroup): void {
    if (group.moveName !== null) this.moveNames.add(group.moveName);
    for (const member of group.members) {
      switch (placeOf(member.element)) {
        case "content":
          this.content.push(member.element);
          break;
        case "mark":
          this.marks.push(member.element);
          break;
        case "row":
          this.rows.push(member.element);
          break;
        case "property":
          this.properties.push(member.element);
          break;
        case "cell":
          this.cells.push(member.element);
          break;
        case "record":
          this.records.push(member.element);
          break;
        default:
          break;
      }
    }
  }

  /** True when the content of a revision element stays in the document. */
  private keeps(element: XmlElement): boolean {
    return this.accept === (element.name === "w:ins" || element.name === "w:moveTo");
  }

  private dirty(element: XmlElement | null): void {
    if (element === null || !isAttached(this.index, element)) return;
    const block = element.name === "w:tbl" ? element : (closest(element, "w:p") ?? closest(element, "w:tbl"));
    if (block !== null) this.touched.add(block);
    this.index.markDirty(element);
  }

  private resolveContent(element: XmlElement): void {
    const parent = elementParent(element);
    if (parent === null) return;
    const scope = closest(parent, "w:p") ?? parent;
    if (this.keeps(element)) {
      for (const node of [...element.children]) {
        insertBefore(element, node);
        // Text of a restored deletion is ordinary text again.
        if (node.kind === "element" && element.name === "w:del") setContentDeleted(node, false);
      }
      remove(element);
    } else {
      // Bookmarks, comment anchors and the characters of fields that reach outside the removed text stay.
      hoistAnchorsBefore(element, element, { fields: this.fieldKeep });
      remove(element);
      removeEmptyWrappers(parent);
    }
    this.dirty(scope);
  }

  private resolveRow(mark: XmlElement): void {
    const properties = elementParent(mark);
    const row = properties === null ? null : elementParent(properties);
    if (properties === null || row === null) return;
    if (this.keeps(mark)) {
      remove(mark);
      if (!hasElementChildren(properties)) remove(properties);
      this.dirty(row);
      return;
    }
    this.removeRow(row);
  }

  /** Takes a row out of its table, and the table with it when it was the last row. */
  private removeRow(row: XmlElement): void {
    const table = closest(row, "w:tbl");
    if (table === null || tableRows(table).length > 1) {
      const parent = elementParent(row);
      this.dirty(rescueAnchors(row));
      remove(row);
      this.dirty(parent);
      if (table !== null) this.touched.add(table);
      return;
    }
    // The last row takes the table with it.
    const record = this.index.blockOf(table);
    if (record === null) {
      const parent = elementParent(table);
      remove(table);
      this.dirty(parent);
      return;
    }
    const alone = !this.index.blocksIn(record.container).some((entry) => entry.type === "paragraph");
    if (alone) {
      // A story or cell must keep a paragraph.
      const placeholder = createElement("w:p");
      insertBefore(table, placeholder);
      this.index.markDirty(placeholder);
    }
    removeBlock(this.index, this.index.blockOf(table) ?? record);
  }

  /** Resolves `w:cellIns`, `w:cellDel` or `w:cellMerge`. A row that loses its last cell goes with it. */
  private resolveCell(mark: XmlElement): void {
    const properties = elementParent(mark);
    const cell = properties === null ? null : elementParent(properties);
    const table = closest(mark, "w:tbl");
    const goes = cell !== null && mark.name !== "w:cellMerge" && (mark.name === "w:cellIns") !== this.accept;
    // Bookmarks, comment anchors and open fields in a cell that goes move to the nearest paragraph that stays.
    if (goes) this.dirty(rescueAnchors(cell));
    const changed = resolveCellMark(mark, this.accept);
    if (goes && changed !== null && changed.name === "w:tr" && rowCells(changed).length === 0) this.removeRow(changed);
    else this.dirty(changed);
    if (table !== null && isAttached(this.index, table)) this.touched.add(table);
  }

  /**
   * Resolves the paragraph marks, `marks` ordered from the end of the
   * document. A kept mark is removed. A paragraph whose mark goes joins the
   * paragraph after it; a run of such paragraphs is joined in one pass
   * (`joinParagraphChain`), so a long chain of deleted breaks costs linear
   * work. A paragraph whose mark goes with no paragraph after it stays, or
   * goes when it is empty and its container keeps a paragraph without it.
   */
  private resolveMarks(marks: readonly XmlElement[]): void {
    const dropped: XmlElement[] = [];
    const seen = new Set<XmlElement>();
    for (const mark of marks) {
      if (!isAttached(this.index, mark)) continue;
      const paragraph = closest(mark, "w:p");
      if (paragraph === null) continue;
      if (this.keeps(mark)) {
        remove(mark);
        pruneParagraphProps(paragraph);
        this.dirty(paragraph);
      } else if (!seen.has(paragraph)) {
        seen.add(paragraph);
        dropped.push(paragraph);
      }
    }
    if (dropped.length === 0) return;

    // Everything is read from one state of the tree, before the joins change it.
    const byContainer = new Map<XmlElement, BlockRecord[]>();
    const hasText = new Map<XmlElement, boolean>();
    for (const paragraph of dropped) {
      const record = this.index.blockOf(paragraph);
      if (record === null) {
        clearMarkRevisions(paragraph);
        this.dirty(paragraph);
        continue;
      }
      hasText.set(paragraph, this.index.scan(paragraph).text.length > 0);
      if (!byContainer.has(record.container)) byContainer.set(record.container, contentSiblings(this.index, record));
    }
    const textOf = (paragraph: XmlElement): boolean => hasText.get(paragraph) === true;

    for (const siblings of byContainer.values()) {
      // Runs of paragraphs whose marks go, from the end: joining them one by one went from the end too.
      for (let stop = siblings.length; stop > 0; ) {
        const last = siblings[stop - 1] as BlockRecord;
        if (last.type !== "paragraph" || !hasText.has(last.element)) {
          stop -= 1;
          continue;
        }
        let first = stop - 1;
        while (first > 0) {
          const previous = siblings[first - 1] as BlockRecord;
          if (previous.type !== "paragraph" || !hasText.has(previous.element)) break;
          first -= 1;
        }
        const run = siblings.slice(first, stop).map((record) => record.element);
        const after = siblings[stop] ?? null;
        const before = siblings[first - 1] ?? null;
        this.resolveRun(run, after, before, textOf);
        stop = first;
      }
    }
  }

  /** Joins one run of paragraphs whose marks go; `after` and `before` are the blocks around it. */
  private resolveRun(
    run: XmlElement[],
    after: BlockRecord | null,
    before: BlockRecord | null,
    hasText: (paragraph: XmlElement) => boolean,
  ): void {
    for (const paragraph of run) clearMarkRevisions(paragraph);
    let chain = run;
    if (after !== null && after.type === "paragraph") {
      chain = [...run, after.element];
    } else {
      // No paragraph follows: an empty paragraph goes when something else is left around it.
      let end = run.length - 1;
      while (end >= 0) {
        const paragraph = run[end] as XmlElement;
        this.dirty(paragraph);
        if (sectionBreakOf(paragraph) !== null || hasText(paragraph)) break;
        const previousIsParagraph = end > 0 || (before !== null && before.type === "paragraph");
        if (after === null && !previousIsParagraph) break;
        const parent = elementParent(paragraph);
        // Bookmarks, comment anchors and open fields in it move to the nearest paragraph that stays.
        this.dirty(rescueAnchors(paragraph));
        remove(paragraph);
        this.dirty(parent);
        end -= 1;
      }
      chain = run.slice(0, end + 1);
    }
    if (chain.length < 2) return;
    const parents = new Set<XmlElement>();
    for (const paragraph of chain) {
      const parent = elementParent(paragraph);
      if (parent !== null) parents.add(parent);
    }
    const survivor = joinParagraphChain(chain, hasText);
    for (const parent of parents) this.dirty(parent);
    this.dirty(survivor);
    this.touched.add(survivor);
  }

  run(): void {
    const { index } = this;
    // The order of the paragraphs before anything moves: marks are resolved from the end of the document.
    const order = index.flow.order;
    const position = (mark: XmlElement): number => {
      const paragraph = closest(mark, "w:p");
      return paragraph === null ? -1 : (order.get(paragraph) ?? -1);
    };
    const marks = this.marks.map((mark) => ({ mark, at: position(mark) })).sort((a, b) => b.at - a.at);

    this.fieldKeep = fieldNodesToKeep(this.content.filter((element) => !this.keeps(element) && isAttached(index, element)));
    for (const element of this.content) if (isAttached(index, element)) this.resolveContent(element);
    for (const element of this.properties) {
      if (isAttached(index, element)) this.dirty(resolvePropertyChange(element, this.accept));
    }
    for (const element of this.records) {
      if (!isAttached(index, element)) continue;
      const parent = elementParent(element);
      remove(element);
      this.dirty(parent);
    }
    for (const element of this.cells) if (isAttached(index, element)) this.resolveCell(element);
    for (const element of this.rows) if (isAttached(index, element)) this.resolveRow(element);
    this.resolveMarks(marks.map(({ mark }) => mark));
    if (this.moveNames.size > 0) this.removeMoveMarkers(this.moveNames);
  }

  /** Removes the range markers of the named moves, or of every move. */
  removeMoveMarkers(names?: ReadonlySet<string>): void {
    const found: XmlElement[] = [];
    for (const slot of this.index.store.list()) {
      if (slot.kind === "styles" || slot.kind === "numbering" || slot.kind === "theme" || slot.kind === "settings") continue;
      const stack: XmlElement[] = [slot.doc.root];
      for (let guard = 0; stack.length > 0 && guard < 5_000_000; guard++) {
        const element = stack.pop() as XmlElement;
        if (MOVE_MARKERS.has(element.name)) {
          found.push(element);
          continue;
        }
        // Markers sit between blocks and between runs, never inside a run.
        if (element.name === "w:r") continue;
        for (const node of element.children) if (node.kind === "element") stack.push(node);
      }
    }
    const ids = new Set<string>();
    if (names !== undefined) {
      for (const marker of found) {
        const name = attr(marker, "w:name");
        const id = attr(marker, "w:id");
        if (name !== null && id !== null && names.has(name)) ids.add(`${marker.name.includes("From") ? "from" : "to"}:${id}`);
      }
    }
    const parents = new Set<XmlElement>();
    for (const marker of found) {
      const key = `${marker.name.includes("From") ? "from" : "to"}:${attr(marker, "w:id") ?? ""}`;
      if (names !== undefined && !ids.has(key)) continue;
      const parent = elementParent(marker);
      remove(marker);
      if (parent !== null) parents.add(parent);
    }
    for (const parent of parents) this.dirty(parent);
  }
}
