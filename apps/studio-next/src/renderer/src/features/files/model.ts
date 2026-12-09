/** Pure Files / Browser / Office helpers: paths, kinds, sizes, times, sort and history. No I/O. */

export interface EntryLike { name: string; type: "file" | "directory" }

/** Home-relative join: no leading slash, one separator. */
export function joinPath(dir: string, name: string): string {
  const left = dir.replace(/\/+$/, "");
  const right = name.replace(/^\/+/, "");
  return left ? `${left}/${right}` : right;
}

export function parentPath(path: string): string {
  const at = path.replace(/\/+$/, "").lastIndexOf("/");
  return at <= 0 ? "" : path.slice(0, at);
}

export function baseName(path: string): string {
  const trimmed = path.replace(/\/+$/, "");
  return trimmed.slice(trimmed.lastIndexOf("/") + 1);
}

export function breadcrumbs(path: string): Array<{ label: string; path: string }> {
  const parts = path.split("/").filter(Boolean);
  return parts.map((label, index) => ({ label, path: parts.slice(0, index + 1).join("/") }));
}

export function extensionOf(name: string): string {
  const at = name.lastIndexOf(".");
  return at <= 0 ? "" : name.slice(at + 1).toLowerCase();
}

const KINDS: Record<string, string> = {
  md: "Markdown", mdx: "Markdown", markdown: "Markdown",
  json: "JSON", jsonl: "JSON",
  pdf: "PDF",
  png: "Image", jpg: "Image", jpeg: "Image", gif: "Image", webp: "Image", svg: "Image", avif: "Image",
  csv: "CSV", tsv: "CSV",
  txt: "Text", log: "Text",
  docx: "Document", doc: "Document",
  xlsx: "Spreadsheet", xls: "Spreadsheet",
  pptx: "Presentation",
  zip: "Archive", gz: "Archive", tgz: "Archive", tar: "Archive",
  ts: "TypeScript", tsx: "TypeScript", js: "JavaScript", mjs: "JavaScript", py: "Python", sh: "Shell", rs: "Rust", go: "Go",
  html: "HTML", css: "CSS", yaml: "YAML", yml: "YAML", toml: "TOML",
  mp4: "Video", mov: "Video", webm: "Video", mp3: "Audio", wav: "Audio",
};

export function kindOf(entry: EntryLike): string {
  if (entry.type === "directory") return "Folder";
  const ext = extensionOf(entry.name);
  if (!ext) return "File";
  return KINDS[ext] ?? ext.toUpperCase();
}

export type PreviewKind = "markdown" | "text" | "image" | "pdf" | "none";
const TEXT = new Set(["json", "jsonl", "txt", "log", "csv", "tsv", "ts", "tsx", "js", "mjs", "py", "sh", "rs", "go", "html", "css", "yaml", "yml", "toml", "env", "gitignore"]);
const IMAGE = new Set(["png", "jpg", "jpeg", "gif", "webp", "svg", "avif"]);

export function previewKindOf(name: string): PreviewKind {
  const ext = extensionOf(name);
  if (ext === "md" || ext === "mdx" || ext === "markdown") return "markdown";
  if (IMAGE.has(ext)) return "image";
  if (ext === "pdf") return "pdf";
  if (TEXT.has(ext) || !ext) return "text";
  return "none";
}

export function formatSize(bytes: number | undefined): string {
  if (bytes === undefined) return "—";
  const kb = bytes / 1024;
  if (kb < 1000) return `${Math.round(kb)} KB`;
  const mb = kb / 1024;
  if (mb < 1000) return `${Number(mb.toFixed(mb < 10 ? 1 : 0))} MB`;
  const gb = mb / 1024;
  return `${Number(gb.toFixed(gb < 10 ? 1 : 0))} GB`;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const DAY_MS = 86_400_000;
const pad = (value: number) => String(value).padStart(2, "0");

/** "Dec 7 17:40" within three days, "Nov 30" this year, "Mar 2, 2025" before. */
export function formatModified(iso: string | undefined, now: Date = new Date()): string {
  if (!iso) return "";
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return "";
  const date = `${MONTHS[at.getMonth()]} ${at.getDate()}`;
  if (now.getTime() - at.getTime() < 3 * DAY_MS) return `${date} ${pad(at.getHours())}:${pad(at.getMinutes())}`;
  if (at.getFullYear() === now.getFullYear()) return date;
  return `${date}, ${at.getFullYear()}`;
}

/** Office home times (Figma H.1): "just now", "2h ago", "yesterday", "Mon", "Dec 2". */
export function relativeTime(iso: string | null | undefined, now: Date = new Date()): string {
  if (!iso) return "";
  const at = new Date(iso);
  const diff = now.getTime() - at.getTime();
  if (Number.isNaN(diff)) return "";
  if (diff < 60_000) return "just now";
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}m ago`;
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  if (at.getTime() >= startOfToday) return `${Math.floor(diff / 3_600_000)}h ago`;
  if (at.getTime() >= startOfToday - DAY_MS) return "yesterday";
  if (at.getTime() >= startOfToday - 6 * DAY_MS) return DAYS[at.getDay()]!;
  return `${MONTHS[at.getMonth()]} ${at.getDate()}`;
}

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

/** Folders first, then names in natural order (a2 before a10). */
export function sortEntries<T extends EntryLike>(entries: readonly T[]): T[] {
  return [...entries].sort((left, right) => {
    if (left.type !== right.type) return left.type === "directory" ? -1 : 1;
    return collator.compare(left.name, right.name);
  });
}

export interface History { stack: string[]; index: number }
const HISTORY_MAX = 100;

export const initialHistory = (path: string): History => ({ stack: [path], index: 0 });

export function historyPush(history: History, path: string): History {
  if (history.stack[history.index] === path) return history;
  const stack = [...history.stack.slice(0, history.index + 1), path].slice(-HISTORY_MAX);
  return { stack, index: stack.length - 1 };
}

export const historyBack = (history: History): History => (history.index > 0 ? { ...history, index: history.index - 1 } : history);
export const historyForward = (history: History): History =>
  history.index < history.stack.length - 1 ? { ...history, index: history.index + 1 } : history;

/** A single new name inside the current folder: no separators, no dot-dot, not blank. */
export function validChildName(name: string): boolean {
  const trimmed = name.trim();
  return trimmed.length > 0 && trimmed.length <= 255 && !/[/\\\0]/.test(trimmed) && trimmed !== "." && trimmed !== "..";
}

export type OfficeApp = "docs" | "sheets";
export function officeAppFor(name: string): OfficeApp | null {
  const ext = extensionOf(name);
  if (ext === "docx" || ext === "doc") return "docs";
  if (ext === "xlsx" || ext === "xls" || ext === "csv") return "sheets";
  return null;
}
