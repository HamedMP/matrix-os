import { formatFileSize } from "@/lib/matrix-files";
import type { FilePreview } from "@/lib/requests/file-preview";
import type { FileReadFailure } from "@/lib/requests/files";

export interface FileNoticeText {
  message: string;
  detail: string;
}

/** What to say when a file or folder could not be read. */
export function readFailureNotice(what: "file" | "folder", failure: FileReadFailure): FileNoticeText {
  if (failure === "missing") {
    return { message: `This ${what} could not be found.`, detail: "It may have been moved, renamed or deleted." };
  }
  if (failure === "refused") return { message: `This ${what} could not be opened.`, detail: "Try again in a moment." };
  return { message: "Your computer did not answer.", detail: "Check your connection and try again." };
}

/** What to say of a file that is there but cannot be shown, or that is not there. */
export function unavailableNotice({ reason, size }: Extract<FilePreview, { kind: "unavailable" }>): FileNoticeText {
  if (reason === "missing") return readFailureNotice("file", "missing");
  if (reason === "too-large") {
    return { message: "This file is too large to preview here.", detail: `It is ${formatFileSize(size)}. The limit is 512 KB.` };
  }
  return { message: "This type of file cannot be previewed here.", detail: "Open it on your computer." };
}
