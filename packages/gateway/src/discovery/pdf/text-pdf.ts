/**
 * A small text-only PDF 1.4 writer for Discover reports (R32): A4 pages, the two standard
 * Helvetica faces (no embedded fonts), WinAnsi text, word wrap and page breaks. No
 * dependency, no files on disk: a report renders from its immutable snapshot on request.
 */
export type PdfBlock = { kind: "h1" | "h2" | "p" | "li" | "muted"; text: string };

const PAGE = { width: 595, height: 842, margin: 56 } as const;
const STYLE: Record<PdfBlock["kind"], { size: number; bold: boolean; before: number; indent: number }> = {
  h1: { size: 20, bold: true, before: 0, indent: 0 },
  h2: { size: 14, bold: true, before: 14, indent: 0 },
  p: { size: 11, bold: false, before: 6, indent: 0 },
  li: { size: 11, bold: false, before: 3, indent: 14 },
  muted: { size: 9, bold: false, before: 4, indent: 0 },
};
export const PDF_LIMITS = { pagesMax: 50, blocksMax: 2_000, blockTextMax: 2_000 } as const;

/** Characters WinAnsi has outside Latin-1; everything else above 255 becomes "?". */
const WIN_ANSI: Record<string, number> = { "—": 151, "–": 150, "‘": 145, "’": 146, "“": 147, "”": 148, "…": 133, "•": 149, "€": 128, "™": 153 };

function encode(text: string): number[] {
  const out: number[] = [];
  for (const ch of text.normalize("NFC")) {
    const code = ch.codePointAt(0)!;
    const mapped = WIN_ANSI[ch] ?? (code >= 32 && code <= 255 && code !== 127 ? code : code === 9 ? 32 : 63);
    if (mapped === 40 || mapped === 41 || mapped === 92) out.push(92);
    out.push(mapped);
  }
  return out;
}

/** Helvetica's average advance is about half the font size; a conservative 0.55 keeps lines inside the margin. */
function wrap(text: string, size: number, width: number): string[] {
  const maxChars = Math.max(10, Math.floor(width / (size * 0.55)));
  const lines: string[] = [];
  for (const paragraph of text.split(/\r?\n/)) {
    let line = "";
    for (const word of paragraph.split(/\s+/).filter(Boolean)) {
      for (let piece = word; piece.length; piece = piece.slice(maxChars)) {
        const chunk = piece.slice(0, maxChars);
        if (!line) line = chunk;
        else if (line.length + 1 + chunk.length <= maxChars) line += ` ${chunk}`;
        else { lines.push(line); line = chunk; }
      }
    }
    lines.push(line);
  }
  return lines;
}

export function renderTextPdf(blocks: readonly PdfBlock[], title: string): Buffer {
  const pages: number[][] = [];
  let page: number[] = [];
  let y = PAGE.height - PAGE.margin;
  const text = (s: string) => page.push(...Buffer.from(s, "latin1"));
  const newPage = () => { pages.push(page); page = []; y = PAGE.height - PAGE.margin; };
  for (const block of blocks.slice(0, PDF_LIMITS.blocksMax)) {
    const style = STYLE[block.kind];
    const width = PAGE.width - PAGE.margin * 2 - style.indent;
    const lines = wrap(block.text.slice(0, PDF_LIMITS.blockTextMax), style.size, width);
    y -= style.before;
    lines.forEach((line, i) => {
      const leading = style.size * 1.35;
      if (y - leading < PAGE.margin) {
        if (pages.length + 1 >= PDF_LIMITS.pagesMax) return;
        newPage();
      }
      y -= leading;
      const prefix = block.kind === "li" && i === 0 ? "• " : block.kind === "li" ? "  " : "";
      const gray = block.kind === "muted" ? "0.45 g " : "0 g ";
      text(`BT ${gray}/${style.bold ? "F2" : "F1"} ${style.size} Tf ${PAGE.margin + style.indent} ${y.toFixed(1)} Td (`);
      page.push(...encode(prefix + line));
      text(") Tj ET\n");
    });
  }
  pages.push(page);

  const objects: Buffer[] = [];
  const add = (body: Buffer | string) => objects.push(typeof body === "string" ? Buffer.from(body, "latin1") : body);
  const pageIds = pages.map((_, i) => 5 + i * 2);
  add("<< /Type /Catalog /Pages 2 0 R >>");
  add(`<< /Type /Pages /Count ${pages.length} /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] >>`);
  add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>");
  add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>");
  for (const [i, content] of pages.entries()) {
    add(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE.width} ${PAGE.height}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${pageIds[i]! + 1} 0 R >>`);
    const stream = Buffer.from(content);
    add(Buffer.concat([Buffer.from(`<< /Length ${stream.length} >>\nstream\n`, "latin1"), stream, Buffer.from("\nendstream", "latin1")]));
  }
  const info = objects.length + 1;
  add(Buffer.concat([Buffer.from("<< /Title (", "latin1"), Buffer.from(encode(title.slice(0, 200))), Buffer.from(") /Producer (Matrix OS) >>", "latin1")]));

  const chunks: Buffer[] = [Buffer.from("%PDF-1.4\n%\xe2\xe3\xcf\xd3\n", "latin1")];
  let offset = chunks[0]!.length;
  const offsets: number[] = [];
  objects.forEach((body, i) => {
    offsets.push(offset);
    const chunk = Buffer.concat([Buffer.from(`${i + 1} 0 obj\n`, "latin1"), body, Buffer.from("\nendobj\n", "latin1")]);
    chunks.push(chunk);
    offset += chunk.length;
  });
  const xref = [`xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`, ...offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`)].join("");
  chunks.push(Buffer.from(`${xref}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R /Info ${info} 0 R >>\nstartxref\n${offset}\n%%EOF\n`, "latin1"));
  return Buffer.concat(chunks);
}
