import { fileBlobUrl } from "@/lib/file-blob";
import { readBoundedFileBlob } from "@/lib/read-bounded-file-blob";

const MAX_EDITOR_FILE_BYTES = 2 * 1024 * 1024;

export function editorText(content: string): string {
  return content.replace(/\r\n?/g, "\n");
}

export function editorFileBody(content: string, baseline: string): string {
  const hasCrlf = baseline.includes("\r\n");
  const usesCrlf = hasCrlf && !/[\r\n]/.test(baseline.replaceAll("\r\n", ""));
  return usesCrlf ? content.replaceAll("\n", "\r\n") : content;
}

export function editorFileErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message === "FileTooLarge") return "Editor can only open or save files up to 2 MB.";
  if (error instanceof Error && error.message === "NotTextFile") return "Editor can only open UTF-8 text files.";
  return fallback;
}

export async function readEditorFile(path: string, gatewayUrl: string, signal: AbortSignal): Promise<string> {
  const response = await fetch(fileBlobUrl(path, gatewayUrl), {
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
  });
  if (response.status === 413) throw new Error("FileTooLarge");
  const data = await readBoundedFileBlob(response, MAX_EDITOR_FILE_BYTES);
  try {
    const content = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(await data.arrayBuffer());
    if (!content.includes("\0")) return content;
  } catch (error: unknown) {
    if (!(error instanceof TypeError)) throw error;
  }
  throw new Error("NotTextFile");
}

export async function writeEditorFile(path: string, gatewayUrl: string, content: string, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  if (new TextEncoder().encode(content).byteLength > MAX_EDITOR_FILE_BYTES) throw new Error("FileTooLarge");
  const response = await fetch(fileBlobUrl(path, gatewayUrl) + "&force=true", {
    method: "PUT",
    body: content,
    headers: { "Content-Type": "text/plain; charset=utf-8" },
    redirect: "error",
    signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
  });
  if (response.status === 413) throw new Error("FileTooLarge");
  if (!response.ok) throw new Error("FileUnavailable");
}
