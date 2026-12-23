import type { CanonicalChatModelSelection, CanonicalChatTurnAdmissionResponse } from "@matrix-os/contracts";
import { useAuth } from "@clerk/clerk-expo";
import { useMutation, useQueryClient } from "@tanstack/react-query";

import { useCanonicalChatSession } from "@/lib/canonical-chat-session-context";
import { attachmentsTitle, chatAttachmentPart, type ChatAttachmentReference, type ComposerAttachment } from "@/lib/chat-attachments";
import {
  admitChatTurn,
  canonicalChatTitle,
  createChat,
  fetchActiveComputer,
  mobileQueryKeys,
  removeChatAttachment,
  uploadChatAttachment,
} from "@/lib/requests";
import { HOSTED_GATEWAY_URL } from "@/lib/storage";
import { AuthenticatedRequestError, type RequestToken } from "@/lib/requests/http";
import { recoverNewChatAdmission } from "./new-chat-admission-recovery";

interface SendChatMessageInput {
  chatId: string | null;
  /** The active chat's current revision; ignored when chatId is null (a fresh chat starts at revision 0). */
  baseRevision: number;
  /** May be empty when the message is attachments alone. */
  text: string;
  /** Photos and files still on the phone. They are uploaded to the computer before the turn is admitted. */
  attachments?: readonly ComposerAttachment[];
  selection: CanonicalChatModelSelection;
  /** Must be modes the selected instance's `supports` actually declares -- see defaultTurnModes. */
  interactionMode: string;
  permissionMode: string;
  /** Only applied when creating a new chat (chatId is null); the project screen sets it. */
  projectId: string | null;
  /**
   * Idempotency keys for this exact send attempt. The caller must generate
   * these once per logical compose action and reuse the same values across
   * retries of that same attempt -- minting fresh IDs here on every call
   * would defeat server-side idempotent create/admit and let a lost response
   * duplicate the chat and its billed AI run.
   */
  chatRequestId: string;
  turnRequestId: string;
  /**
   * Called with the new chat's id as a draft is bound to it, in the same tick
   * as the bind -- so UI attached to the draft (the optimistically shown
   * message) moves to that chat without a frame where it belongs to neither.
   */
  onChatCreated?: (chatId: string) => void;
}

const NO_ATTACHMENTS: readonly ComposerAttachment[] = [];

/**
 * The message parts that name these attachments on the computer. Throws when
 * one cannot be sent there, before anything of it leaves the phone.
 */
export function attachmentParts(
  attachments: readonly ComposerAttachment[], gatewayUrl: string, userId: string | null | undefined,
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
async function removeUploads(token: RequestToken, gatewayUrl: string, paths: readonly string[]): Promise<void> {
  const removals = await Promise.allSettled(paths.map((path) => removeChatAttachment(token, gatewayUrl, path)));
  if (removals.some((removal) => removal.status === "rejected")) {
    console.warn("[chat] an unused attachment upload could not be removed");
  }
}

export function useSendChatMessage() {
  const queryClient = useQueryClient();
  const { getToken, userId } = useAuth();
  const { bindDraftChatId } = useCanonicalChatSession();

  return useMutation({
    mutationFn: async ({
      chatId,
      baseRevision,
      text,
      attachments = NO_ATTACHMENTS,
      selection,
      interactionMode,
      permissionMode,
      projectId,
      chatRequestId,
      turnRequestId,
      onChatCreated,
    }: SendChatMessageInput) => {
      const token = await getToken();
      if (!token) throw new Error("Not signed in.");
      const computer = await fetchActiveComputer(token);
      if (!computer) throw new Error("Computer unavailable.");
      const gatewayUrl = `${HOSTED_GATEWAY_URL}${computer.gatewayPath}`;
      const references = attachmentParts(attachments, gatewayUrl, userId);
      // Uploaded before the chat is created, so a failed upload leaves no
      // empty chat behind.
      const newUploads = await uploadAttachments(getToken, gatewayUrl, attachments);

      let targetChatId = chatId;
      let revision = baseRevision;
      if (!targetChatId) {
        let record;
        try {
          record = await createChat(getToken, gatewayUrl, {
            clientRequestId: chatRequestId,
            title: text ? canonicalChatTitle(text) : attachmentsTitle(attachments),
            currentSelection: selection,
            ...(projectId ? { projectId } : {}),
          });
        } catch (error: unknown) {
          // This send has asked for no turn yet, and no earlier one named
          // what it has just put on the computer.
          await removeUploads(getToken, gatewayUrl, newUploads);
          throw error;
        }
        targetChatId = record.chat.id;
        revision = record.chat.revision;
        // Deliberately not bound yet: binding here would enable
        // useCanonicalChatDetail for a chat that has zero messages, firing an
        // immediate fetch that can race the post-admission refetch below and
        // (given the 30s staleTime) permanently overwrite it with an empty
        // result. Bind only once the turn is actually admitted, below.
      }

      const computerKey = `${computer.handle}:${computer.runtimeSlot}`;
      const uid = userId ?? "signed-out";

      // Uploads stay if this fails: the answer may only have been lost, and
      // the turn it admitted names them. Sending again finds them in place.
      let admission: CanonicalChatTurnAdmissionResponse;
      try {
        admission = await admitChatTurn(getToken, gatewayUrl, targetChatId, {
          clientRequestId: turnRequestId,
          baseRevision: revision,
          parts: [
            ...(text ? [{ type: "text" as const, text }] : []),
            ...references,
          ],
          selection,
          interactionMode,
          permissionMode,
        });
      } catch (error: unknown) {
        if (chatId) {
          // An existing chat can reconcile an admission whose answer was lost
          // through its normal detail query.
          void queryClient.invalidateQueries({ queryKey: mobileQueryKeys.canonicalChatDetail(uid, computerKey, chatId) });
          throw error;
        }

        // A received client error is a refusal, so there is no uncertain
        // admission to reconcile. Keep recovery for 5xx and missing responses.
        if (error instanceof AuthenticatedRequestError && error.status !== undefined
          && error.status >= 400 && error.status < 500) throw error;

        const recovered = await recoverNewChatAdmission({ gatewayUrl, chatId: targetChatId, turnRequestId, getToken });
        const { detail } = recovered;
        queryClient.setQueryData(mobileQueryKeys.canonicalChatDetail(uid, computerKey, targetChatId), detail);
        admission = recovered.admission;
      }

      if (!chatId) {
        bindDraftChatId(targetChatId);
        onChatCreated?.(targetChatId);
      }

      await Promise.all([
        queryClient.invalidateQueries({ queryKey: mobileQueryKeys.canonicalChats(uid, computerKey) }),
        queryClient.invalidateQueries({
          queryKey: mobileQueryKeys.canonicalChatDetail(uid, computerKey, targetChatId),
        }),
      ]);

      return admission;
    },
  });
}
