import type { FileEntry } from "@matrix-os/contracts";

const KIND_BY_EXTENSION: Readonly<Record<string, string>> = {
  md: "Markdown", txt: "Text", json: "JSON", csv: "CSV", pdf: "PDF document",
  png: "PNG image", jpg: "JPEG image", jpeg: "JPEG image", gif: "GIF image", webp: "WebP image", svg: "SVG image",
  mp4: "Video", mov: "Video", webm: "Video", mp3: "Audio", wav: "Audio", m4a: "Audio",
  ts: "TypeScript", tsx: "TypeScript", js: "JavaScript", jsx: "JavaScript", py: "Python", rs: "Rust", go: "Go",
  html: "HTML", css: "CSS", sh: "Shell script", yml: "YAML", yaml: "YAML", toml: "TOML",
  zip: "ZIP archive", gz: "Archive", tar: "Archive", docx: "Word document", xlsx: "Spreadsheet", pptx: "Presentation",
};

export function fileExtension(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
}

export function fileKindLabel(entry: Pick<FileEntry, "name" | "type">): string {
  if (entry.type === "directory") return "Folder";
  return KIND_BY_EXTENSION[fileExtension(entry.name)] ?? (fileExtension(entry.name) ? `${fileExtension(entry.name).toUpperCase()} file` : "Document");
}

export function formatFileSize(size: number | undefined, type: FileEntry["type"]): string {
  if (type === "directory" || size === undefined) return "—";
  if (size < 1000) return `${size} bytes`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = size / 1000;
  let unit = 0;
  while (value >= 1000 && unit < units.length - 1) {
    value /= 1000;
    unit += 1;
  }
  return `${value < 10 ? value.toFixed(1) : Math.round(value)} ${units[unit]}`;
}

export function formatModified(value: string | undefined, now = Date.now()): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  const sameDay = new Date(now).toDateString() === date.toDateString();
  return sameDay
    ? `Today, ${date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}`
    : date.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
}

/** Figma 99.1 Folder page dates: "Today 10:12", "Yesterday", "1 Dec" (the user's locale; the year only when it isn't this year). */
export function formatRelativeDay(value: string | undefined, now: number = Date.now()): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  const today = new Date(now);
  const yesterday = new Date(now);
  yesterday.setDate(today.getDate() - 1);
  if (date.toDateString() === today.toDateString()) {
    return `Today ${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
  }
  if (date.toDateString() === yesterday.toDateString()) return "Yesterday";
  return date.toLocaleDateString(undefined, date.getFullYear() === today.getFullYear() ? { day: "numeric", month: "short" } : { day: "numeric", month: "short", year: "numeric" });
}

/** Folders first, then names in natural order. */
export function sortFileEntries(entries: readonly FileEntry[]): FileEntry[] {
  return [...entries].sort((left, right) => {
    if (left.type !== right.type) return left.type === "directory" ? -1 : 1;
    return left.name.localeCompare(right.name, undefined, { numeric: true, sensitivity: "base" });
  });
}

export function joinFilePath(dir: string, name: string): string {
  return dir ? `${dir.replace(/\/+$/, "")}/${name}` : name;
}

export function parentFilePath(path: string): string {
  const trimmed = path.replace(/\/+$/, "");
  const slash = trimmed.lastIndexOf("/");
  return slash === -1 ? "" : trimmed.slice(0, slash);
}

/** Path-bar crumbs; the first crumb is the computer (F-1). */
export function filePathCrumbs(path: string): Array<{ label: string; path: string }> {
  const segments = path.split("/").filter(Boolean);
  return segments.map((segment, index) => ({ label: segment, path: segments.slice(0, index + 1).join("/") }));
}
