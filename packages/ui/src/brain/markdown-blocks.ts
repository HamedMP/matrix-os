/**
 * A small, safe Markdown subset for the Brain note view (Figma A1). Pure: text in, plain data out.
 * Nothing here produces HTML; the view renders these nodes as React elements only.
 */

/** `at` is the node's offset in its text: a stable React key among siblings. */
export type InlineNode = { at: number } & (
  | { t: "text"; text: string }
  | { t: "code"; text: string }
  | { t: "bold"; children: InlineNode[] }
  | { t: "italic"; children: InlineNode[] }
  | { t: "wiki"; target: string; label: string }
  | { t: "link"; href: string; children: InlineNode[] }
  | { t: "tag"; tag: string });

/** One source line of a paragraph or quote. */
export interface InlineLine { line: number; inline: InlineNode[] }

export interface ListItem {
  /** 0-based source line, so a task toggle edits exactly that line. */
  line: number;
  inline: InlineNode[];
  task: { checked: boolean } | null;
}

/** `line` is the block's first source line: a stable React key. */
export type Block = { line: number } & (
  | { kind: "properties"; entries: Array<[string, string]> }
  | { kind: "heading"; level: 1 | 2 | 3; inline: InlineNode[] }
  | { kind: "paragraph"; lines: InlineLine[] }
  | { kind: "list"; ordered: boolean; items: ListItem[] }
  | { kind: "quote"; lines: InlineLine[] }
  | { kind: "code"; text: string }
  | { kind: "rule" });

const MAX_BLOCKS = 2_000;
const MAX_INLINE_DEPTH = 3;
const LIST_ITEM = /^\s*(?:[-*+]|\d{1,9}[.)])\s+(.*)$/;
const ORDERED = /^\s*\d{1,9}[.)]\s/;
const TASK = /^\[([ xX])\]\s+(.*)$/;
const HEADING = /^(#{1,6})\s+(.*?)\s*#*\s*$/;
const FENCE = /^\s*(```|~~~)/;

/** Removes HTML comments (Brain's markers like `<!-- matrix:derived -->` and capture ids); they never render. */
function stripComments(lines: string[]): string[] {
  const out: string[] = [];
  let inComment = false;
  for (const raw of lines) {
    let line = raw;
    let result = "";
    while (line.length > 0) {
      if (inComment) {
        const end = line.indexOf("-->");
        if (end === -1) { line = ""; break; }
        line = line.slice(end + 3);
        inComment = false;
      } else {
        const start = line.indexOf("<!--");
        if (start === -1) { result += line; break; }
        result += line.slice(0, start);
        line = line.slice(start + 4);
        inComment = true;
      }
    }
    // A line that held only a comment disappears; text around a comment stays.
    if (result.trim() === "" && raw.trim() !== "") out.push("\u0000");
    else out.push(result.replace(/\s+$/, ""));
  }
  return out;
}

function parseFrontmatter(lines: string[]): { entries: Array<[string, string]>; end: number } | null {
  if (lines[0]?.trim() !== "---") return null;
  const close = lines.findIndex((line, i) => i > 0 && line.trim() === "---");
  if (close === -1) return null;
  const entries: Array<[string, string]> = [];
  let listKey: string | null = null;
  for (const line of lines.slice(1, close).slice(0, 100)) {
    const item = /^\s+-\s+(.*)$/.exec(line);
    if (item && listKey) {
      const last = entries.at(-1)!;
      last[1] = last[1] ? `${last[1]}, ${unquote(item[1]!)}` : unquote(item[1]!);
      continue;
    }
    const pair = /^([A-Za-z0-9_ -]{1,64}):\s*(.*)$/.exec(line);
    if (!pair) { listKey = null; continue; }
    const key = pair[1]!.trim();
    const value = pair[2]!.trim();
    const inline = /^\[(.*)\]$/.exec(value);
    entries.push([key, inline ? inline[1]!.split(",").map((part) => unquote(part.trim())).filter(Boolean).join(", ") : unquote(value)]);
    listKey = value === "" ? key : null;
  }
  return { entries, end: close + 1 };
}

function unquote(value: string): string {
  return value.replace(/^["'](.*)["']$/, "$1").trim();
}

/** Only http(s) URLs become links; anything else (javascript:, data:, file:) stays text. */
export function safeHref(raw: string): string | null {
  try {
    const url = new URL(raw);
    return url.protocol === "http:" || url.protocol === "https:" ? url.href : null;
  } catch (error: unknown) {
    if (error instanceof TypeError) return null;
    throw error;
  }
}

/** `Folder/Note.md#heading` → `Folder/Note`; the link target the surface resolves. */
export function wikiTarget(raw: string): string {
  return (raw.split("#")[0] ?? "").trim().replace(/\.md$/i, "");
}

type Built = InlineNode extends infer N ? (N extends { at: number } ? Omit<N, "at"> : never) : never;
type Matcher = { re: RegExp; build(match: RegExpExecArray, depth: number): Built | null };

const MATCHERS: Matcher[] = [
  { re: /`([^`\n]+)`/y, build: (m) => ({ t: "code", text: m[1]! }) },
  {
    re: /\[\[([^\[\]\n|]{1,300})(?:\|([^\[\]\n]{1,300}))?\]\]/y,
    build: (m) => {
      const target = wikiTarget(m[1]!);
      return target ? { t: "wiki", target, label: (m[2] ?? m[1]!).trim() } : null;
    },
  },
  {
    re: /\[([^\]\n]{1,300})\]\(([^()\s]{1,2000})\)/y,
    build: (m, depth) => {
      const href = safeHref(m[2]!);
      return href ? { t: "link", href, children: parseInline(m[1]!, depth + 1) } : null;
    },
  },
  { re: /https?:\/\/[^\s<>()\]]+[^\s<>()\].,;:!?'"]/y, build: (m) => { const href = safeHref(m[0]); return href ? { t: "link", href, children: [{ t: "text", text: m[0], at: 0 }] } : null; } },
  { re: /\*\*(?=\S)([^\n]*?\S)\*\*(?!\*)/y, build: (m, depth) => ({ t: "bold", children: parseInline(m[1]!, depth + 1) }) },
  { re: /__(?=\S)([^\n]*?\S)__/y, build: (m, depth) => ({ t: "bold", children: parseInline(m[1]!, depth + 1) }) },
  { re: /\*(?=\S)([^*\n]*?\S)\*/y, build: (m, depth) => ({ t: "italic", children: parseInline(m[1]!, depth + 1) }) },
  { re: /_(?=\S)([^_\n]*?\S)_(?![\p{L}\p{N}])/uy, build: (m, depth) => ({ t: "italic", children: parseInline(m[1]!, depth + 1) }) },
];
const TAG = /#([\p{L}\p{N}_][\p{L}\p{N}_/-]{0,63})/uy;

/** Inline Markdown to nodes. Unmatched syntax stays literal text, so nothing is ever lost. */
export function parseInline(text: string, depth = 0): InlineNode[] {
  if (depth > MAX_INLINE_DEPTH) return [{ t: "text", text, at: 0 }];
  const nodes: InlineNode[] = [];
  let buffer = "";
  let bufferAt = 0;
  const flush = () => { if (buffer) { nodes.push({ t: "text", text: buffer, at: bufferAt }); buffer = ""; } };
  let i = 0;
  outer: while (i < text.length) {
    const char = text[i]!;
    if ("`[*_h".includes(char)) {
      for (const matcher of MATCHERS) {
        matcher.re.lastIndex = i;
        const match = matcher.re.exec(text);
        if (!match) continue;
        const node = matcher.build(match, depth);
        if (!node) continue;
        flush();
        nodes.push({ ...node, at: i } as InlineNode);
        i += match[0].length;
        continue outer;
      }
    }
    if (char === "#" && (i === 0 || /[\s(]/.test(text[i - 1]!))) {
      TAG.lastIndex = i;
      const match = TAG.exec(text);
      if (match) {
        flush();
        nodes.push({ t: "tag", tag: match[1]!, at: i });
        i += match[0].length;
        continue;
      }
    }
    if (!buffer) bufferAt = i;
    buffer += char;
    i++;
  }
  flush();
  return nodes;
}

/** Note text to blocks. Bounded: at most 2,000 blocks; the rest is rendered as one paragraph of text. */
export function parseBlocks(content: string): Block[] {
  const source = content.replace(/\r\n?/g, "\n").split("\n");
  const blocks: Block[] = [];
  let start = 0;
  const front = parseFrontmatter(source);
  if (front) {
    if (front.entries.length > 0) blocks.push({ kind: "properties", entries: front.entries, line: 0 });
    start = front.end;
  }
  const lines = stripComments(source);
  let i = start;
  while (i < lines.length && blocks.length < MAX_BLOCKS) {
    const line = lines[i]!;
    if (line === "\u0000" || line.trim() === "") { i++; continue; }
    const first = i;
    if (FENCE.test(line)) {
      const fence = FENCE.exec(line)![1]!;
      const body: string[] = [];
      i++;
      while (i < lines.length && !lines[i]!.trimStart().startsWith(fence)) { body.push(source[i]!); i++; }
      i++;
      blocks.push({ kind: "code", text: body.join("\n"), line: first });
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading) {
      blocks.push({ kind: "heading", level: Math.min(3, heading[1]!.length) as 1 | 2 | 3, inline: parseInline(heading[2]!), line: first });
      i++;
      continue;
    }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) { blocks.push({ kind: "rule", line: first }); i++; continue; }
    if (LIST_ITEM.test(line)) {
      const ordered = ORDERED.test(line);
      const items: ListItem[] = [];
      while (i < lines.length && LIST_ITEM.test(lines[i]!) && ORDERED.test(lines[i]!) === ordered) {
        const body = LIST_ITEM.exec(lines[i]!)![1]!;
        const task = TASK.exec(body);
        items.push({ line: i, inline: parseInline(task ? task[2]! : body), task: task ? { checked: task[1] !== " " } : null });
        i++;
      }
      blocks.push({ kind: "list", ordered, items, line: first });
      continue;
    }
    if (/^\s*>/.test(line)) {
      const quoted: InlineLine[] = [];
      while (i < lines.length && /^\s*>/.test(lines[i]!)) { quoted.push({ line: i, inline: parseInline(lines[i]!.replace(/^\s*>\s?/, "")) }); i++; }
      blocks.push({ kind: "quote", lines: quoted, line: first });
      continue;
    }
    const paragraph: InlineLine[] = [];
    while (i < lines.length) {
      const next = lines[i]!;
      if (next === "\u0000" || next.trim() === "" || FENCE.test(next) || HEADING.test(next) || LIST_ITEM.test(next) || /^\s*>/.test(next)) break;
      paragraph.push({ line: i, inline: parseInline(next.trim()) });
      i++;
    }
    blocks.push({ kind: "paragraph", lines: paragraph, line: first });
  }
  if (i < lines.length) blocks.push({ kind: "paragraph", line: i, lines: [{ line: i, inline: [{ t: "text", text: lines.slice(i).join(" ").slice(0, 20_000), at: 0 }] }] });
  return blocks;
}

/**
 * Flips the task checkbox on one source line (`- [ ]` ↔ `- [x]`) and leaves every other byte alone.
 * Returns the content unchanged when that line is not a task item.
 */
export function toggleTaskLine(content: string, line: number): string {
  const lines = content.split("\n");
  const target = lines[line];
  if (target === undefined) return content;
  const match = /^(\s*(?:[-*+]|\d{1,9}[.)])\s+)\[([ xX])\]/.exec(target);
  if (!match) return content;
  const flipped = match[2] === " " ? "x" : " ";
  lines[line] = `${match[1]}[${flipped}]${target.slice(match[0].length)}`;
  return lines.join("\n");
}

/** Unique wiki-link targets in a note, in first-seen order (bounded). */
export function wikiTargets(content: string, limit = 30): string[] {
  const seen = new Map<string, string>();
  for (const match of content.matchAll(/\[\[([^\[\]\n|]{1,300})(?:\|[^\[\]\n]{1,300})?\]\]/g)) {
    const target = wikiTarget(match[1]!);
    const key = target.toLowerCase();
    if (target && !seen.has(key)) seen.set(key, target);
    if (seen.size >= limit) break;
  }
  return [...seen.values()];
}
