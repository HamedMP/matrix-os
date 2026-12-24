import type { CanonicalChatDetailResponse, CanonicalChatModelSelection, CanonicalProviderCatalog } from "@matrix-os/contracts";
import { useCallback, useMemo, useRef, useState } from "react";

import {
  isOptimisticMessageDelivered,
  type OptimisticUserMessage,
} from "@/lib/canonical-chat-transcript";
import {
  MAX_MESSAGE_ATTACHMENTS,
  appendAttachments,
  discardMatrixAttachmentDrafts,
  moveAttachmentDraft,
  readAttachmentDraft,
  rememberSentAttachments,
  sameAttachments,
  unreadableAttachments,
  unreadableNotice,
  writeAttachmentDraft,
  type ChatAttachmentDrafts,
  type ChatAttachmentKind,
  type ComposerAttachment,
  type SentAttachmentUris,
} from "@/lib/chat-attachments";
import { chatAttachmentSubmissionError } from "@/lib/chat-attachment-policy";
import { chatDraftKey, moveChatDraft, writeChatDraft, type ChatDrafts } from "@/lib/chat-drafts";
import { tapHaptic, warningHaptic } from "@/lib/haptics";
import { useSendChatMessage } from "@/lib/queries/use-send-chat-message";
import { canonicalChatRequestId } from "@/lib/requests";
import { isMatrixAttachmentCacheUri } from "@/lib/matrix-attachment-retention";
import { useMatrixAttachmentRetention } from "@/lib/use-matrix-attachment-retention";

// A failed send's idempotency keys are kept until a send in its chat
// succeeds; beyond this many the oldest is dropped.
const MAX_FAILED_SENDS = 8;
// Sent messages still waiting for the server's copy. Only one send is in
// flight at a time, but an admitted message stays here until its chat's
// detail has caught up, which for a chat the user has left is on their return.
const MAX_PENDING_MESSAGES = 8;
// Messages shown as not sent. Beyond this many the oldest goes back to its
// chat's composer, so its words are never dropped.
const MAX_UNSENT_MESSAGES = 8;

const NEW_CHAT_DRAFT_KEY = chatDraftKey(null);
const NO_ATTACHMENTS: readonly ComposerAttachment[] = [];

/** The interaction and permission modes a turn is sent in. */
export interface TurnModes {
  interactionMode: string;
  permissionMode: string;
}

/**
 * The model and modes a message was sent with. The computer may have the
 * message already, and answers a send under its keys only when it is the same
 * request, so sending it again goes with these, not with what is chosen now.
 */
export interface SentWith {
  selection: CanonicalChatModelSelection;
  turnModes: TurnModes;
}

interface PendingMessage extends OptimisticUserMessage {
  /** `ComposerState.navigation` when it was sent. */
  navigation: number;
  matrixGeneration: number;
  sentWith: SentWith;
  /** The project a new chat was to be created in. */
  projectId: string | null;
  /** The idempotency key of the chat a new chat's send creates. */
  chatRequestId: string;
}

interface FailedSend {
  matrixGeneration: number;
  /** The chat it was sent in, or null for a new chat that was never bound. */
  chatId: string | null;
  /** The project a new chat was to be created in. */
  projectId: string | null;
  text: string;
  /** What was sent with the text. It goes back to the composer with it. */
  attachments: readonly ComposerAttachment[];
  chatRequestId: string;
  turnRequestId: string;
  sentWith: SentWith;
  /** Its text and attachments have not gone back into a composer yet -- see `reconcile`. */
  held: boolean;
}

interface ComposerState {
  /** Bumped when the account or computer changes; callbacks from before it are ignored. */
  epoch: number;
  /** The account and computer this state belongs to, once known. */
  scope: string | null;
  /** Matrix reads expire even when ownership is temporarily unknown and then returns. */
  matrixContext: string;
  matrixGeneration: number;
  shownChatId: string | null;
  /**
   * Bumped whenever the chat on screen changes. The new chat has no id of its
   * own, so this is what tells the new chat a message was sent from apart from
   * one the user has started since.
   */
  navigation: number;
  /** One draft per chat, so text typed in one chat is never offered to another. */
  drafts: ChatDrafts;
  /** The photos and files waiting in each chat's composer, kept apart like the drafts. */
  attachments: ChatAttachmentDrafts;
  /** Where attachments sent from here still are on the phone. */
  sentAttachments: SentAttachmentUris;
  /**
   * The attachments of the send on its way, and the composer they return to
   * if it fails. Room is kept for them there until the send is settled, so
   * that nothing added meanwhile is pushed out when they come back.
   */
  sending: { draftKey: string; attachments: readonly ComposerAttachment[] } | null;
  /**
   * The chat that the new chat of `navigation` became. What was being chosen
   * for that new chat when it was created goes to this chat.
   */
  adopted: { navigation: number; draftKey: string } | null;
  /** Messages sent from here that the server has not listed yet, including those that were not sent. */
  pending: PendingMessage[];
  /** Keys of failed sends whose text went back to a composer, or is waiting to. */
  failed: FailedSend[];
}

function emptyComposerState(scope: string | null, shownChatId: string | null, epoch: number, projectId: string | null): ComposerState {
  return {
    epoch, scope, shownChatId, navigation: 0, drafts: {}, attachments: {}, sentAttachments: {},
    matrixContext: JSON.stringify([scope, shownChatId, projectId]), matrixGeneration: 0,
    sending: null, adopted: null, pending: [], failed: [],
  };
}

/**
 * How many of a composer's places are held for attachments that may come back
 * to it: those of the send on its way, and those of the chat's messages that
 * were not sent, which "Edit" puts back.
 */
function reservedAttachments(state: ComposerState, draftKey: string): number {
  const sending = state.sending?.draftKey === draftKey ? state.sending.attachments.length : 0;
  return state.pending.reduce((held, message) => (
    message.failed && chatDraftKey(message.chatId) === draftKey ? held + restorableAttachments(state, message).length : held
  ), sending);
}

/** Nothing is waiting in the new chat's composer, so a held send can go back into it. */
function newChatComposerIsFree(state: ComposerState): boolean {
  return !(state.drafts[NEW_CHAT_DRAFT_KEY] ?? "").trim()
    && readAttachmentDraft(state.attachments, NEW_CHAT_DRAFT_KEY).length === 0;
}

function failedSend(message: PendingMessage, held: boolean): FailedSend {
  return {
    matrixGeneration: message.matrixGeneration,
    chatId: message.chatId, projectId: message.projectId, text: message.text,
    attachments: message.attachments ?? NO_ATTACHMENTS, chatRequestId: message.chatRequestId,
    turnRequestId: message.turnRequestId, sentWith: message.sentWith, held,
  };
}

/** Recovery keeps words and device files, but never revives an expired Matrix selection. */
function restorableAttachments(state: ComposerState, message: Pick<PendingMessage, "matrixGeneration" | "attachments">): readonly ComposerAttachment[] {
  const parts = message.attachments ?? NO_ATTACHMENTS;
  return message.matrixGeneration === state.matrixGeneration ? parts : parts.filter((part) => !part.matrixSource);
}

function rememberFailed(failed: readonly FailedSend[], message: PendingMessage, held: boolean): FailedSend[] {
  return [...failed.filter((record) => record.turnRequestId !== message.turnRequestId), failedSend(message, held)]
    .slice(-MAX_FAILED_SENDS);
}

/**
 * Takes a message that was not sent out of the chat and back into its chat's
 * composer, ahead of anything typed or added there since. Its keys are kept,
 * so sending it again unchanged is still the same send.
 */
function returnToComposer(state: ComposerState, message: PendingMessage): ComposerState {
  const draftKey = chatDraftKey(message.chatId);
  const typed = state.drafts[draftKey] ?? "";
  // The text is left as it is when only attachments were sent, so no stray
  // space is put in front of what was typed meanwhile.
  const text = message.text && typed.trim() ? `${message.text} ${typed}` : message.text || typed;
  const added = readAttachmentDraft(state.attachments, draftKey);
  return {
    ...state,
    pending: state.pending.filter((pending) => pending.id !== message.id),
    drafts: writeChatDraft(state.drafts, draftKey, text),
    // Room was held for these while they waited in the chat, so they fit.
    attachments: writeAttachmentDraft(state.attachments, draftKey, appendAttachments(restorableAttachments(state, message), added)),
    failed: rememberFailed(state.failed, message, false),
  };
}

/** How long an input may go on reporting words that were just taken out of it. */
const LATE_INPUT_MS = 500;

/**
 * What is left of a draft once `sent` has gone out of it: nothing, or what was
 * typed after it meanwhile. A draft whose words were changed is kept whole.
 */
function draftAfter(draft: string, sent: string): string {
  const typed = draft.trimStart();
  return sent && typed.startsWith(sent) ? typed.slice(sent.length).trimStart() : draft;
}

/** Adds a message on its way, dropping the oldest delivered ones beyond the limit. Messages not sent are kept. */
function withPending(pending: readonly PendingMessage[], added: PendingMessage): PendingMessage[] {
  const others = pending.filter((message) => message.id !== added.id);
  let excess = others.filter((message) => !message.failed).length + 1 - MAX_PENDING_MESSAGES;
  const kept = others.filter((message) => {
    if (excess <= 0 || message.failed) return true;
    excess -= 1;
    return false;
  });
  return [...kept, added];
}

/** Brings the composer state in line with what is on screen. Returns `state` itself when nothing changed. */
function reconcile(
  state: ComposerState,
  on: {
    scope: string | null;
    activeChatId: string | null;
    detail: CanonicalChatDetailResponse | null;
    isSending: boolean;
    projectId: string | null;
  },
): ComposerState {
  let next = state;
  if (on.scope !== null && next.scope !== on.scope) {
    // Drafts, pending messages and retry keys belong to one account's chats
    // on one computer; none of them carry over to another.
    next = next.scope === null
      ? { ...next, scope: on.scope }
      : emptyComposerState(on.scope, on.activeChatId, next.epoch + 1, on.projectId);
  }
  const matrixContext = JSON.stringify([on.scope, on.activeChatId, on.projectId]);
  if (next.matrixContext !== matrixContext) {
    next = {
      ...next, matrixContext, matrixGeneration: next.matrixGeneration + 1,
      attachments: discardMatrixAttachmentDrafts(next.attachments),
    };
  }
  if (next.shownChatId !== on.activeChatId) {
    next = { ...next, shownChatId: on.activeChatId, navigation: next.navigation + 1 };
  }
  // Once the detail holds the server's copy of a message, that copy takes over
  // -- also for one shown as not sent whose answer was only lost.
  if (next.pending.some((message) => isOptimisticMessageDelivered(on.detail, message))) {
    next = { ...next, pending: next.pending.filter((message) => !isOptimisticMessageDelivered(on.detail, message)) };
  }
  // A new chat's message that was not sent is shown there only while that new
  // chat is on screen, in the project it was written for. Once the user has
  // moved on, it goes back the way a failed send's text always has: into the
  // next new chat's composer, as soon as that is free.
  const { navigation } = next;
  const orphaned = (message: PendingMessage) => Boolean(message.failed) && message.chatId === null
    && (message.navigation !== navigation || message.projectId !== on.projectId);
  if (next.pending.some(orphaned)) {
    next = {
      ...next,
      pending: next.pending.filter((message) => !orphaned(message)),
      failed: next.pending.filter(orphaned).reduce((failed, message) => rememberFailed(failed, message, true), next.failed),
    };
  }
  // A held send returns once the new chat's composer is free -- and not
  // during a send, whose leftover text follows it into the chat it creates --
  // and only when its attachments fit beside the places held for messages
  // there that were not sent, which "Edit" puts back.
  if (on.activeChatId === null && !on.isSending && newChatComposerIsFree(next)) {
    const room = MAX_MESSAGE_ATTACHMENTS - reservedAttachments(next, NEW_CHAT_DRAFT_KEY);
    const held = next.failed.find((failed) => failed.held && restorableAttachments(next, failed).length <= room);
    if (held) {
      next = {
        ...next,
        drafts: writeChatDraft(next.drafts, NEW_CHAT_DRAFT_KEY, held.text),
        attachments: writeAttachmentDraft(next.attachments, NEW_CHAT_DRAFT_KEY, restorableAttachments(next, held)),
        failed: next.failed.map((failed) => (failed === held ? { ...failed, held: false } : failed)),
      };
    }
  }
  return next;
}

interface ChatComposerOptions {
  /** The account and computer the chats belong to, or null while that is still loading. */
  scope: string | null;
  /** The chat on screen, or null for a draft chat not yet created. */
  activeChatId: string | null;
  detail: CanonicalChatDetailResponse | null;
  selection: CanonicalChatModelSelection | null;
  catalog: CanonicalProviderCatalog | null;
  /** A recipe's fixed auto route represents its saved coordinator. */
  recipeAutomatic?: boolean;
  turnModes: TurnModes | null;
  /** Only applied when the send creates the chat. */
  projectId: string | null;
  /**
   * The kinds of attachment the selected model reads. A message is not sent
   * while one of another kind is waiting. Left out, nothing is held back.
   */
  attachmentKinds?: readonly ChatAttachmentKind[];
  /** Holds sends back, e.g. while the model selection is not final yet. */
  disabled?: boolean;
}

/** What one send puts on its way: new from the composer, or a message that was not sent, sent again. */
interface Outgoing {
  text: string;
  attachments: readonly ComposerAttachment[];
  projectId: string | null;
  chatRequestId: string;
  turnRequestId: string;
  /**
   * What the earlier attempt this send repeats under its keys was sent with.
   * A model or mode chosen since applies from the next new message.
   */
  sentWith?: SentWith;
}

/**
 * The chat composer's draft and its optimistic send: the message is shown as
 * sent and the composer emptied straight away, instead of waiting for the
 * server to create the chat, admit the turn, and return a fresh detail. A
 * message that fails to send stays where it was, marked as not sent, to be
 * sent again or taken back to the composer.
 */
export function useChatComposer({
  scope,
  activeChatId,
  detail,
  selection,
  catalog,
  recipeAutomatic = false,
  turnModes,
  projectId,
  attachmentKinds,
  disabled = false,
}: ChatComposerOptions) {
  const sendMessage = useSendChatMessage();
  const isSending = sendMessage.isPending;
  const [stored, setState] = useState(() => emptyComposerState(scope, activeChatId, 0, projectId));
  const state = reconcile(stored, { scope, activeChatId, detail, isSending, projectId });
  if (state !== stored) setState(state);
  const retainedMatrixUris = useMemo(() => [
    ...Object.values(state.attachments).flat(),
    ...state.pending.flatMap((message) => message.attachments ?? NO_ATTACHMENTS),
    ...state.failed.filter((failed) => failed.held).flatMap((failed) => failed.attachments),
    ...(state.sending?.attachments ?? NO_ATTACHMENTS),
  ].filter((item) => item.matrixSource).map((item) => item.uri).concat(
    Object.values(state.sentAttachments).filter(isMatrixAttachmentCacheUri),
  ), [state.attachments, state.pending, state.failed, state.sending, state.sentAttachments]);
  useMatrixAttachmentRetention(retainedMatrixUris);

  const { epoch, navigation, matrixGeneration } = state;
  const draftKey = chatDraftKey(activeChatId);
  const draft = state.drafts[draftKey] ?? "";
  // An input that a key is pressed in as its text is replaced keeps the old text, and reports it with that key.
  const takenOut = useRef<{ draftKey: string; text: string; until: number } | null>(null);
  const setDraft = useCallback((text: string) => {
    const taken = takenOut.current;
    const typed = taken?.draftKey === draftKey && Date.now() < taken.until ? draftAfter(text, taken.text) : text;
    if (taken && typed !== text) taken.until = Date.now() + LATE_INPUT_MS;
    setState((current) => {
      const isLate = typed.startsWith(current.drafts[draftKey] ?? "");
      const drafts = writeChatDraft(current.drafts, draftKey, isLate ? typed : text);
      return drafts === current.drafts ? current : { ...current, drafts };
    });
  }, [draftKey]);

  const attachments = readAttachmentDraft(state.attachments, draftKey);
  const attachmentRoom = Math.max(0, MAX_MESSAGE_ATTACHMENTS - reservedAttachments(state, draftKey) - attachments.length);
  const unreadable = useMemo(() => (
    attachmentKinds ? unreadableAttachments(attachments, attachmentKinds) : NO_ATTACHMENTS
  ), [attachments, attachmentKinds]);
  const attachmentErrorIn = useCallback((parts: readonly ComposerAttachment[]) => (
    (attachmentKinds ? unreadableNotice(unreadableAttachments(parts, attachmentKinds)) : null)
      ?? chatAttachmentSubmissionError(catalog, selection, parts, recipeAutomatic)
  ), [attachmentKinds, catalog, selection, recipeAutomatic]);
  const attachmentError = attachmentErrorIn(attachments);
  const addAttachments = useCallback((added: readonly ComposerAttachment[]) => {
    if (added.length === 0) return;
    setState((current) => {
      // What was chosen belongs to the account and computer that were there
      // when choosing began, and to the chat it was chosen for -- which, for
      // a new chat created while the choosing went on, is the chat it became.
      if (current.epoch !== epoch) return current;
      const key = draftKey === NEW_CHAT_DRAFT_KEY && current.adopted?.navigation === navigation
        ? current.adopted.draftKey
        : draftKey;
      const waiting = readAttachmentDraft(current.attachments, key);
      const limit = MAX_MESSAGE_ATTACHMENTS - reservedAttachments(current, key);
      const eligible = added.filter((item) => !item.matrixSource || (
        scope !== null && current.matrixGeneration === matrixGeneration
      ));
      const next = appendAttachments(waiting, eligible, limit);
      return next.length === waiting.length
        ? current
        : { ...current, attachments: writeAttachmentDraft(current.attachments, key, next) };
    });
  }, [draftKey, epoch, navigation, scope, matrixGeneration]);
  const removeAttachment = useCallback((id: string) => {
    setState((current) => {
      const waiting = readAttachmentDraft(current.attachments, draftKey);
      if (!waiting.some((attachment) => attachment.id === id)) return current;
      return {
        ...current,
        attachments: writeAttachmentDraft(current.attachments, draftKey, waiting.filter((attachment) => attachment.id !== id)),
      };
    });
  }, [draftKey]);

  // One send at a time: the composer stays editable while a send is in
  // flight, and a second one would go out against the same stale revision
  // -- or, from a draft, create a second chat.
  const sendUnready = !selection || !turnModes || isSending;
  const sendHeldBack = disabled || sendUnready;

  const dispatch = useCallback((outgoing: Outgoing, fromComposer: boolean) => {
    if (!selection || !turnModes || attachmentErrorIn(outgoing.attachments)) return;
    // Felt as the message leaves, before anything has been heard back.
    tapHaptic();
    const { text, attachments: sent, chatRequestId, turnRequestId } = outgoing;
    const sentWith = outgoing.sentWith ?? { selection, turnModes };
    const optimisticId = `optimistic-${turnRequestId}`;
    // The send's callbacks land later, possibly after a switch to another
    // account or computer has replaced this state.
    const update = (change: (current: ComposerState) => ComposerState) => {
      setState((current) => (current.epoch === epoch ? change(current) : current));
    };

    update((current) => ({
      ...current,
      pending: withPending(current.pending, {
        id: optimisticId, chatId: activeChatId, text, attachments: sent, turnRequestId, chatRequestId,
        projectId: outgoing.projectId, createdAt: Date.now(), navigation, matrixGeneration, sentWith,
      }),
      ...(fromComposer ? {
        drafts: writeChatDraft(current.drafts, draftKey, ""),
        attachments: writeAttachmentDraft(current.attachments, draftKey, NO_ATTACHMENTS),
      } : {}),
      sentAttachments: rememberSentAttachments(current.sentAttachments, sent),
      sending: { draftKey, attachments: sent },
    }));
    sendMessage.mutate({
      chatId: activeChatId,
      baseRevision: detail?.record.chat.revision ?? 0,
      text,
      attachments: sent,
      selection: sentWith.selection,
      interactionMode: sentWith.turnModes.interactionMode,
      permissionMode: sentWith.turnModes.permissionMode,
      projectId: outgoing.projectId,
      chatRequestId,
      turnRequestId,
      onChatCreated: (chatId) => update((current) => {
        // Still on the new chat this was sent from: text typed and attachments
        // added while this first send was in flight belong to the chat that
        // exists. A new chat the user has started since holds something else.
        // A message from this new chat that was not sent does not move with
        // them: the computer may have admitted it in a chat of its own, and
        // turn ids are told apart per chat. Once the screen moves on it goes
        // back to the next new chat's composer, keeping its creation key.
        const stayed = current.navigation === navigation;
        return {
          ...current,
          pending: current.pending.map((message) => (message.id === optimisticId ? { ...message, chatId } : message)),
          drafts: stayed ? moveChatDraft(current.drafts, draftKey, chatDraftKey(chatId)) : current.drafts,
          attachments: stayed
            ? moveAttachmentDraft(current.attachments, draftKey, chatDraftKey(chatId))
            : current.attachments,
          adopted: stayed ? { navigation, draftKey: chatDraftKey(chatId) } : current.adopted,
        };
      }),
    }, {
      onSuccess: (admission) => update((current) => ({
        ...current,
        sending: null,
        // This send is settled, even if it was a retry of a failure whose
        // text was still being held. So are this chat's other failures whose
        // text the user already has back: text repeated later is a new
        // message, not a retry.
        failed: current.failed.filter((failed) => (
          failed.turnRequestId !== turnRequestId && (failed.held || failed.chatId !== activeChatId)
        )),
        pending: current.pending.map((message) => (
          message.id === optimisticId ? { ...message, messageId: admission.message.id } : message
        )),
      })),
      onError: () => {
        warningHaptic();
        // A failed token fetch, computer resolution, upload, chat creation,
        // or turn admission leaves the message where it was, marked as not
        // sent, so nothing that was sent is lost. Its keys stay with it.
        update((current) => {
          let next: ComposerState = {
            ...current,
            sending: null,
            pending: current.pending.map((message) => (
              message.id === optimisticId ? { ...message, failed: true } : message
            )),
          };
          const unsent = next.pending.filter((message) => message.failed);
          if (unsent.length > MAX_UNSENT_MESSAGES) next = returnToComposer(next, unsent[0]!);
          return next;
        });
      },
    });
  }, [activeChatId, detail, draftKey, epoch, navigation, matrixGeneration, selection, turnModes, sendMessage, attachmentErrorIn]);

  // The computer would refuse a turn whose attachments the model does not
  // read, after the phone had uploaded the files.
  const sendable = !sendUnready && (draft.trim().length > 0 || attachments.length > 0) && attachmentError === null;
  const canSend = sendable && !disabled;

  // A failed send whose text went back to the composer keeps its idempotency
  // keys when the same message is sent again in the same chat: if it was
  // admitted and only the response was lost, fresh IDs would create a second
  // chat and run (and bill) the prompt again. Under another project, or with
  // other attachments, it is not the same send, and the old keys would bring
  // back the first chat or message.
  const sentBefore = useCallback((text: string) => state.failed.find((failed) => (
    failed.chatId === activeChatId && failed.projectId === projectId && failed.text === text
    && sameAttachments(failed.attachments, attachments)
  )), [state.failed, activeChatId, projectId, attachments]);

  /** `typed` is what the input holds at the tap: a busy phone can take the tap before it has drawn the last keys. */
  const send = useCallback((typed: string = draft) => {
    const text = typed.trim();
    if (!canSend || (!text && attachments.length === 0)) return;
    const before = sentBefore(text);
    dispatch({
      text,
      attachments,
      projectId,
      chatRequestId: before?.chatRequestId ?? canonicalChatRequestId(),
      turnRequestId: before?.turnRequestId ?? canonicalChatRequestId(),
      sentWith: before?.sentWith,
    }, true);
  }, [canSend, draft, attachments, projectId, sentBefore, dispatch]);

  /**
   * Takes a message the computer has accepted out of a chat's composer. What
   * was typed or added after it stays.
   */
  const takeAccepted = useCallback((chatId: string, accepted: {
    text: string; attachments: readonly ComposerAttachment[]; turnRequestId: string;
  }) => {
    const key = chatDraftKey(chatId);
    takenOut.current = { draftKey: key, text: accepted.text, until: Date.now() + LATE_INPUT_MS };
    setState((current) => {
      if (current.epoch !== epoch) return current;
      const sentIds = new Set(accepted.attachments.map((attachment) => attachment.id));
      return {
        ...current,
        drafts: writeChatDraft(current.drafts, key, draftAfter(current.drafts[key] ?? "", accepted.text)),
        attachments: writeAttachmentDraft(current.attachments, key,
          readAttachmentDraft(current.attachments, key).filter((attachment) => !sentIds.has(attachment.id))),
        sentAttachments: rememberSentAttachments(current.sentAttachments, accepted.attachments),
        failed: current.failed.filter((failed) => (
          failed.turnRequestId !== accepted.turnRequestId && (failed.held || failed.chatId !== chatId)
        )),
      };
    });
  }, [epoch]);

  /** Re-evaluate failures against the current selection, including its funding options. */
  const retryErrorIn = useCallback((message: PendingMessage) => (
    message.matrixGeneration !== matrixGeneration && message.attachments?.some((part) => part.matrixSource)
      ? "Choose the Matrix files again before resending this message."
      : attachmentErrorIn(message.attachments ?? NO_ATTACHMENTS)
  ), [attachmentErrorIn, matrixGeneration]);

  /** Sends a message that was not sent again, as the same send: same keys, text, attachments, model and modes. */
  const retrySend = useCallback((id: string) => {
    const message = state.pending.find((pending) => pending.id === id && pending.failed);
    if (!message || message.chatId !== activeChatId || sendHeldBack || retryErrorIn(message)) return;
    dispatch({
      text: message.text,
      attachments: message.attachments ?? NO_ATTACHMENTS,
      projectId: message.projectId,
      chatRequestId: message.chatRequestId,
      turnRequestId: message.turnRequestId,
      sentWith: message.sentWith,
    }, false);
  }, [state.pending, activeChatId, sendHeldBack, retryErrorIn, dispatch]);

  /** Takes a message that was not sent out of the chat and back into the composer. */
  const editUnsent = useCallback((id: string) => {
    setState((current) => {
      const message = current.pending.find((pending) => pending.id === id && pending.failed);
      return message ? returnToComposer(current, message) : current;
    });
  }, []);

  // A message sent from the new chat is shown there only until the user moves
  // on: a new chat opened afterwards is a different one.
  const optimisticMessages = useMemo(() => state.pending
    .filter((message) => (
      message.chatId === activeChatId && (message.chatId !== null || message.navigation === navigation)
    ))
    .map((message) => (
      message.failed ? { ...message, retryBlocked: sendHeldBack || retryErrorIn(message) !== null } : message
    )), [state.pending, activeChatId, navigation, sendHeldBack, retryErrorIn]);
  // Keep a blocked retry actionable through the existing composer notice and
  // Edit action, without moving or discarding its text and attachments.
  const retryAttachmentError = optimisticMessages.filter((message) => message.failed).map(retryErrorIn).find(Boolean);
  const attachmentNotice = attachmentError ?? (retryAttachmentError
    ? `To retry a message: ${retryAttachmentError} Edit the message or choose another model.`
    : null);

  return {
    draft,
    setDraft,
    /** The photos and files waiting to go with the next message from the chat on screen. */
    attachments,
    /** Adds to them, each once, up to the room there is. */
    addAttachments,
    removeAttachment,
    /** How many more can be added. Places are held for attachments still being sent, or not sent. */
    attachmentRoom,
    matrixAttachmentScope: JSON.stringify([epoch, matrixGeneration, scope, activeChatId, navigation, projectId]),
    /** The waiting attachments the selected model does not read. Nothing is sent while there are any. */
    unreadableAttachments: unreadable,
    attachmentNotice,
    /** Where attachments sent from here still are on the phone, by their place on the computer. */
    sentAttachments: state.sentAttachments,
    /**
     * There is something to send and it can be sent now: nothing holds sends
     * back, no send is on its way, and the model reads what is attached.
     */
    canSend,
    send,
    isSending,
    /** As `canSend`, whatever `disabled` says: what is in the composer could go into the queue or a working run. */
    sendable,
    /** The failed send that sending this text with what is attached would repeat. It keeps that one's ids. */
    sentBefore,
    takeAccepted,
    /**
     * Sent messages to show in the chat on screen until the server's copies
     * arrive, oldest first. Those that were not sent are marked `failed`, with
     * `retryBlocked` when they cannot be sent again right now.
     */
    optimisticMessages,
    retrySend,
    editUnsent,
  };
}
