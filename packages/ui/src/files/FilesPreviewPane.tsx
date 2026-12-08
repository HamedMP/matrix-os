"use client";

import { useEffect, useState } from "react";
import type { FileEntry } from "@matrix-os/contracts";
import { fileExtension, fileKindLabel, formatFileSize } from "./file-presentation";
import type { FilesComputer } from "./files-provider";

const TEXT_PREVIEW_BYTES = 64 * 1024;
const TEXT_EXTENSIONS = new Set(["md", "txt", "json", "csv", "ts", "tsx", "js", "jsx", "py", "rs", "go", "sh", "yml", "yaml", "toml", "css", "html", "log"]);
const IMAGE_EXTENSIONS = new Set(["png", "jpg", "jpeg", "gif", "webp", "svg"]);

/**
 * The preview pane next to the list (36.1). B1 shows the file's facts plus a
 * bounded text or image preview; full previews and Quick Look arrive in B2.
 */
export function FilesPreviewPane({ computer, path, entry, onOpen }: { computer: FilesComputer; path: string; entry: FileEntry; onOpen: () => void }) {
  const ext = fileExtension(entry.name);
  const rawUrl = computer.provider?.rawUrl?.(path) ?? null;
  const canText = entry.type === "file" && TEXT_EXTENSIONS.has(ext) && rawUrl !== null;
  const [text, setText] = useState<{ path: string; value: string } | null>(null);

  useEffect(() => {
    if (!canText || !rawUrl) return;
    const controller = new AbortController();
    void (async () => {
      try {
        const response = await fetch(rawUrl, { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]), cache: "no-store" });
        if (!response.ok || !response.body) return;
        const reader = response.body.getReader();
        const chunks: Uint8Array[] = [];
        let bytes = 0;
        while (bytes < TEXT_PREVIEW_BYTES) {
          const { done, value } = await reader.read();
          if (done || !value) break;
          chunks.push(value);
          bytes += value.byteLength;
        }
        await reader.cancel().catch((cancelError: unknown) => {
          console.warn("[files] Preview stream cancel failed:", cancelError instanceof Error ? cancelError.name : "UnknownError");
        });
        const merged = new Uint8Array(Math.min(bytes, TEXT_PREVIEW_BYTES));
        let offset = 0;
        for (const chunk of chunks) {
          const slice = chunk.subarray(0, merged.length - offset);
          merged.set(slice, offset);
          offset += slice.byteLength;
          if (offset >= merged.length) break;
        }
        if (!controller.signal.aborted) setText({ path, value: new TextDecoder().decode(merged) });
      } catch (error: unknown) {
        if (controller.signal.aborted) return;
        console.warn("[files] Preview failed:", error instanceof Error ? error.name : "UnknownError");
      }
    })();
    return () => controller.abort();
  }, [canText, path, rawUrl]);

  return (
    <aside aria-label={`Preview of ${entry.name}`} className="flex w-[300px] shrink-0 flex-col gap-2 overflow-y-auto border-l p-4" style={{ borderColor: "var(--border-subtle, rgba(0,0,0,.08))" }}>
      <p className="truncate text-[15px] font-semibold">{entry.name}</p>
      <p className="text-[12px] opacity-60">{fileKindLabel(entry)} · {formatFileSize(entry.size, entry.type)} · {computer.name}</p>
      {IMAGE_EXTENSIONS.has(ext) && rawUrl ? (
        <img src={rawUrl} alt={entry.name} className="max-h-[240px] w-full rounded-md object-contain" />
      ) : canText && text?.path === path ? (
        <pre className="max-h-[320px] overflow-auto whitespace-pre-wrap rounded-md p-3 text-[12px]" style={{ background: "var(--bg-hover, rgba(0,0,0,.04))" }}>{text.value}</pre>
      ) : null}
      <button type="button" className="self-start rounded-md border px-3 py-1 text-[13px]" onClick={onOpen}>
        {entry.type === "directory" ? "Open folder" : "Open"}
      </button>
    </aside>
  );
}
