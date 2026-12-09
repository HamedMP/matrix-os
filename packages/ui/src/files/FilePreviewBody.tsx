"use client";

import { useEffect, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import type { FilesProvider } from "./files-provider";
import { CSV_PREVIEW_MAX_ROWS, filePreviewKind, parseCsvPreview, PREVIEW_MAX_BYTES, type FilePreviewKind } from "./file-preview-model";
import { fileExtension } from "./file-presentation";

type Loaded =
  | { status: "loading" }
  | { status: "none" }
  | { status: "error" }
  | { status: "text"; text: string; truncated: boolean }
  | { status: "csv"; rows: string[][]; truncated: boolean }
  | { status: "url"; url: string };

function usePreviewData(provider: FilesProvider | null, path: string, kind: FilePreviewKind): Loaded {
  const [loaded, setLoaded] = useState<{ key: string; value: Loaded }>({ key: "", value: { status: "loading" } });
  const key = `${path}\u0000${kind}`;

  useEffect(() => {
    if (kind === "none" || !provider?.read) {
      setLoaded({ key, value: { status: "none" } });
      return;
    }
    const controller = new AbortController();
    let objectUrl: string | null = null;
    const maxBytes = PREVIEW_MAX_BYTES[kind];
    void provider.read(path, maxBytes, controller.signal).then(async (blob) => {
      if (controller.signal.aborted) return;
      if (kind === "text" || kind === "markdown") {
        setLoaded({ key, value: { status: "text", text: await blob.text(), truncated: blob.size >= maxBytes } });
      } else if (kind === "csv") {
        const parsed = parseCsvPreview(await blob.text(), fileExtension(path) === "tsv" ? "\t" : ",");
        setLoaded({ key, value: { status: "csv", rows: parsed.rows, truncated: parsed.truncated || blob.size >= maxBytes } });
      } else {
        const typed = kind === "pdf" ? new Blob([blob], { type: "application/pdf" }) : blob;
        objectUrl = URL.createObjectURL(typed);
        setLoaded({ key, value: { status: "url", url: objectUrl } });
      }
    }).catch((error: unknown) => {
      if (controller.signal.aborted) return;
      console.warn("[files] Preview failed:", error instanceof Error ? error.name : "UnknownError");
      setLoaded({ key, value: { status: "error" } });
    });
    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [key, kind, path, provider]);

  return loaded.key === key ? loaded.value : { status: "loading" };
}

/** The content of a file preview (F-5), shared by the preview pane and Quick Look. */
export function FilePreviewBody({ provider, path, name, large = false }: { provider: FilesProvider | null; path: string; name: string; large?: boolean }) {
  const kind = filePreviewKind(name);
  const data = usePreviewData(provider, path, kind);
  const maxHeight = large ? "70vh" : 320;
  if (data.status === "loading") return <p role="status" className="text-[12px] opacity-60">Loading preview…</p>;
  if (data.status === "none") return null;
  if (data.status === "error") return <p role="status" className="text-[12px] opacity-60">No preview for this file.</p>;
  if (data.status === "text" && kind === "markdown") {
    return (
      <div>
        <div data-preview-kind="markdown" data-files-markdown="" className="overflow-auto rounded-lg p-3 text-[12px]" style={{ maxHeight, background: "var(--bg-sunken, rgba(0,0,0,.03))" }}>
          <ReactMarkdown remarkPlugins={[remarkGfm]} skipHtml>{data.text}</ReactMarkdown>
        </div>
        {data.truncated ? <p className="mt-1 text-[11px] opacity-60">Showing the beginning of this file.</p> : null}
      </div>
    );
  }
  if (data.status === "text") {
    return (
      <div>
        <pre data-preview-kind={kind} className="overflow-auto whitespace-pre-wrap rounded-md p-3 text-[12px]" style={{ maxHeight, background: "var(--bg-sunken, rgba(0,0,0,.03))" }}>{data.text}</pre>
        {data.truncated ? <p className="mt-1 text-[11px] opacity-60">Showing the beginning of this file.</p> : null}
      </div>
    );
  }
  if (data.status === "csv") {
    return (
      <div data-preview-kind="csv">
        <div className="overflow-auto rounded-md border" style={{ maxHeight, borderColor: "var(--border-subtle, rgba(0,0,0,.1))" }}>
          <table className="text-[12px]">
            <tbody>
              {data.rows.slice(0, large ? CSV_PREVIEW_MAX_ROWS : 200).map((row, rowIndex) => (
                // Rows have no identity beyond their position in the file.
                // eslint-disable-next-line react/no-array-index-key
                <tr key={rowIndex} className={rowIndex === 0 ? "font-semibold" : undefined}>
                  {row.map((cell, cellIndex) => (
                    // eslint-disable-next-line react/no-array-index-key
                    <td key={cellIndex} className="whitespace-nowrap border-b px-2 py-1" style={{ borderColor: "var(--border-subtle, rgba(0,0,0,.06))" }}>{cell}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {data.truncated ? <p role="status" className="mt-1 text-[11px] opacity-60">Showing first {CSV_PREVIEW_MAX_ROWS.toLocaleString("en-US")} rows</p> : null}
      </div>
    );
  }
  switch (kind) {
    case "image":
      return <img src={data.url} alt={name} className="w-full rounded-md object-contain" style={{ maxHeight }} />;
    case "pdf":
      return <iframe title={name} src={data.url} className="w-full rounded-md border-0" style={{ height: large ? "70vh" : 320 }} />;
    case "video":
      return <video src={data.url} controls className="w-full rounded-md" style={{ maxHeight }} />;
    case "audio":
      return <audio src={data.url} controls className="w-full" />;
    default:
      return null;
  }
}
