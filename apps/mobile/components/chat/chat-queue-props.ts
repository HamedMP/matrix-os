import { chatDraftKey } from "@/lib/chat-drafts";
import type { ChatQueue } from "@/lib/use-chat-queue";

import type { ComposerProps } from "./Composer";
import type { QueuedMessagesProps } from "./QueuedMessages";

/** What the composer's input holds: the chat's draft, or the queued message being edited. */
export function composerInput(queue: ChatQueue, { chatId, draft, onChangeDraft }: {
  chatId: string | null;
  draft: string;
  onChangeDraft: (text: string) => void;
}) {
  const { editing } = queue;
  // Each has a key of its own, so dictation for one never ends up in the other.
  return editing
    ? { draftKey: `queued:${editing.queuedTurnId}`, draft: editing.text, onChangeDraft: editing.setText }
    : { draftKey: chatDraftKey(chatId), draft, onChangeDraft };
}

/**
 * What a screen hands its composer and the list above it so that messages can
 * be sent, queued and steered. Every screen with a chat builds these the same way.
 */
export function chatQueueProps(queue: ChatQueue, { enabled }: { enabled: boolean }): {
  queued: QueuedMessagesProps;
  composer: Pick<ComposerProps, "canSend" | "onSend" | "sending" | "sendError" | "duringRun" | "editing">;
} {
  const { editing } = queue;
  return {
    queued: {
      messages: queue.messages,
      steerable: queue.steerable,
      change: queue.change,
      notice: queue.listNotice,
      disabled: !enabled || editing !== null,
      onSteer: queue.steerQueued,
      onEdit: queue.startEdit,
      onMove: queue.move,
      onDelete: queue.remove,
    },
    composer: {
      canSend: queue.canSend && enabled,
      onSend: queue.send,
      sending: queue.sending,
      sendError: editing ? editing.notice : queue.notice,
      duringRun: queue.sendsDuringRun
        ? { onSteer: queue.steerable ? queue.steer : undefined, canSteer: queue.canSteer && enabled } : undefined,
      editing: editing ? {
        id: editing.queuedTurnId,
        hasAttachments: editing.hasAttachments,
        canSave: editing.canSave && enabled,
        saving: editing.isSaving,
        onSave: editing.save,
        onCancel: editing.cancel,
      } : undefined,
    },
  };
}
