import type { CanonicalChatDetailResponse, CanonicalChatModelSelection } from "@matrix-os/contracts";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { activeChatRun } from "@/components/chat/chat-screen-state";
import { newerChatDetail } from "@/lib/canonical-chat-content";
import {
  editedQueueParts, hasArrived, hasSteeredMessage, lastMessageSeq, movedQueueOrder, queuedMessages, steerTarget, withQueueOrder,
  type QueuedMessage,
} from "@/lib/chat-queue";
import {
  ChatQueueError, deleteQueuedMessage, editQueuedMessage, moveQueuedMessage, queueMessage, steerMessage, steerQueuedMessage,
  type ChatQueueFailure, type QueuedChat,
} from "@/lib/chat-queue-delivery";
import {
  changeNotice, forScope, NO_WORK, sameContent, sendNotice, withWork,
  type ChatQueueState, type ChatQueueWork, type OutgoingMessage, type QueueAction,
} from "@/lib/chat-queue-state";
import { tapHaptic, warningHaptic } from "@/lib/haptics";
import { attachmentParts, uploadAttachments } from "@/lib/queries/chat-attachment-uploads";
import { useActiveGateway } from "@/lib/queries/use-active-gateway";
import { canonicalChatRequestId, mobileQueryKeys } from "@/lib/requests";
import type { TurnModes, useChatComposer } from "@/lib/use-chat-composer";
import { useLatestGetToken } from "@/lib/use-latest-get-token";

const NO_MESSAGES: QueuedMessage[] = [];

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
 * for its own turn or, where the agent allows it, joins the run (Steer).
 *
 * The queue is the computer's, read with the chat. This keeps only what the
 * phone is doing with it, apart for every chat, so an answer that comes after
 * the person has opened another chat is told in the chat it belongs to.
 */
export function useChatQueue({ chatId, detail, composer, selection, turnModes, disabled }: ChatQueueOptions) {
  const queryClient = useQueryClient();
  const getToken = useLatestGetToken();
  const { userId, computer, computerKey, gatewayUrl } = useActiveGateway();
  const scope = computer ? `${userId}:${computerKey}` : null;
  const [stored, setState] = useState<ChatQueueState>({ scope, epoch: 0, chats: {} });
  const state = forScope(stored, scope);
  if (state !== stored) setState(state);
  const { epoch } = state;
  const work = (chatId ? state.chats[chatId] : undefined) ?? NO_WORK;
  // What is on its way, known at once: two taps can come before the next render.
  const underway = useRef(new Set<string>());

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

  const queuedChat = useCallback((id: string): QueuedChat => {
    if (!gatewayUrl) throw new ChatQueueError("rejected");
    const key = mobileQueryKeys.canonicalChatDetail(userId, computerKey, id);
    return {
      chatId: id, gatewayUrl, token: getToken,
      current: () => queryClient.getQueryData<CanonicalChatDetailResponse>(key),
      show: (change) => {
        queryClient.setQueryData<CanonicalChatDetailResponse>(key, (current) => current && change(current));
        void queryClient.invalidateQueries({ queryKey: key });
      },
      received: (snapshot) => {
        queryClient.setQueryData<CanonicalChatDetailResponse>(key, (current) => newerChatDetail(current, snapshot));
      },
    };
  }, [queryClient, getToken, userId, computerKey, gatewayUrl]);

  // The computer takes no queued message in a chat shared with others.
  const available = !detail?.record.chat.collaboration;
  const queueable = available && chatId !== null && detail !== null;
  const { draft, attachments, sendable, sentBefore, takeAccepted, setDraft, send: sendNow } = composer;
  const content = useMemo(() => ({ text: draft.trim(), attachments }), [draft, attachments]);
  const { outgoing, change, order, edit } = work;
  // Whatever is tapped next, a message that may have arrived is asked about first, in the same words and under the same id.
  const unconfirmed = outgoing?.status === "unconfirmed" && sameContent(outgoing, content) ? outgoing : null;
  const isSending = outgoing?.status === "sending";
  const ready = queueable && sendable && !disabled && !isSending && edit === null;
  const throughQueue = queueable && (activeChatRun(detail) !== undefined || unconfirmed !== null);
  const target = queueable && edit === null ? steerTarget(detail) : null;
  const canSend = throughQueue ? ready : composer.canSend && !isSending && edit === null;
  const canSteer = target !== null && ready;

  const accepted = useCallback((id: string, message: OutgoingMessage) => {
    takeAccepted(id, { text: message.text, attachments: message.attachments, turnRequestId: message.requestId });
    update(id, { outgoing: null, notice: null });
  }, [takeAccepted, update]);

  const deliver = (kind: OutgoingMessage["kind"]) => {
    if (!chatId || !detail || !selection || !turnModes || !ready) return;
    const id = chatId;
    const evidence = kind === "steer" && target
      ? { target, parts: [], afterSeq: lastMessageSeq(detail) } : null;
    if (!unconfirmed && kind === "steer" && !evidence) return;
    const repeated = unconfirmed !== null;
    const first: OutgoingMessage = unconfirmed ?? {
      ...content, kind, evidence, status: "sending",
      requestId: (kind === "queue" ? sentBefore?.turnRequestId : undefined) ?? canonicalChatRequestId(),
      sentWith: (kind === "queue" ? sentBefore?.sentWith : undefined) ?? { selection, turnModes },
    };
    runOnce(`send:${epoch}:${id}`, async () => {
      let message: OutgoingMessage = { ...first, status: "sending" };
      tapHaptic();
      update(id, { outgoing: message, notice: null });
      try {
        const chat = queuedChat(id);
        const parts = [
          ...(message.text ? [{ type: "text" as const, text: message.text }] : []),
          ...attachmentParts(message.attachments, { gatewayUrl: chat.gatewayUrl, userId }),
        ];
        await uploadAttachments(getToken, chat.gatewayUrl, message.attachments);
        if (message.evidence) {
          message = { ...message, evidence: { ...message.evidence, parts } };
          await steerMessage(chat, { clientRequestId: message.requestId, evidence: message.evidence!, repeated });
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
    before?: Partial<ChatQueueWork>;
    run: (chat: QueuedChat) => Promise<void>;
    done?: Partial<ChatQueueWork>;
    failed?: (failure: ChatQueueFailure, notice: string) => Partial<ChatQueueWork>;
  }) => {
    if (!chatId || !queueable || change !== null) return;
    const id = chatId;
    runOnce(`change:${epoch}:${id}`, async () => {
      update(id, { change: { queuedTurnId, action }, listNotice: null, ...options.before });
      try {
        await options.run(queuedChat(id));
        update(id, { change: null, order: null, ...options.done });
      } catch (error: unknown) {
        const failure = failureOf(error);
        const message = changeNotice(failure, action);
        warningHaptic();
        update(id, { change: null, order: null, ...(options.failed?.(failure, message) ?? { listNotice: { queuedTurnId, message } }) });
      }
    });
  };

  const steerQueued = (queuedTurnId: string) => {
    if (!target) return;
    const sentAs = work.steers[queuedTurnId];
    const clientRequestId = sentAs ?? canonicalChatRequestId();
    const { [queuedTurnId]: _answered, ...others } = work.steers;
    changeQueue(queuedTurnId, "steer", {
      run: (chat) => steerQueuedMessage(chat, { clientRequestId, queuedTurnId, target, repeated: sentAs !== undefined }),
      done: { steers: others },
      failed: (failure, message) => ({
        listNotice: { queuedTurnId, message },
        steers: failure === "unconfirmed" || (sentAs && failure === "rejected") ? { ...others, [queuedTurnId]: clientRequestId } : others,
      }),
    });
  };

  const move = (queuedTurnId: string, direction: "up" | "down") => {
    const moved = movedQueueOrder(detail?.queuedTurns ?? [], queuedTurnId, direction);
    if (!moved) return;
    changeQueue(queuedTurnId, "move", {
      before: { order: moved },
      run: (chat) => moveQueuedMessage(chat, { clientRequestId: canonicalChatRequestId(), order: moved }),
    });
  };

  const remove = (queuedTurnId: string) => {
    changeQueue(queuedTurnId, "delete", {
      run: (chat) => deleteQueuedMessage(chat, { clientRequestId: canonicalChatRequestId(), queuedTurnId }),
    });
  };

  const messages = useMemo(() => (
    queueable && detail ? queuedMessages(order ? withQueueOrder(detail, order) : detail) : NO_MESSAGES
  ), [queueable, detail, order]);

  const startEdit = (queuedTurnId: string) => {
    const message = messages.find((queued) => queued.id === queuedTurnId);
    if (!chatId || !message?.editable || change !== null || edit !== null) return;
    update(chatId, { listNotice: null, edit: { queuedTurnId, original: message.text, text: message.text, notice: null } });
  };

  const editedTurn = edit ? detail?.queuedTurns?.find((turn) => turn.id === edit.queuedTurnId) : undefined;
  const editedParts = edit && editedTurn ? editedQueueParts(editedTurn, edit.text) : null;
  const saveEdit = () => {
    if (!chatId || !edit || !editedParts) return;
    if (edit.text.trim() === edit.original.trim()) {
      update(chatId, { edit: null });
      return;
    }
    changeQueue(edit.queuedTurnId, "edit", {
      run: (chat) => editQueuedMessage(chat, { clientRequestId: canonicalChatRequestId(), queuedTurnId: edit.queuedTurnId, parts: editedParts }),
      done: { edit: null },
      // Once the message has left the queue, the effect below takes its words over.
      failed: (_failure, message) => ({ edit: { ...edit, notice: message } }),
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
    /** The person's messages waiting for their turn, next one first. */
    messages,
    /** The change on its way, which holds the others back. */
    change,
    listNotice: work.listNotice && messages.some((message) => message.id === work.listNotice?.queuedTurnId) ? work.listNotice.message : null,
    /** Send stays beside Stop during a run. */
    sendsDuringRun: available,
    canSend,
    isSending,
    send: () => { if (throughQueue) deliver("queue"); else if (canSend) sendNow(); },
    /** The working run takes messages, so Steer is offered. */
    steerable: target !== null,
    canSteer,
    steer: () => deliver("steer"),
    /** Why what is in the composer did not go out. */
    notice: work.notice && sameContent(work.notice.about, content) ? work.notice.message : null,
    steerQueued,
    move,
    remove,
    startEdit,
    /** The queued message being changed in the composer, in place of the draft. */
    editing: edit && chatId ? {
      queuedTurnId: edit.queuedTurnId,
      text: edit.text,
      setText: (text: string) => update(chatId, (current) => ({ edit: current.edit && { ...current.edit, text, notice: null } })),
      canSave: editedParts !== null && change === null,
      isSaving: change?.action === "edit",
      save: saveEdit,
      cancel: () => { if (change?.action !== "edit") update(chatId, { edit: null }); },
      notice: edit.notice,
    } : null,
  };
}

export type ChatQueue = ReturnType<typeof useChatQueue>;
