import type { CanonicalChatDetailResponse, CanonicalChatModelSelection } from "@matrix-os/contracts";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { activeChatRun } from "@/components/chat/chat-screen-state";
import {
  editOf, hasArrived, hasSteeredMessage, lastMessageSeq, queuedMessages, queueSwap, steerTarget, swappedQueueOrder, withQueueOrder, type QueueSwap,
} from "@/lib/chat-queue";
import {
  ChatQueueError, deleteQueuedMessage, editQueuedMessage, moveQueuedMessage, queueMessage, steerMessage, steerQueuedMessage,
  type ChatQueueFailure, type QueuedChat,
} from "@/lib/chat-queue-delivery";
import {
  changeNotice, forScope, NO_WORK, sameContent, sendNotice, withWork,
  type ChatQueueState, type ChatQueueWork, type MessageContent, type OutgoingMessage, type QueueAction,
} from "@/lib/chat-queue-state";
import { tapHaptic, warningHaptic } from "@/lib/haptics";
import { useQueuedChats } from "@/lib/queries/use-queued-chats";
import { canonicalChatRequestId } from "@/lib/requests";
import { showToast } from "@/lib/toast";
import type { TurnModes, useChatComposer } from "@/lib/use-chat-composer";

interface ChatQueueOptions {
  chatId: string | null;
  detail: CanonicalChatDetailResponse | null;
  composer: ReturnType<typeof useChatComposer>;
  selection: CanonicalChatModelSelection | null;
  turnModes: TurnModes | null;
  /** Holds everything back for a reason other than a working run, such as a chat that has not been read. */
  disabled: boolean;
}

function failureOf(error: unknown): ChatQueueFailure {
  if (error instanceof ChatQueueError) return error.failure;
  console.warn("[mobile] queue request not sent", error instanceof Error ? error.name : "UnknownError");
  return "rejected";
}

/**
 * Sending while the agent works. A message either waits in the chat's queue
 * for its own turn or, where the agent allows it, joins the run (Steer). The
 * queue is the computer's, read with the chat. This keeps only what the phone
 * is doing with it, apart for every chat, whichever is on screen.
 */
export function useChatQueue({ chatId, detail, composer, selection, turnModes, disabled }: ChatQueueOptions) {
  const { scope, queuedChat, putAttachments } = useQueuedChats();
  const [stored, setState] = useState<ChatQueueState>({ scope, epoch: 0, chats: {} });
  const state = forScope(stored, scope);
  if (state !== stored) setState(state);
  const { epoch } = state;
  const work = (chatId ? state.chats[chatId] : undefined) ?? NO_WORK;
  // What is on its way, known at once: two taps can come before the next render.
  const underway = useRef(new Set<string>());
  const shownChat = useRef(chatId);
  useEffect(() => { shownChat.current = chatId; }, [chatId]);

  const update = useCallback((id: string, change: Partial<ChatQueueWork> | ((current: ChatQueueWork) => Partial<ChatQueueWork>)) => {
    setState((current) => (current.epoch !== epoch ? current : withWork(
      current, id, typeof change === "function" ? change(current.chats[id] ?? NO_WORK) : change,
    )));
  }, [epoch]);

  /** Runs `task` unless one of its kind is on its way in this chat. */
  const runOnce = useCallback((name: string, task: () => Promise<void>) => {
    if (underway.current.has(name)) return;
    underway.current.add(name);
    void task().finally(() => underway.current.delete(name));
  }, []);

  // The computer takes no queued message in a chat shared with others.
  const available = !detail?.record.chat.collaboration;
  const queueable = available && chatId !== null && detail !== null;
  const { draft, attachments, sendable, sentBefore, takeAccepted, setDraft, send: sendNow } = composer;
  const contentWith = (text: string) => ({ text: text.trim(), attachments });
  const content = contentWith(draft);
  const { outgoing, change, edit, listNotice, notice } = work;
  // Whatever is tapped next, a message that may have arrived is asked about first, in the same words and under the same id.
  const unconfirmedAs = (typed: MessageContent) => (outgoing?.status === "unconfirmed" && sameContent(outgoing, typed) ? outgoing : null);
  const isSending = outgoing !== null && outgoing.status === "sending";
  const ready = queueable && sendable && !disabled && !isSending && edit === null;
  const throughQueue = (typed: MessageContent) => queueable && (activeChatRun(detail) !== undefined || unconfirmedAs(typed) !== null);
  const target = queueable && edit === null ? steerTarget(detail) : null;
  const canSend = throughQueue(content) ? ready : composer.canSend && !isSending && edit === null;
  const canSteer = target !== null && ready;

  const accepted = useCallback((id: string, message: OutgoingMessage) => {
    takeAccepted(id, { text: message.text, attachments: message.attachments, turnRequestId: message.requestId });
    update(id, { outgoing: null, notice: null });
  }, [takeAccepted, update]);

  const deliver = (kind: OutgoingMessage["kind"], typed: MessageContent) => {
    if (!chatId || !detail || !selection || !turnModes || !ready || (!typed.text && attachments.length === 0)) return;
    const unconfirmed = unconfirmedAs(typed);
    const before = kind === "queue" ? sentBefore(typed.text) : undefined;
    const id = chatId;
    const evidence = kind === "steer" && target ? { target, parts: [], afterSeq: lastMessageSeq(detail) } : null;
    if (!unconfirmed && kind === "steer" && !evidence) return;
    const repeated = unconfirmed !== null;
    const first: OutgoingMessage = unconfirmed ?? {
      ...typed, kind, evidence, status: "sending",
      requestId: before?.turnRequestId ?? canonicalChatRequestId(),
      sentWith: before?.sentWith ?? { selection, turnModes },
    };
    runOnce(`send:${epoch}:${id}`, async () => {
      let message: OutgoingMessage = { ...first, status: "sending" };
      tapHaptic();
      update(id, { outgoing: message, notice: null });
      try {
        const chat = queuedChat(id);
        const parts = [
          ...(message.text ? [{ type: "text" as const, text: message.text }] : []),
          ...await putAttachments(message.attachments),
        ];
        if (message.evidence) {
          message = { ...message, evidence: { ...message.evidence, parts } };
          update(id, { steeredId: await steerMessage(chat, { clientRequestId: message.requestId, evidence: message.evidence!, repeated }) });
        } else {
          await queueMessage(chat, {
            clientRequestId: message.requestId, parts, selection: message.sentWith.selection, ...message.sentWith.turnModes,
          });
        }
        accepted(id, message);
      } catch (error: unknown) {
        const failure = failureOf(error);
        warningHaptic();
        // A refusal for another reason says nothing about an earlier try that had no answer.
        const open = failure === "unconfirmed" || (repeated && failure === "rejected");
        update(id, {
          outgoing: open ? { ...message, status: "unconfirmed" } : null,
          notice: { about: { text: message.text, attachments: message.attachments }, message: sendNotice(failure, message.kind) },
        });
      }
    });
  };

  /** Makes one change to the queue. Another is not started until it is answered. */
  const changeQueue = (queuedTurnId: string, action: QueueAction, options: {
    swap?: QueueSwap;
    run: (chat: QueuedChat) => Promise<void>;
    done?: Partial<ChatQueueWork>;
    failed?: (failure: ChatQueueFailure, notice: string) => Partial<ChatQueueWork>;
  }) => {
    if (!chatId || !queueable || change !== null) return;
    const id = chatId;
    runOnce(`change:${epoch}:${id}`, async () => {
      update(id, { change: { queuedTurnId, action, swap: options.swap }, listNotice: null });
      try {
        await options.run(queuedChat(id));
        update(id, { change: null, ...options.done });
      } catch (error: unknown) {
        const failure = failureOf(error);
        const message = changeNotice(failure, action);
        // Its row is gone, and what the list would say about it as well.
        const toast = action === "delete" && failure === "started" && shownChat.current === id;
        if (toast) showToast(message, "error"); else warningHaptic();
        update(id, { change: null, ...(options.failed?.(failure, message) ?? { listNotice: { queuedTurnId, message } }) });
      }
    });
  };

  const steerQueued = (queuedTurnId: string) => {
    if (!chatId || !target) return;
    const sentAs = work.steers[queuedTurnId];
    const clientRequestId = sentAs ?? canonicalChatRequestId();
    const { [queuedTurnId]: _answered, ...others } = work.steers;
    changeQueue(queuedTurnId, "steer", {
      run: async (chat) => update(chatId, {
        steeredId: await steerQueuedMessage(chat, { clientRequestId, queuedTurnId, target, repeated: sentAs !== undefined }),
      }),
      done: { steers: others },
      failed: (failure, message) => ({
        listNotice: { queuedTurnId, message },
        steers: failure === "unconfirmed" || (sentAs && failure === "rejected") ? { ...others, [queuedTurnId]: clientRequestId } : others,
      }),
    });
  };

  const move = (queuedTurnId: string, direction: "up" | "down") => {
    const swap = queueSwap(detail?.queuedTurns ?? [], queuedTurnId, direction);
    if (!swap) return;
    changeQueue(queuedTurnId, "move", {
      swap,
      run: (chat) => moveQueuedMessage(chat, { clientRequestId: canonicalChatRequestId(), swap }),
    });
  };

  const remove = (queuedTurnId: string) => {
    const seen = detail?.queuedTurns?.find((turn) => turn.id === queuedTurnId);
    if (!seen) return;
    changeQueue(queuedTurnId, "delete", {
      run: (chat) => deleteQueuedMessage(chat, { clientRequestId: canonicalChatRequestId(), seen }),
    });
  };

  const swap = change?.swap;
  const messages = useMemo(() => {
    if (!queueable || !detail) return [];
    const order = swap && swappedQueueOrder(detail.queuedTurns ?? [], swap);
    return queuedMessages(Array.isArray(order) ? withQueueOrder(detail, order) : detail);
  }, [queueable, detail, swap]);

  const startEdit = (queuedTurnId: string) => {
    const message = messages.find((queued) => queued.id === queuedTurnId);
    if (!chatId || !message?.editable || change !== null || edit !== null) return;
    update(chatId, { listNotice: null, edit: { queuedTurnId, original: message.text, text: message.text, notice: null } });
  };

  const canSave = (text: string) => Boolean(edit && editOf(detail, edit.queuedTurnId, text)?.parts);
  const saveEdit = (text: string = edit?.text ?? "") => {
    if (!chatId || !edit || !canSave(text)) return;
    if (text.trim() === edit.original.trim()) return update(chatId, { edit: null });
    changeQueue(edit.queuedTurnId, "edit", {
      run: (chat) => editQueuedMessage(chat, { clientRequestId: canonicalChatRequestId(), ...edit, text }),
      done: { edit: null },
      // Once the message has left the queue, the effect below takes its words over. One that changed is on
      // screen with its new words now, so saving again is meant to replace them.
      failed: (failure, notice) => {
        const now = failure === "changed" ? editOf(queuedChat(chatId).current(), edit.queuedTurnId, text)?.now : undefined;
        return { edit: { ...edit, text, notice, original: now ?? edit.original } };
      },
    });
  };

  // An event can show what a lost answer would have said.
  useEffect(() => {
    if (!chatId || !detail || outgoing?.status !== "unconfirmed") return;
    const arrived = outgoing.evidence ? hasSteeredMessage(detail, outgoing.evidence) : hasArrived(detail, outgoing.requestId);
    if (arrived) accepted(chatId, outgoing);
  }, [chatId, detail, outgoing, accepted]);

  // A message can start, or be deleted elsewhere, while it is being edited.
  useEffect(() => {
    if (!chatId || !detail || !edit || change !== null) return;
    if (detail.queuedTurns?.some((turn) => turn.id === edit.queuedTurnId)) return;
    const words = edit.text.trim();
    if (!words || words === edit.original.trim()) {
      update(chatId, { edit: null });
      return;
    }
    const text = draft.trim() ? `${words}\n${draft}` : words;
    setDraft(text);
    update(chatId, {
      edit: null,
      notice: { about: { text: text.trim(), attachments }, message: "That message left the queue before you saved. Your words are here." },
    });
  }, [chatId, detail, edit, change, draft, attachments, setDraft, update]);

  return {
    /** The list above the composer: the person's messages waiting for their turn, and what can be done with them. */
    queued: {
      messages,
      steerable: target !== null,
      change,
      notice: listNotice && messages.some((message) => message.id === listNotice.queuedTurnId) ? listNotice.message : null,
      onSteer: steerQueued,
      onEdit: startEdit,
      onMove: move,
      onDelete: remove,
    },
    /** Send stays beside Stop during a run. */
    sendsDuringRun: available,
    canSend,
    /** How the message on its way was sent, while it is. */
    sending: isSending ? outgoing.kind : null,
    send: (text: string = draft) => {
      if (throughQueue(contentWith(text))) deliver("queue", contentWith(text)); else if (canSend) sendNow(text);
    },
    /** The working run takes messages, so Steer is offered. */
    steerable: target !== null,
    canSteer,
    steer: (text: string = draft) => deliver("steer", contentWith(text)),
    steeredId: work.steeredId,
    /** Why what is in the composer did not go out. */
    notice: notice && sameContent(notice.about, content) ? notice.message : null,
    /** The queued message being changed in the composer, in place of the draft. */
    editing: edit && chatId ? {
      id: edit.queuedTurnId,
      text: edit.text,
      hasAttachments: messages.find((message) => message.id === edit.queuedTurnId)?.hasAttachments ?? false,
      setText: (text: string) => update(chatId, (current) => ({ edit: current.edit && { ...current.edit, text, notice: null } })),
      canSave: canSave(edit.text) && change === null,
      saving: change?.action === "edit",
      onSave: saveEdit,
      onCancel: () => { if (change?.action !== "edit") update(chatId, { edit: null }); },
      notice: edit.notice,
    } : null,
  };
}

export type ChatQueue = ReturnType<typeof useChatQueue>;
