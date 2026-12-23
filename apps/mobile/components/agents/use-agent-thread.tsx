import {
  MATRIX_BOT_SELECTION,
  type BotInteraction,
  type CanonicalChatDetailResponse,
  type CanonicalChatModelSelection,
  type CanonicalProviderCatalog,
  type ChatAgent,
} from "@matrix-os/contracts";
import { useCallback, useMemo } from "react";
import { Linking } from "react-native";
import { useAuth } from "@clerk/clerk-expo";

import { activeChatRun, chatLoadState } from "@/components/chat/chat-screen-state";
import { chatQueueProps, composerInput } from "@/components/chat/chat-queue-props";
import { composerAddProps } from "@/components/chat/composer-add";
import { useChatThread } from "@/components/chat/use-chat-thread";
import { defaultTurnModes } from "@/lib/canonical-chat-selection";
import { supportedAttachmentKinds } from "@/lib/chat-attachments";
import { useBotChat } from "@/lib/queries/use-bot-chat";
import { useCanonicalChatDetail } from "@/lib/queries/use-canonical-chat-detail";
import { useMarkChatRead } from "@/lib/queries/use-mark-chat-read";
import { useChatProviderCatalog } from "@/lib/queries/use-chat-provider-catalog";
import { useComposerSpeech } from "@/lib/speech/use-composer-speech";
import { HOSTED_GATEWAY_URL } from "@/lib/storage";
import { useChatComposer } from "@/lib/use-chat-composer";
import { useChatQueue } from "@/lib/use-chat-queue";
import { useSessionTokenWarmup } from "@/lib/use-session-token-warmup";

import {useNativeRoutineMessages} from "./schedules/use-routine-messages";
import {NativeRoutineMessageReadNotice} from "./schedules/RoutineMessage";
import {routineMessageTimeline,routineOccurrenceOutcome} from "@matrix-os/ui/bot-routine-transcript";
import type {TranscriptMessage} from "@/lib/canonical-chat-transcript";
import { PendingInteractions } from "./interactions/PendingInteractions";
import { useAgentChatSync } from "./use-agent-chat-sync";

const NO_INTERACTIONS: BotInteraction[] = [];
const TEMPLATE_AGENT_MODES = { interactionMode: "default", permissionMode: "default" };

/** Opens the page where a service is connected. Only a secure link is ever opened. */
export async function openConsentPage(url: string): Promise<void> {
  if (new URL(url).protocol !== "https:") throw new Error("Invalid consent link");
  await Linking.openURL(url);
}

/**
 * The model and modes an agent's turns are sent with. An agent made from a
 * template always runs on the computer's own agent route; any other runs on
 * what its chat was last sent with.
 */
export function agentTurnSetup({ agent, fromTemplate, detail, catalog }: {
  agent: Pick<ChatAgent, "recipeRef" | "selection"> | null;
  /** The chat is known to belong to a template agent, whatever is known of the agent itself. */
  fromTemplate: boolean;
  detail: CanonicalChatDetailResponse | null;
  catalog: CanonicalProviderCatalog | null;
}): { selection: CanonicalChatModelSelection | null; turnModes: { interactionMode: string; permissionMode: string } | null } {
  if (fromTemplate || agent?.recipeRef) return { selection: MATRIX_BOT_SELECTION, turnModes: TEMPLATE_AGENT_MODES };
  const selection = detail?.record.chat.currentSelection ?? agent?.selection ?? null;
  return { selection, turnModes: defaultTurnModes(catalog, selection) };
}

/**
 * An agent's chat, read and sent to by its id. Nothing here reads or changes
 * the Chats tab's active chat. `chatId` is null until the chat is found.
 */
export function useAgentThread({ agent, chatId, showRoutineHistory = false, readOnly = false }: { agent: ChatAgent | null; chatId: string | null; showRoutineHistory?: boolean; readOnly?: boolean }) {
  const { isSignedIn, userId } = useAuth();
  const warmSessionToken = useSessionTokenWarmup();
  const { detail, computer, refresh, isError: chatReadFailed, reload: reloadChat } = useCanonicalChatDetail(chatId);
  useMarkChatRead(chatReadFailed ? null : detail, chatId);
  const gatewayUrl = computer ? `${HOSTED_GATEWAY_URL}${computer.gatewayPath}` : null;
  // Only an agent made from a template has a status to read.
  const botChat = useBotChat(agent && !agent.recipeRef ? null : chatId, gatewayUrl);
  const { catalog } = useChatProviderCatalog();
  useAgentChatSync(chatId);

  const { selection, turnModes } = agentTurnSetup({ agent, fromTemplate: Boolean(botChat.snapshot), detail, catalog });
  const attachmentKinds = supportedAttachmentKinds(catalog, selection);
  const composer = useChatComposer({
    scope: computer ? `${userId ?? ""}:${computer.handle}:${computer.runtimeSlot}` : null,
    activeChatId: chatId,
    detail,
    selection,
    catalog,
    recipeAutomatic: Boolean(botChat.snapshot || agent?.recipeRef),
    turnModes,
    projectId: null,
    attachmentKinds,
    // Without a chat id a send would start a new chat, which is not this
    // agent's; a chat is sent to at the revision it was read at; and the
    // computer refuses a turn while another runs, which the queue is for.
    disabled: readOnly || chatId === null || !detail || activeChatRun(detail) !== undefined,
  });
  const {
    draft, setDraft, attachments, addAttachments, removeAttachment, attachmentRoom, unreadableAttachments, attachmentNotice, matrixAttachmentScope,
    sentAttachments, isSending, optimisticMessages, retrySend, editUnsent,
  } = composer;
  const queue = useChatQueue({ chatId, detail, composer, selection, turnModes, disabled: readOnly || !detail });

  const { messages:threadMessages, running, onStop, renderRequest, renderResults, renderComputerPhoto } = useChatThread({
    chatId,
    detail,
    gatewayUrl,
    refresh,
    optimisticMessages,
    sentAttachments,
    steeredId: queue.steeredId,
  });
  const routineMessages=useNativeRoutineMessages(chatId,Boolean(showRoutineHistory||agent?.recipeRef));
  const messages=useMemo(()=>routineMessageTimeline(threadMessages,routineMessages.occurrences,
    message=>message.role==="user"?detail?.turns.find(turn=>turn.inputMessageId===message.id)?.clientRequestId:undefined,
    message=>message.createdAt,true).map((row):TranscriptMessage=>row.kind==="message"?{...row.value,...(row.occurrence?{scheduled:row.occurrence}:{})}:{
      id:`scheduled:${row.occurrence.fire.fireId}`,role:"user",text:routineOccurrenceOutcome(row.occurrence),
      toolCalls:[],activities:[],isRunning:false,createdAt:Date.parse(row.occurrence.fire.scheduledFor),scheduled:row.occurrence,scheduleEvent:true,
    }),[threadMessages,routineMessages.occurrences,detail]);
  const busy = isSending || running;
  const signedIn = Boolean(isSignedIn);
  const unsentActions = useMemo(() => ({ onRetry: retrySend, onEdit: editUnsent }), [retrySend, editUnsent]);

  const handleDraftChange = useCallback((text: string) => {
    setDraft(text);
    warmSessionToken();
  }, [setDraft, warmSessionToken]);

  const { queued, composer: sendProps } = chatQueueProps(queue, { enabled: signedIn && !readOnly });
  const { draftKey, ...input } = composerInput(queue, { chatId, draft, onChangeDraft: handleDraftChange });
  const speech = useComposerSpeech({ draftKey, ...input, enabled: signedIn });

  const interactions = botChat.snapshot?.interactions ?? NO_INTERACTIONS;

  return {
    /** The agent's status and the actions on it. Its `snapshot` is null for an agent with no status to read. */
    botChat,
    gatewayUrl,
    catalog,
    messages,
    renderRequest,
    renderResults,
    renderComputerPhoto,
    /** The found chat's messages are loading, could not be read, or are there. */
    chatState: chatLoadState({ chatId, loaded: Boolean(detail), failed: chatReadFailed, shownMessages: messages.length }),
    /** Reads the found chat again after it could not be read. */
    reloadChat,
    /** What a message that was not sent offers. */
    unsentActions,
    /** What the agent is waiting on the person for, drawn after the newest message. */
    footer: interactions.length > 0 || routineMessages.failed || routineMessages.incomplete ? <> {interactions.length > 0 ? (
      <PendingInteractions
        interactions={interactions}
        actionsAvailable={!botChat.isError}
        onResolve={botChat.resolve}
        onRefresh={botChat.refresh}
        onConnectUrl={openConsentPage}
      />
    ) : null}<NativeRoutineMessageReadNotice failed={routineMessages.failed} incomplete={routineMessages.incomplete} loading={routineMessages.loading} retry={routineMessages.retry}/></> : null,
    /** The messages waiting for their turn. */
    queued,
    composer: {
      ...input,
      ...sendProps,
      editable: signedIn && !readOnly,
      onFocus: warmSessionToken,
      running: busy,
      onStop,
      speech,
      ...composerAddProps({
        catalog,
        selection,
        kinds: attachmentKinds,
        attachments,
        room: attachmentRoom,
        unreadable: unreadableAttachments,
        attachmentNotice,
        onAdd: addAttachments,
        onRemove: removeAttachment,
        draft,
        onChangeDraft: handleDraftChange,
        enabled: signedIn,
        matrix: gatewayUrl && !readOnly && !isSending && !chatReadFailed
          && detail?.record.chat.ownerScope.type === "personal" && !detail.record.chat.collaboration
          ? { gatewayUrl, scope: matrixAttachmentScope } : undefined,
      }),
    },
  };
}
