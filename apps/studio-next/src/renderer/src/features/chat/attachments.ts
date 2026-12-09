import { MAX_AGENT_ATTACHMENT_BYTES } from "@matrix-os/contracts";
import { useCallback, useEffect, useRef, useState } from "react";
import { notify } from "@/platform/notifications";
import { chatErrorMessage, type AttachmentReference, type ChatApi } from "./api";

/**
 * Composer attachments: the paperclip, paste and drop add files; each uploads at once to the
 * computer (temporary/desktop-chat, swept by the gateway) and becomes an attachment part of the
 * next turn. Removing one before sending deletes the upload. At most 8 per turn, 10 MB each.
 */
export const MAX_ATTACHMENTS = 8;

export interface PendingAttachment {
  id: string;
  name: string;
  size: number;
  image: boolean;
  state: "uploading" | "ready" | "failed";
  reference?: AttachmentReference;
}

/** Which kind a file is sent as, given what the harness accepts; null when it accepts neither. */
export function attachmentKind(mime: string, accepted: readonly string[]): "image" | "file" | null {
  if (mime.startsWith("image/") && accepted.includes("image")) return "image";
  return accepted.includes("file") ? "file" : null;
}

export function sizeLabel(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** Splits picked files into what fits (count and size limits) and how many were refused. */
export function admitFiles(files: readonly File[], already: number): { admitted: File[]; tooBig: number; overCount: number } {
  const admitted: File[] = [];
  let tooBig = 0;
  let overCount = 0;
  for (const file of files) {
    if (file.size > MAX_AGENT_ATTACHMENT_BYTES) { tooBig += 1; continue; }
    if (already + admitted.length >= MAX_ATTACHMENTS) { overCount += 1; continue; }
    admitted.push(file);
  }
  return { admitted, tooBig, overCount };
}

export function useAttachments(api: ChatApi, accepted: readonly string[]) {
  const [items, setItems] = useState<PendingAttachment[]>([]);
  const itemsRef = useRef(items);
  itemsRef.current = items;
  const apiRef = useRef(api);
  apiRef.current = api;

  const add = useCallback((files: readonly File[]) => {
    if (files.length === 0) return;
    if (!accepted.includes("file") && !accepted.includes("image")) {
      notify({ tone: "info", title: "This model can't take files", body: "Pick another model to attach." });
      return;
    }
    const { admitted, tooBig, overCount } = admitFiles(files, itemsRef.current.length);
    if (tooBig) notify({ tone: "warning", title: tooBig === 1 ? "A file is over 10 MB" : `${tooBig} files are over 10 MB`, body: "They weren't attached." });
    if (overCount) notify({ tone: "warning", title: `Up to ${MAX_ATTACHMENTS} files per message` });
    for (const file of admitted) {
      const id = globalThis.crypto.randomUUID();
      const kind = attachmentKind(file.type, accepted);
      setItems((current) => [...current, { id, name: file.name || "Attachment", size: file.size, image: kind === "image", state: "uploading" }]);
      apiRef.current.uploadAttachment(file, file.name || "Attachment").then(
        (reference) => {
          const fixed = kind === "image" || reference.kind !== "image" ? reference : { ...reference, kind: "file" as const };
          setItems((current) => {
            // Removed while it uploaded: delete the orphan.
            if (!current.some((item) => item.id === id)) {
              void apiRef.current.deleteAttachment(fixed.ownerReference ?? "").catch((error: unknown) => console.warn("[chat] orphan upload not removed", error instanceof Error ? error.name : "UnknownError"));
              return current;
            }
            return current.map((item) => (item.id === id ? { ...item, state: "ready", reference: fixed } : item));
          });
        },
        (error: unknown) => {
          console.warn("[chat] attachment upload failed", error instanceof Error ? error.name : "UnknownError");
          setItems((current) => current.map((item) => (item.id === id ? { ...item, state: "failed" } : item)));
          notify({ tone: "error", title: `Couldn't attach ${file.name || "the file"}`, body: chatErrorMessage(error) });
        },
      );
    }
  }, [accepted]);

  const remove = useCallback((id: string) => {
    const item = itemsRef.current.find((candidate) => candidate.id === id);
    setItems((current) => current.filter((candidate) => candidate.id !== id));
    const path = item?.reference?.ownerReference;
    if (path) void apiRef.current.deleteAttachment(path).catch((error: unknown) => console.warn("[chat] upload not removed", error instanceof Error ? error.name : "UnknownError"));
  }, []);

  /** Sent: the uploads now belong to the turn, so they are not deleted. */
  const clear = useCallback(() => setItems([]), []);
  const restore = useCallback((previous: PendingAttachment[]) => setItems(previous), []);

  // Leaving the chat with unsent uploads removes them.
  useEffect(() => () => {
    for (const item of itemsRef.current) {
      const path = item.reference?.ownerReference;
      if (path) void apiRef.current.deleteAttachment(path).catch((error: unknown) => console.warn("[chat] upload not removed", error instanceof Error ? error.name : "UnknownError"));
    }
  }, []);

  const uploading = items.some((item) => item.state === "uploading");
  const parts = items.flatMap((item) => (item.state === "ready" && item.reference ? [item.reference] : []));
  return { items, add, remove, clear, restore, uploading, parts };
}
