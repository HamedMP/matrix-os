import React from "react";
import { CheckCircle2 } from "lucide-react";
import type { ChatGptUploadState } from "./use-chatgpt-upload.js";

/** 81.10 progress and result for a ChatGPT export upload: polite live region, cancel while running. */
export function ChatGptExportStatus({ state, onCancel, onOpenChats }: {
  state: ChatGptUploadState; onCancel: () => void; onOpenChats?: () => void;
}) {
  if (state.phase === "idle") return null;
  const running = state.phase === "uploading" || state.phase === "importing";
  return <div className="matrix-import-export-status" role="status" aria-live="polite" data-phase={state.phase}>
    {state.phase === "uploading" ? <p>Sending to your computer… {state.percent}%</p> : null}
    {state.phase === "importing" ? <p>Reading conversations on your computer… {state.imported} imported</p> : null}
    {state.phase === "done" ? <p><CheckCircle2 size={16} aria-hidden="true"/> Imported {state.result.imported} {state.result.imported === 1 ? "chat" : "chats"}
      {state.result.deduplicated ? `, ${state.result.deduplicated} already imported` : ""}{state.result.failed ? `, ${state.result.failed} could not be read` : ""}.</p> : null}
    {state.phase === "error" ? <p role="alert">{state.message}</p> : null}
    {running ? <button type="button" className="matrix-import-text-button" onClick={onCancel}>Cancel</button> : null}
    {state.phase === "done" && onOpenChats && state.result.imported > 0 ? <button type="button" className="matrix-import-text-button" onClick={onOpenChats}>Open Chat</button> : null}
  </div>;
}
