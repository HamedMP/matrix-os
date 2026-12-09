import { fileExtension } from "./file-presentation";

/** F-5 preview kinds. */
export type FilePreviewKind = "image" | "markdown" | "text" | "csv" | "pdf" | "video" | "audio" | "none";

const KINDS: Readonly<Record<string, FilePreviewKind>> = {
  png: "image", jpg: "image", jpeg: "image", gif: "image", webp: "image", svg: "image",
  md: "markdown", markdown: "markdown",
  txt: "text", log: "text", json: "text", ts: "text", tsx: "text", js: "text", jsx: "text", py: "text", rs: "text", go: "text",
  sh: "text", yml: "text", yaml: "text", toml: "text", css: "text", html: "text", xml: "text", sql: "text",
  csv: "csv", tsv: "csv",
  pdf: "pdf",
  mp4: "video", webm: "video", mov: "video",
  mp3: "audio", wav: "audio", m4a: "audio", ogg: "audio",
};

export function filePreviewKind(name: string): FilePreviewKind {
  return KINDS[fileExtension(name)] ?? "none";
}

export const PREVIEW_MAX_BYTES: Readonly<Record<FilePreviewKind, number>> = {
  image: 20 * 1024 * 1024, markdown: 1024 * 1024, text: 1024 * 1024, csv: 5 * 1024 * 1024,
  pdf: 50 * 1024 * 1024, video: 50 * 1024 * 1024, audio: 50 * 1024 * 1024, none: 0,
};

export const CSV_PREVIEW_MAX_ROWS = 5_000;
export const CSV_PREVIEW_MAX_COLUMNS = 64;

/**
 * A bounded CSV/TSV table (F-5): at most 5,000 rows and 64 columns, with
 * `truncated` set when more existed so the UI can say "Showing first 5,000".
 */
export function parseCsvPreview(source: string, separator: "," | "\t" = ","): { rows: string[][]; truncated: boolean } {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  let truncated = false;
  const pushCell = () => {
    if (row.length < CSV_PREVIEW_MAX_COLUMNS) row.push(cell);
    else truncated = true;
    cell = "";
  };
  for (let index = 0; index < source.length; index += 1) {
    const character = source[index]!;
    if (character === '"') {
      if (quoted && source[index + 1] === '"') { cell += '"'; index += 1; }
      else quoted = !quoted;
    } else if (!quoted && character === separator) {
      pushCell();
    } else if (!quoted && (character === "\n" || character === "\r")) {
      if (character === "\r" && source[index + 1] === "\n") index += 1;
      pushCell();
      if (rows.length >= CSV_PREVIEW_MAX_ROWS) { truncated = true; return { rows, truncated }; }
      rows.push(row);
      row = [];
    } else {
      cell += character;
    }
  }
  if (cell || row.length > 0) {
    pushCell();
    if (rows.length >= CSV_PREVIEW_MAX_ROWS) truncated = true;
    else rows.push(row);
  }
  return { rows, truncated };
}
