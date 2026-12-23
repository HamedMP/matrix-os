import { chatAttachmentPart, type ChatAttachmentReference, type ComposerAttachment } from "@/lib/chat-attachments";
import { removeChatAttachment, uploadChatAttachment } from "@/lib/requests";
import type { RequestToken } from "@/lib/requests/http";

/**
 * The message parts that name these attachments on the computer. Throws when
 * one cannot be sent there, before anything of it leaves the phone.
 */
export function attachmentParts(
  attachments: readonly ComposerAttachment[],
  { gatewayUrl, userId }: { gatewayUrl: string; userId: string | null | undefined },
): ChatAttachmentReference[] {
  if (attachments.some(({ matrixSource }) => matrixSource
    && (matrixSource.gatewayUrl !== gatewayUrl || matrixSource.userId !== userId))) {
    throw new Error("Choose the Matrix file again on this computer.");
  }
  const parts = attachments.flatMap((attachment) => chatAttachmentPart(attachment) ?? []);
  if (parts.length !== attachments.length) throw new Error("Attachment cannot be sent.");
  return parts;
}

/**
 * Uploads a message's attachments and resolves to the places of those this
 * call put on the computer. An attachment found already in place came from an
 * earlier try, whose turn the computer may have admitted, so it is not among
 * them and is never removed. When an upload fails, the ones this call did put
 * there are removed again: no message names them.
 */
export async function uploadAttachments(
  token: RequestToken,
  gatewayUrl: string,
  attachments: readonly ComposerAttachment[],
): Promise<string[]> {
  const uploads = await Promise.allSettled(
    attachments.map((attachment) => uploadChatAttachment(token, gatewayUrl, attachment)),
  );
  const created = uploads.flatMap((upload) => (
    upload.status === "fulfilled" && upload.value.created ? [upload.value.path] : []
  ));
  const failed = uploads.find((upload) => upload.status === "rejected");
  if (!failed) return created;
  await removeUploads(token, gatewayUrl, created);
  throw failed.reason;
}

/** Best effort: an upload left behind is cleared by the computer in time. */
export async function removeUploads(token: RequestToken, gatewayUrl: string, paths: readonly string[]): Promise<void> {
  const removals = await Promise.allSettled(paths.map((path) => removeChatAttachment(token, gatewayUrl, path)));
  if (removals.some((removal) => removal.status === "rejected")) {
    console.warn("[chat] an unused attachment upload could not be removed");
  }
}
