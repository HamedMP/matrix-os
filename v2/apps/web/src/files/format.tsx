import { extensionOf, viewerFor, type FileEntry } from "@mos/contracts";
import {
  File,
  FileCode,
  FileImage,
  FileMusic,
  FileText,
  FileVideo,
  Folder,
  Globe,
  Link2Off,
  type LucideIcon,
} from "lucide-react";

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

const icons: Readonly<Record<ReturnType<typeof viewerFor>, LucideIcon>> = {
  markdown: FileText,
  image: FileImage,
  html: Globe,
  pdf: FileText,
  audio: FileMusic,
  video: FileVideo,
  text: FileCode,
  other: File,
};

export const EntryIcon = ({ entry }: { readonly entry: FileEntry }) => {
  if (entry.kind === "folder") return <Folder aria-hidden="true" />;
  if (entry.kind === "symlink") return <Link2Off aria-hidden="true" />;
  const Icon = icons[viewerFor(entry.mime)];
  return <Icon aria-hidden="true" />;
};
