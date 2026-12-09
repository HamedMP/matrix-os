/**
 * A tiny, safe Markdown reader for the Files preview (36.1): headings, paragraphs, lists and code.
 * It returns plain blocks (never HTML), so file content can never inject markup.
 */
export type MarkdownBlock =
  | { kind: "h1" | "h2" | "h3"; text: string }
  | { kind: "p"; text: string }
  | { kind: "li"; text: string }
  | { kind: "code"; text: string };

const MAX_BLOCKS = 60;

/** Inline marks are dropped to their text: **b**, *i*, `code`, [label](url). */
export function plainInline(text: string): string {
  return text
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/(\*\*|__)(.+?)\1/g, "$2")
    .replace(/(\*|_)(.+?)\1/g, "$2")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/<[^>]+>/g, "")
    .trim();
}

export function parseMarkdown(source: string): MarkdownBlock[] {
  const blocks: MarkdownBlock[] = [];
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  let paragraph: string[] = [];
  let code: string[] | null = null;
  const flush = () => {
    if (paragraph.length) blocks.push({ kind: "p", text: plainInline(paragraph.join(" ")) });
    paragraph = [];
  };
  for (const line of lines) {
    if (blocks.length >= MAX_BLOCKS) break;
    if (code) {
      if (/^\s*```/.test(line)) { blocks.push({ kind: "code", text: code.join("\n") }); code = null; } else code.push(line);
      continue;
    }
    if (/^\s*```/.test(line)) { flush(); code = []; continue; }
    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading) {
      flush();
      const level = heading[1]!.length;
      blocks.push({ kind: level === 1 ? "h1" : level === 2 ? "h2" : "h3", text: plainInline(heading[2]!) });
      continue;
    }
    const item = /^\s*(?:[-*+]|\d+[.)])\s+(.*)$/.exec(line);
    if (item) { flush(); blocks.push({ kind: "li", text: plainInline(item[1]!) }); continue; }
    if (!line.trim()) { flush(); continue; }
    paragraph.push(line.trim());
  }
  if (code) blocks.push({ kind: "code", text: code.join("\n") });
  flush();
  return blocks.slice(0, MAX_BLOCKS);
}
