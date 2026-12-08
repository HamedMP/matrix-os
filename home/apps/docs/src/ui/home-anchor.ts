/**
 * The Continue anchor of the Docs home (spec 2788 HOME-3): where the owner
 * left a document, as "Background, paragraph 7", and the way back to it.
 */
import type { BlockId, DocxDocument } from "../../../_shared/office-engine/index";
import type { OfficeHomeAnchor } from "../../../_shared/matrix-os";

const MAX_LABEL = 120;
const MAX_HEADING = 80;

/** The anchor of a body block: its index among the body blocks and the heading above it. Null outside the body. */
/** A paragraph position on the office home (the Continue card's anchor). */
export type ParagraphAnchor = Extract<OfficeHomeAnchor, { kind: "paragraph" }>;

export function paragraphAnchor(document: DocxDocument, blockId: BlockId): ParagraphAnchor | null {
  const blocks = document.getView().body.blocks;
  let heading: string | null = null;
  let sinceHeading = 0;
  for (let index = 0; index < blocks.length; index++) {
    const block = blocks[index];
    if (block === undefined) continue;
    if (block.type === "paragraph" && block.style.headingLevel > 0 && block.text.trim() !== "") {
      heading = block.text.trim().slice(0, MAX_HEADING);
      sinceHeading = 0;
    } else {
      sinceHeading++;
    }
    if (block.id !== blockId) continue;
    const label = heading && sinceHeading > 0 ? `${heading}, paragraph ${sinceHeading}` : heading ?? `Paragraph ${index + 1}`;
    return { kind: "paragraph", index, label: label.slice(0, MAX_LABEL) };
  }
  return null;
}

/** The block at an anchor's index, or null when the document no longer has that many blocks. */
export function anchorBlockId(document: DocxDocument, index: number): BlockId | null {
  return document.getView().body.blocks[index]?.id ?? null;
}

/** What Resume asks the opened document to do (Figma H.1 "Resume" and "Open the Assistant"). */
export interface ResumeRequest {
  paragraph: number | null;
  assistant: boolean;
}
