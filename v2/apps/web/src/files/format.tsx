import { extensionOf, mimeForName, viewerFor, type FileEntry } from "@mos/contracts";
import { FileIcon, type FileIconKind } from "@mos/ui/components/file-icon";

const units = ["KB", "MB", "GB", "TB"];

export const formatSize = (entry: FileEntry) => {
  if (entry.kind !== "file") return "—";
  if (entry.size < 1000) return `${entry.size} B`;
  let value = entry.size / 1000;
  let unit = 0;
  while (value >= 1000 && unit < units.length - 1) {
    value /= 1000;
    unit++;
  }
  return `${value >= 10 || unit === 0 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`;
};

const sameYear = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});
const otherYear = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", year: "numeric" });

export const formatModified = (iso: string, now = new Date()) => {
  const date = new Date(iso);
  return (date.getFullYear() === now.getFullYear() ? sameYear : otherYear).format(date).replace(",", "");
};

const codeKinds: Readonly<Record<string, string>> = {
  "application/json": "JSON",
  "text/csv": "CSV",
  "text/tab-separated-values": "TSV",
  "text/yaml": "YAML",
  "text/x-toml": "TOML",
  "text/xml": "XML",
  "text/css": "CSS",
  "text/javascript": "JavaScript",
  "text/x-typescript": "TypeScript",
  "text/x-python": "Python",
  "text/x-rust": "Rust",
  "text/x-go": "Go",
  "text/x-shellscript": "Shell script",
  "text/plain": "Text",
};

const viewerKinds = {
  markdown: "Markdown",
  image: "Image",
  html: "HTML",
  pdf: "PDF",
  audio: "Audio",
  video: "Video",
} as const;

export const kindLabel = (entry: FileEntry): string => {
  if (entry.kind === "folder") return "Folder";
  if (entry.kind === "symlink") return "Link";
  const viewer = viewerFor(entry.mime);
  if (viewer !== "text" && viewer !== "other") return viewerKinds[viewer];
  const code = entry.mime === undefined ? undefined : codeKinds[entry.mime];
  if (code !== undefined) return code;
  if (viewer === "text") return "Code";
  const extension = extensionOf(entry.name);
  return extension ? `${extension.toUpperCase().slice(0, 8)} file` : "Document";
};

const archives = new Set(["zip", "gz", "tgz", "tar", "rar", "7z", "bz2", "xz", "zst", "dmg", "iso"]);
const sheets = new Set(["csv", "tsv", "xls", "xlsx", "numbers", "ods"]);
const slides = new Set(["key", "ppt", "pptx", "odp"]);
const documents = new Set(["doc", "docx", "pages", "odt", "rtf"]);
const apps = new Set([
  "app",
  "exe",
  "msi",
  "dmg",
  "pkg",
  "deb",
  "rpm",
  "appimage",
  "bin",
  "so",
  "dylib",
  "dll",
  "wasm",
]);
const codeLabels: Readonly<Record<string, string>> = {
  ts: "TS",
  tsx: "TSX",
  js: "JS",
  jsx: "JSX",
  mjs: "JS",
  cjs: "JS",
  json: "JSON",
  jsonc: "JSON",
  py: "PY",
  rs: "RS",
  go: "GO",
  rb: "RB",
  java: "JAVA",
  c: "C",
  h: "H",
  cpp: "C++",
  swift: "SWFT",
  sql: "SQL",
  sh: "SH",
  css: "CSS",
  yaml: "YAML",
  yml: "YAML",
  toml: "TOML",
  xml: "XML",
};

const viewerKind: Readonly<Record<ReturnType<typeof viewerFor>, FileIconKind>> = {
  markdown: "markdown",
  image: "image",
  html: "web",
  pdf: "pdf",
  audio: "audio",
  video: "video",
  text: "code",
  other: "document",
};

const iconFor = (name: string, mime: string | undefined): { kind: FileIconKind; label?: string } => {
  const extension = extensionOf(name);
  if (sheets.has(extension)) return { kind: "sheet" };
  if (archives.has(extension)) return { kind: "archive" };
  if (slides.has(extension)) return { kind: "slides" };
  if (documents.has(extension)) return { kind: "document" };
  if (apps.has(extension)) return { kind: "app" };
  if (mime === "application/pdf") return { kind: "pdf", label: "PDF" };
  const viewer = viewerFor(mime);
  if (viewer === "text") {
    const label = codeLabels[extension];
    if (label !== undefined) return { kind: "code", label };
    return { kind: "text" };
  }
  return { kind: viewerKind[viewer] };
};

type EntryIconProps = { readonly entry: FileEntry; readonly large?: boolean };

export const EntryIcon = ({ entry, large = false }: EntryIconProps) => {
  if (entry.kind === "folder") return <FileIcon kind="folder" />;
  if (entry.kind === "symlink") return <FileIcon kind="link" />;
  const icon = iconFor(entry.name, entry.mime);
  return <FileIcon kind={icon.kind} {...(large && icon.label ? { label: icon.label } : {})} />;
};

export const fileLabel = (path: string) => path.slice(path.lastIndexOf("/") + 1) || path;

export const fileIcon = (path: string) => {
  const name = fileLabel(path);
  return <FileIcon kind={iconFor(name, mimeForName(name)).kind} />;
};

export const detailedKind = (entry: FileEntry): string => {
  const kind = kindLabel(entry);
  const extension = extensionOf(entry.name).toUpperCase();
  if (entry.kind !== "file" || extension === "") return kind;
  const viewer = viewerFor(entry.mime);
  if (viewer === "image" || viewer === "audio" || viewer === "video") return `${extension} ${kind.toLowerCase()}`;
  return kind;
};

const fullDate = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

export const formatFullDate = (iso: string) => fullDate.format(new Date(iso));
