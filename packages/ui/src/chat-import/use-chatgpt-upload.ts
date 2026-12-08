import { useCallback, useEffect, useRef, useState } from "react";
import {
  chatGptUploadErrorCode, EXPORT_IMPORT_PATHS, runChatGptExportUpload, type ChatGptImportResult, type ChatGptUploadTransport,
  type UploadableExportKind,
} from "@matrix-os/contracts/growth";

/** ChatGPT export upload from the import panel (spec 2793 D2, 81.10): progress, result, cancel. */
export type ChatGptUploadState =
  | { phase: "idle" }
  | { phase: "uploading"; percent: number }
  | { phase: "importing"; imported: number }
  | { phase: "done"; result: ChatGptImportResult }
  | { phase: "error"; message: string };

const MESSAGES: Record<string, string> = {
  import_too_large: "That file is too large to import.",
  import_disk_full: "Your computer doesn't have room for this import.",
  import_invalid_archive: "That file isn't a chat export. Choose the export file from your ChatGPT or Claude settings.",
  busy: "Another import is running. Try again when it finishes.",
  cancelled: "Import cancelled.",
  timeout: "Your computer took too long to answer. Try again.",
  source_changed: "The file changed while uploading. Choose it again.",
};

/** Allowlisted copy only; anything else reads as a generic failure. */
export function chatGptUploadMessage(code: string): string {
  return MESSAGES[code] ?? "We couldn't import that file. Try again.";
}

export function useChatGptExportUpload(transport: ChatGptUploadTransport | null) {
  const [state, setState] = useState<ChatGptUploadState>({ phase: "idle" });
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => { controller.current?.abort(); }, [transport]);

  const start = useCallback(async (file: File, kind: UploadableExportKind = "chatgpt_export") => {
    if (!transport || controller.current) return;
    const current = new AbortController();
    controller.current = current;
    setState({ phase: "uploading", percent: 0 });
    try {
      const result = await runChatGptExportUpload({
        size: file.size, transport, signal: current.signal, path: EXPORT_IMPORT_PATHS[kind],
        readPart: async (start, end) => file.slice(start, end),
        onProgress: (progress) => {
          if (current.signal.aborted) return;
          setState(progress.phase === "uploading"
            ? { phase: "uploading", percent: Math.floor((progress.sentBytes / progress.totalBytes) * 100) }
            : { phase: "importing", imported: progress.imported });
        },
      });
      if (current.signal.aborted) return;
      setState(result.state === "done" ? { phase: "done", result } : { phase: "error", message: chatGptUploadMessage(result.errorCode ?? "unavailable") });
    } catch (error: unknown) {
      if (!current.signal.aborted) setState({ phase: "error", message: chatGptUploadMessage(chatGptUploadErrorCode(error)) });
      else setState({ phase: "error", message: chatGptUploadMessage("cancelled") });
    } finally {
      if (controller.current === current) controller.current = null;
    }
  }, [transport]);

  const cancel = useCallback(() => { controller.current?.abort(); }, []);
  return { state, start, cancel };
}
