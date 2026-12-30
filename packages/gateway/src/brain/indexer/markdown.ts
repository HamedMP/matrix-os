/** Deterministic Markdown facts the index needs: title, aliases, wiki links and tags. No I/O. */

export const BRAIN_MAX_LINKS_PER_NOTE = 2_000;
export const BRAIN_INDEX_BODY_MAX_BYTES = 65_536;

export interface ParsedNote {
  title: string;
  aliases: string[];
  /** Normalized link targets (see `normalizeTarget`: a path when qualified, a name when bare), deduplicated, in first-seen order. */
  links: string[];
  tags: string[];
  /** Frontmatter as flat key → string pairs (lists joined by ", "). */
  properties: Record<string, string>;
}

/** A vault path or link target without leading slashes or the `.md` suffix: `Projects/Launch.md` → `Projects/Launch`. */
function withoutExtension(path: string): string {
  return path.trim().replace(/^\/+/, "").replace(/\.md$/i, "").trim();
}

/**
 * What a written link names, case-insensitive, without alias, heading or `.md`. A qualified target
 * keeps its folder and names one path (`[[Projects/Launch|plan]]` → `projects/launch`); a bare one
 * is a note name (`[[Launch#goals]]` → `launch`). The index stores this value.
 */
export function normalizeTarget(raw: string): string {
  return withoutExtension(raw.split(/[|#]/)[0] ?? "").toLowerCase();
}

export function noteNameFromPath(path: string): string {
  const leaf = path.split("/").pop() ?? path;
  return leaf.replace(/\.md$/i, "");
}

/** A qualified link to a root note uses ./ to distinguish it from a bare name. */
export function qualifiedLinkTarget(path: string): string {
  const relative = withoutExtension(path);
  return relative.includes("/") ? relative : `./${relative}`;
}

/**
 * The one link resolver: every normalized target that resolves to the note at `path`. Its own path
 * (qualified links), then its file name and title (bare links, shared by same-named notes). A title
 * containing `/` is never a target, because a link written that way names a path. Graph, Backlinks,
 * rename and note-scoped Ask all match stored targets against this list.
 */
export function linkTargetsFor(path: string, title: string): string[] {
  const names = [noteNameFromPath(path), title].map((name) => name.trim().toLowerCase()).filter((name) => name && !name.includes("/"));
  return [...new Set([qualifiedLinkTarget(path).toLowerCase(), ...names])].filter(Boolean);
}

const WIKI_LINK = /\[\[([^\[\]\n]{1,300})\]\]/g;
const TAG = /(^|[\s(])#([\p{L}\p{N}_][\p{L}\p{N}_/-]{0,63})/gu;
const FENCE = /^(```|~~~)/;

function splitFrontmatter(content: string): { frontmatter: string | null; body: string } {
  if (!content.startsWith("---\n") && !content.startsWith("---\r\n")) return { frontmatter: null, body: content };
  const end = content.indexOf("\n---", 4);
  if (end === -1) return { frontmatter: null, body: content };
  const after = content.indexOf("\n", end + 4);
  return { frontmatter: content.slice(content.indexOf("\n") + 1, end), body: after === -1 ? "" : content.slice(after + 1) };
}

function parseFrontmatter(raw: string | null): Record<string, string | string[]> {
  const result: Record<string, string | string[]> = {};
  if (!raw) return result;
  let listKey: string | null = null;
  for (const line of raw.split(/\r?\n/).slice(0, 200)) {
    const item = /^\s+-\s+(.*)$/.exec(line);
    if (item && listKey) {
      const current = result[listKey];
      result[listKey] = [...(Array.isArray(current) ? current : []), unquote(item[1]!)];
      continue;
    }
    const pair = /^([A-Za-z0-9_-]{1,64}):\s*(.*)$/.exec(line);
    if (!pair) { listKey = null; continue; }
    const [, key, value] = pair as unknown as [string, string, string];
    if (value === "") { listKey = key; result[key] = []; continue; }
    listKey = null;
    const inline = /^\[(.*)\]$/.exec(value);
    result[key] = inline ? inline[1]!.split(",").map((part) => unquote(part.trim())).filter(Boolean) : unquote(value);
  }
  return result;
}

function unquote(value: string): string {
  return value.replace(/^["'](.*)["']$/, "$1").trim();
}

/** Text outside fenced and inline code, where links and tags count. */
function proseLines(body: string): string[] {
  const lines: string[] = [];
  let inFence = false;
  for (const line of body.split(/\r?\n/)) {
    if (FENCE.test(line.trimStart())) { inFence = !inFence; continue; }
    if (!inFence) lines.push(line.replace(/`[^`]*`/g, ""));
  }
  return lines;
}

export function parseNote(path: string, content: string): ParsedNote {
  const { frontmatter, body } = splitFrontmatter(content);
  const meta = parseFrontmatter(frontmatter);
  const properties: Record<string, string> = {};
  for (const [key, value] of Object.entries(meta)) properties[key] = Array.isArray(value) ? value.join(", ") : value;
  const aliasesRaw = meta.aliases ?? meta.alias;
  const aliases = (Array.isArray(aliasesRaw) ? aliasesRaw : aliasesRaw ? [aliasesRaw] : []).filter((alias) => alias.length <= 200).slice(0, 20);
  const lines = proseLines(body);
  const heading = lines.find((line) => /^#\s+\S/.test(line));
  const title = (typeof meta.title === "string" && meta.title) || (heading ? heading.replace(/^#\s+/, "").trim() : noteNameFromPath(path));
  const links: string[] = [];
  const seen = new Set<string>();
  const tags = new Set<string>();
  const tagMeta = meta.tags;
  for (const tag of Array.isArray(tagMeta) ? tagMeta : tagMeta ? tagMeta.split(/[,\s]+/) : []) if (tag) tags.add(tag.replace(/^#/, "").toLowerCase());
  for (const line of lines) {
    for (const match of line.matchAll(WIKI_LINK)) {
      const target = normalizeTarget(match[1]!);
      if (!target || seen.has(target) || links.length >= BRAIN_MAX_LINKS_PER_NOTE) continue;
      seen.add(target);
      links.push(target);
    }
    if (/^#{1,6}\s/.test(line)) continue;
    for (const match of line.matchAll(TAG)) if (tags.size < 200) tags.add(match[2]!.toLowerCase());
  }
  return { title: title.slice(0, 300), aliases, links, tags: [...tags], properties };
}

/** Truncates to a UTF-8 byte budget without splitting a code point. */
export function truncateUtf8(value: string, maxBytes: number): string {
  const bytes = Buffer.from(value, "utf8");
  if (bytes.byteLength <= maxBytes) return value;
  let end = maxBytes;
  while (end > 0 && (bytes[end]! & 0xc0) === 0x80) end--;
  return bytes.subarray(0, end).toString("utf8");
}

/** Escapes a term for use inside a RegExp. */
function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Plain-text mentions of `term` outside existing `[[links]]`, code and frontmatter, as character
 * offsets into `content`. Matching is case-insensitive on word boundaries.
 */
/**
 * Character ranges where Markdown text is not prose: frontmatter, fenced code, inline code and,
 * optionally, existing `[[links]]`. Mentions and link rewrites skip these.
 */
function nonProseRanges(content: string, includeLinks: boolean): { bodyStart: number; blocked: Array<[number, number]> } {
  const { frontmatter } = splitFrontmatter(content);
  const bodyStart = frontmatter === null ? 0 : content.indexOf("\n---", 4) + 4;
  const blocked: Array<[number, number]> = [];
  const inline = includeLinks ? /\[\[[^\]\n]*\]\]|`[^`\n]*`/g : /`[^`\n]*`/g;
  for (const match of content.matchAll(inline)) blocked.push([match.index!, match.index! + match[0].length]);
  let fenceStart: number | null = null;
  let offset = 0;
  for (const line of content.split("\n")) {
    if (FENCE.test(line.trimStart())) {
      if (fenceStart === null) fenceStart = offset;
      else { blocked.push([fenceStart, offset + line.length]); fenceStart = null; }
    }
    offset += line.length + 1;
  }
  if (fenceStart !== null) blocked.push([fenceStart, content.length]);
  return { bodyStart, blocked };
}

export function findUnlinkedMentions(content: string, term: string): Array<{ index: number; length: number }> {
  const trimmed = term.trim();
  if (trimmed.length < 2) return [];
  const { bodyStart, blocked } = nonProseRanges(content, true);
  const pattern = new RegExp(`(?<![\\p{L}\\p{N}_])${escapeRegExp(trimmed)}(?![\\p{L}\\p{N}_])`, "giu");
  const mentions: Array<{ index: number; length: number }> = [];
  for (const match of content.matchAll(pattern)) {
    const index = match.index!;
    if (index < bodyStart) continue;
    if (blocked.some(([start, end]) => index >= start && index < end)) continue;
    // Skip headings that are the note's own title line.
    mentions.push({ index, length: match[0].length });
    if (mentions.length >= 500) break;
  }
  return mentions;
}

/** Wraps every unlinked mention of `term` in `[[...]]`, keeping the original casing as an alias when it differs. */
export function linkMentions(content: string, term: string, target: string, displayName = target): { content: string; linked: number } {
  const mentions = findUnlinkedMentions(content, term);
  let result = content;
  for (const mention of [...mentions].reverse()) {
    const original = result.slice(mention.index, mention.index + mention.length);
    const link = original === displayName ? `[[${target}]]` : `[[${target}|${original}]]`;
    result = result.slice(0, mention.index) + link + result.slice(mention.index + mention.length);
  }
  return { content: result, linked: mentions.length };
}

/** Rewrite links that follow this move, preserving aliases, headings and code examples. */
export function rewriteLinks(
  content: string, from: string, to: string,
  options: { title?: string; ambiguous?: ReadonlySet<string>; qualifyDestination?: boolean } = {},
): { content: string; rewritten: number; ambiguousTargets?: string[] } {
  const targets = linkTargetsFor(from, options.title ?? noteNameFromPath(from));
  const newPath = qualifiedLinkTarget(to);
  const newName = noteNameFromPath(to);
  const { bodyStart, blocked } = nonProseRanges(content, false);
  const ambiguousTargets = new Set<string>();
  let rewritten = 0;
  const next = content.replace(WIKI_LINK, (whole, inner: string, index: number) => {
    if (index < bodyStart || blocked.some(([start, end]) => index >= start && index < end)) return whole;
    const target = normalizeTarget(inner);
    if (!targets.includes(target)) return whole;
    if (options.ambiguous?.has(target)) {
      ambiguousTargets.add(target);
      return whole;
    }
    const explicit = target.includes("/");
    const destination = explicit || options.qualifyDestination ? newPath : newName;
    if (normalizeTarget(destination) === target) return whole;
    const written = inner.split(/[|#]/)[0] ?? "";
    rewritten++;
    return `[[${destination}${inner.slice(written.length)}]]`;
  });
  return { content: next, rewritten, ...(ambiguousTargets.size ? { ambiguousTargets: [...ambiguousTargets] } : {}) };
}
