import type { ChangeSet } from "@codemirror/state";
import { fileBlobUrl } from "@/lib/file-blob";
import { readBoundedFileBlob } from "@/lib/read-bounded-file-blob";

const MAX_EDITOR_FILE_BYTES = 2 * 1024 * 1024;

export function editorText(content: string): string {
  return content.replace(/\r\n?/g, "\n");
}

// CodeMirror offsets count each line separator as one character. Copy untouched
// spans from the original body and map only the ranges edited in this transaction.
export function applyEditorChanges(body: string, changes: ChangeSet): string {
  const defaultSeparator = body.match(/\r\n|\r|\n/)?.[0] ?? "\n";
  const crlf = /\r\n/g;
  let nextCrLf = crlf.exec(body);
  let extraCharacters = 0;
  let cursor = 0;
  const parts: string[] = [];

  // ChangeSet visits ranges in increasing order, so one scan can translate them.
  function bodyOffset(offset: number): number {
    while (nextCrLf && nextCrLf.index - extraCharacters < offset) {
      extraCharacters += 1;
      nextCrLf = crlf.exec(body);
    }
    return offset + extraCharacters;
  }

  function append(part: string) {
    if (!part) return;
    const previous = parts.at(-1);
    // Joining a lone CR directly to an LF would turn two editor lines into one.
    parts.push(previous?.endsWith("\r") && part.startsWith("\n") ? "\r" + part : part);
  }

  changes.iterChanges((from, to, _newFrom, _newTo, text) => {
    const start = bodyOffset(from);
    const end = bodyOffset(to);
    const replacedSeparators = body.slice(start, end).match(/\r\n|\r|\n/g) ?? [];
    append(body.slice(cursor, start));
    text.toString().split("\n").forEach((line, index) => {
      if (index > 0) append(replacedSeparators[index - 1] ?? defaultSeparator);
      append(line);
    });
    cursor = end;
  });
  append(body.slice(cursor));
  return parts.join("");
}

export function editorFileErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message === "FileTooLarge") return "Editor can only open or save files up to 2 MB.";
  if (error instanceof Error && error.message === "NotTextFile") return "Editor can only open UTF-8 text files.";
  return fallback;
}

function fileRevision(response: Response): string {
  const revision = response.headers.get("etag");
  if (!revision) throw new Error("FileRevisionUnavailable");
  return revision;
}

export async function readEditorFile(path: string, gatewayUrl: string, signal: AbortSignal) {
  const response = await fetch(fileBlobUrl(path, gatewayUrl), {
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
  });
  if (response.status === 413) throw new Error("FileTooLarge");
  const data = await readBoundedFileBlob(response, MAX_EDITOR_FILE_BYTES);
  try {
    const content = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(await data.arrayBuffer());
    if (!content.includes("\0")) return { body: content, revision: fileRevision(response) };
  } catch (error: unknown) {
    if (!(error instanceof TypeError)) throw error;
  }
  throw new Error("NotTextFile");
}

export async function writeEditorFile(
  path: string,
  gatewayUrl: string,
  content: string,
  condition: { revision: string } | { overwrite: true },
  signal: AbortSignal,
): Promise<string> {
  signal.throwIfAborted();
  if (new TextEncoder().encode(content).byteLength > MAX_EDITOR_FILE_BYTES) throw new Error("FileTooLarge");
  const overwrite = "overwrite" in condition;
  const headers = new Headers({ "Content-Type": "text/plain; charset=utf-8" });
  if (!overwrite) headers.set("If-Match", condition.revision);
  const response = await fetch(fileBlobUrl(path, gatewayUrl) + (overwrite ? "&force=true" : ""), {
    method: "PUT",
    body: content,
    headers,
    redirect: "error",
    signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
  });
  if (response.status === 413) throw new Error("FileTooLarge");
  if (response.status === 412) throw new Error("FileChanged");
  if (!response.ok) throw new Error("FileUnavailable");
  return fileRevision(response);
}
