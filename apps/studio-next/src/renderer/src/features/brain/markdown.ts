/**
 * A small, safe Markdown reader for Brain notes (A1): headings, paragraphs, bullets, task lists,
 * fenced code, `code`, **bold**, [[wikilinks]] and [links](https://…). It returns plain data;
 * the view renders React text nodes, never HTML, so a note can't inject markup.
 */

export type Inline =
  | { kind: "text"; text: string }
  | { kind: "bold"; text: string }
  | { kind: "code"; text: string }
  | { kind: "wikilink"; target: string; label: string }
  | { kind: "link"; href: string; label: string };

export type Block =
  | { kind: "heading"; level: 1 | 2 | 3; inlines: Inline[] }
  | { kind: "task"; done: boolean; line: number; inlines: Inline[] }
  | { kind: "bullet"; inlines: Inline[] }
  | { kind: "paragraph"; inlines: Inline[] }
  | { kind: "code"; text: string }
  | { kind: "properties"; pairs: Array<[string, string]> };

const INLINE = /(\*\*[^*]+\*\*|`[^`]+`|\[\[[^\]]+\]\]|\[[^\]]+\]\((?:https?:\/\/|mailto:)[^)\s]+\))/g;

export function parseInline(source: string): Inline[] {
  const out: Inline[] = [];
  let last = 0;
  for (const match of source.matchAll(INLINE)) {
    const token = match[0];
    const at = match.index ?? 0;
    if (at > last) out.push({ kind: "text", text: source.slice(last, at) });
    if (token.startsWith("**")) out.push({ kind: "bold", text: token.slice(2, -2) });
    else if (token.startsWith("`")) out.push({ kind: "code", text: token.slice(1, -1) });
    else if (token.startsWith("[[")) {
      const [target = "", label] = token.slice(2, -2).split("|");
      out.push({ kind: "wikilink", target: target.trim(), label: (label ?? target).trim() });
    } else {
      const close = token.indexOf("](");
      out.push({ kind: "link", label: token.slice(1, close), href: token.slice(close + 2, -1) });
    }
    last = at + token.length;
  }
  if (last < source.length) out.push({ kind: "text", text: source.slice(last) });
  return out;
}

export function parseMarkdown(source: string): Block[] {
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  const blocks: Block[] = [];
  let index = 0;
  // Front matter (--- key: value ---) shows as the property strip at the end of A1.
  const pairs: Array<[string, string]> = [];
  if (lines[0] === "---") {
    const end = lines.indexOf("---", 1);
    if (end > 0) {
      for (const line of lines.slice(1, end)) {
        const colon = line.indexOf(":");
        if (colon > 0) pairs.push([line.slice(0, colon).trim(), line.slice(colon + 1).trim()]);
      }
      index = end + 1;
    }
  }
  let paragraph: string[] = [];
  const flush = () => {
    if (paragraph.length) blocks.push({ kind: "paragraph", inlines: parseInline(paragraph.join(" ")) });
    paragraph = [];
  };
  for (; index < lines.length; index += 1) {
    const line = lines[index]!;
    if (line.startsWith("```")) {
      flush();
      const body: string[] = [];
      index += 1;
      while (index < lines.length && !lines[index]!.startsWith("```")) body.push(lines[index++]!);
      blocks.push({ kind: "code", text: body.join("\n") });
      continue;
    }
    const heading = /^(#{1,3})\s+(.*)$/.exec(line);
    const task = /^\s*[-*]\s+\[( |x|X)\]\s+(.*)$/.exec(line);
    const bullet = /^\s*[-*]\s+(.*)$/.exec(line);
    if (heading) { flush(); blocks.push({ kind: "heading", level: heading[1]!.length as 1 | 2 | 3, inlines: parseInline(heading[2]!) }); }
    else if (task) { flush(); blocks.push({ kind: "task", done: task[1] !== " ", line: index, inlines: parseInline(task[2]!) }); }
    else if (bullet) { flush(); blocks.push({ kind: "bullet", inlines: parseInline(bullet[1]!) }); }
    else if (line.trim() === "") flush();
    else paragraph.push(line.trim());
  }
  flush();
  if (pairs.length) blocks.push({ kind: "properties", pairs });
  return blocks;
}

/** Flips the task checkbox on one source line; other lines stay byte-for-byte the same. */
export function toggleTask(source: string, line: number): string {
  const lines = source.split("\n");
  const current = lines[line];
  if (current === undefined) return source;
  lines[line] = current.replace(/\[( |x|X)\]/, (box) => (box === "[ ]" ? "[x]" : "[ ]"));
  return lines.join("\n");
}

/** "Projects/Trip to Lisbon.md" -> "Trip to Lisbon". */
export function noteTitle(path: string): string {
  const name = path.split("/").pop() ?? path;
  return name.replace(/\.md$/i, "");
}

/** "Projects/Trip to Lisbon.md" -> "Projects / Trip to Lisbon" for the header breadcrumb. */
export function breadcrumb(path: string): string {
  return path.replace(/\.md$/i, "").split("/").join(" / ");
}

/** The first heading wins as the page title; otherwise the file name. */
export function titleFor(path: string, blocks: readonly Block[]): { title: string; body: Block[] } {
  const first = blocks[0];
  if (first?.kind === "heading" && first.level === 1) {
    return { title: first.inlines.map((inline) => ("text" in inline ? inline.text : inline.label)).join(""), body: blocks.slice(1) };
  }
  return { title: noteTitle(path), body: [...blocks] };
}

/** A safe new note path in a folder: trims, drops path characters, adds .md. Null when nothing is left. */
export function newNotePath(folder: string, name: string): string | null {
  const clean = name.replace(/[\\/:*?"<>|#^[\]]/g, " ").replace(/\s+/g, " ").trim().slice(0, 120);
  if (!clean || clean.startsWith(".")) return null;
  return folder ? `${folder}/${clean}.md` : `${clean}.md`;
}

/** Local calendar date as YYYY-MM-DD (the daily note's name). */
export function localDate(now = new Date()): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/** "2h ago", "3d ago", or a short date. */
export function editedAgo(iso: string, now = Date.now()): string {
  const at = Date.parse(iso);
  if (Number.isNaN(at)) return "";
  const minutes = Math.max(0, Math.round((now - at) / 60_000));
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.round(hours / 24);
  if (days < 7) return `${days}d ago`;
  return new Date(at).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}
