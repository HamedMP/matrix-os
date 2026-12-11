"use client";
import type { BrowserPermissionClient } from "@matrix-os/ui";
import type { BrowserPermissionChoice } from "@matrix-os/contracts";
import type { CanonicalSubmitChatInputRequest } from "@matrix-os/contracts";

import type { ChatAgentClient, ChatCollaborationView } from "@matrix-os/ui";
import type { CanonicalChatQueuedTurn } from "@matrix-os/contracts";
import { useState, useEffect, useCallback, useRef } from "react";
import { useSocket, type ServerMessage } from "@/hooks/useSocket";
import { useConversation } from "@/hooks/useConversation";
import { reduceChat, hydrateMessages, type ChatMessage } from "@/lib/chat";
import { getGatewayUrl } from "@/lib/gateway";
import type { CanonicalChatResourceReference, CanonicalChatApprovalDecision, CanonicalChatModelSelection } from "@matrix-os/contracts";

const GATEWAY_URL = getGatewayUrl();
const GATEWAY_FETCH_TIMEOUT_MS = 10_000;

interface QueuedMessage {
  text: string;
  displayText?: string;
  requestId: string;
  model?: string;
  effort?: string;
  accessSourceId?: string;
}

const MAX_SEEN_REPLAY_EVENTS = 2_000;

export interface ChatState {
  navigationFresh?:boolean;
  /** The global navigation window was cut off, so older Chats may be missing from it. */
  navigationTruncated?:boolean;
  /** Changes on every Chat change except streamed run text. */
  chatChangeRevision?:number;
  chatReadStateUpdates?: readonly import("@matrix-os/ui").ChatNavigationRecord[];
  /** The newest run start/end/wait changes, each tagged with its revision. */
  chatRunStatusChange?:import("@/hooks/useCanonicalChatState").ChatRunStatusChanges;
  /** WS-5 Plan mode: the latest message is the reply of a completed Plan run (Approve plan). */
  planAwaitingApproval?: boolean;
  navigationPage?: import("@/lib/canonical-chat-client").CanonicalShellChatClient["navigationPage"];
  searchConversations?: import("@/lib/canonical-chat-client").CanonicalShellChatClient["search"];
  navigationUpdatedAt?: number;
  navigationClassifications?:readonly {chatId:string;classification:import("@matrix-os/contracts").CanonicalChatNavigationItem["classification"]}[];
  collaborationView?: ChatCollaborationView;
  openSharedChat?: (scopeId: string) => void;
  openSharedProject?: (scopeId: string) => void;
  openSharedHome?: () => void;
  unreadOnly?: boolean;
  setUnreadOnly?: (value: boolean) => void;
  readState?: import("@matrix-os/contracts").CanonicalChatReadState;
  displayedThroughSeq?: number;
  updateReadState?: (chatId: string, input: import("@matrix-os/contracts").CanonicalUpdateChatReadStateRequest) => Promise<boolean>;
  agentClient?: ChatAgentClient;
  browserPermissions?: BrowserPermissionClient;
  readApprovalDiff?: import("@matrix-os/client").ReadChatApprovalDiff;
  agentSummaryClient?: ChatAgentClient;
  authorityKey?: string;
  gatewayUrl?: string;
  composerIdentity?: object;
  isCurrentAuthority?: () => boolean;
  botEventRevision?: number;
  routineOriginEvents?: import("@matrix-os/ui").CanonicalChatEventConsumer;
  routineOriginChat?: import("@matrix-os/ui/routine-origin").RoutineOriginChat;
  queuedTurns?: CanonicalChatQueuedTurn[];
  cancelQueuedTurn?: (id: string) => Promise<boolean>;
  steerQueuedTurn?: (id: string) => Promise<boolean>;
  /** The active run accepts queued turns as same-run steering. */
  canSteerQueuedTurns?: boolean;
  /** `submitMessage` honours `editQueuedTurnId` (canonical Chat), so queued rows can offer Edit. */
  canEditQueuedTurns?: boolean;
  /** The open Chat's project, or the project a new Chat will be created in. */
  chatProjectId?: string;
  /** Verified active/latest-run scope; unavailable must never fall back to main. */
  chatFileScope?: import("@matrix-os/contracts").CanonicalChatFileScope;
  projectSkillRootAvailable?: boolean | "pending";
  /** Picks the project for a new Chat or moves the open Chat; resolves false when it was not saved. */
  setChatProject?: (projectId: string | null) => Promise<boolean>;
  messages: ChatMessage[];
  sessionId: string | undefined;
  /** Identity of the matching detail currently available to render. */
  loadedChatId?: string;
  busy: boolean;
  /** Cancellable run from the selected canonical Chat detail, separate from admission/loading. */
  activeRunId?: string;
  botSetupReview?: import("@matrix-os/ui").BotSetupReview;
  /** Name of the currently-running tool, or null when the agent is just
      generating text. */
  currentTool: string | null;
  connected: boolean;
  queue: QueuedMessage[];
  providerSelection?: CanonicalChatModelSelection;
  executionControls?: import("@matrix-os/contracts").CanonicalChatExecutionControls;
  boundProviderInstanceId?: string;
  /** The harness the open Chat is bound to (its first Turn locks it), for Studio's approval title. */
  boundProviderDriverKind?: import("@matrix-os/contracts").CanonicalProviderDriverKind;
  /** Settled replies by message id and the completed run behind each, for Studio's reply meta row (Figma 34.12). */
  replyRuns?: ReadonlyMap<string, import("@matrix-os/ui").ChatReplyRun>;
  conversations: ReturnType<typeof useConversation>["conversations"];
  activeConversationTitle?: string;
  renameConversation?: (id: string, title: string) => Promise<boolean>;
  /** Permanently deletes a Chat; resolves false when the server refused it. */
  deleteConversation?: (id: string) => Promise<boolean>;
  archiveConversation?: (id: string) => Promise<{ chatId: string; revision: number } | null>;
  restoreConversation?: (id: string, revision: number) => Promise<boolean>;
  listArchivedConversations?: (cursor?: string) => Promise<import("@matrix-os/contracts").CanonicalChatListResponse>;
  archiveProjectChats?: (projectId: string) => Promise<{ archived: Array<{ chatId: string; revision: number }>; archivedCount: number; skippedCount: number } | null>;
  restoreArchivedChats?: (chats: Array<{ chatId: string; revision: number }>) => Promise<readonly string[]>;
  chatRowActions?: ReturnType<typeof import("@/lib/canonical-chat-client").createCanonicalChatRowActions>;
  archiveClient?: import("@matrix-os/ui").ChatArchiveClient;
  sideChatClient?: import("@matrix-os/ui").SideChatClient;
  terminalSessionIds?: readonly string[];
  composerDraftRequest: { id: number; text: string; merge?: boolean } | null;
  /** `merge` keeps the owner's own text and adds the request below it. */
  requestComposerDraft: (text: string, options?: { merge?: boolean }) => void;
  consumeComposerDraft: (id: number) => void;
  submitMessage: (
    text: string,
    files?: Array<{ name: string; type: string; data: string }>,
    options?: ChatSubmitOptions,
  ) => void | Promise<boolean>;
  newChat: (projectId?: string) => Promise<void>;
  switchConversation: (id: string) => void;
  /** Stops the in-flight agent run. No-op if nothing is running. */
  abortCurrent: () => void;
  submitInput?: (runId: string, requestId: string, input: Omit<CanonicalSubmitChatInputRequest, "clientRequestId">) => Promise<boolean>;
  submitApproval?: (
    runId: string,
    approvalId: string,
    decision: CanonicalChatApprovalDecision,
    browserChoice?: BrowserPermissionChoice,
  ) => Promise<boolean>;
  /** Retries a failed turn; resolves false when the retry was not admitted. */
  retryTurn?: (turnId: string) => Promise<boolean>;
  browserRetry?: import("@matrix-os/ui/browser-runs").ChatBrowserRetry;
}

export interface ChatSubmitOptions {
  /** Receives the new Chat ID when admission will open it from this draft. */
  onAccepted?: (openedChatId?: string) => void;
  /** The pending message is visible in the transcript; the composer may let the draft go. */
  onShown?: () => void;
  /** The gateway might have accepted the send even though acknowledgement was unavailable. */
  onAdmissionUnconfirmed?: () => void;
  resources?: CanonicalChatResourceReference[];
  clientRequestId?: string;
  displayText?: string;
  promptText?: string;
  /** The selected Skill belongs to this project’s primary checkout. */
  projectSkillProjectId?: string;
  instanceId?: string;
  model?: string;
  interactionMode?: string;
  permissionMode?: string;
  modelOptions?: Array<{ id: string; value: string | boolean }>;
  effort?: string;
  accessSourceId?: string;
  /** WS-5 A3: the message this turn replies to; the gateway quotes it. */
  replyToMessageId?: string;
  /**
   * Figma 5.12 Steer now: queue behind the active run, then move the queued turn into that run when it takes
   * same-run steering. If steering is refused the turn stays queued.
   */
  steerActiveRun?: boolean;
  /** The queued row's Edit: save this send as the queued turn's new text instead of a new turn (parity with Electron). */
  editQueuedTurnId?: string;
}

export function useChatState(): ChatState {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [sessionId, setSessionId] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);
  const [currentTool, setCurrentTool] = useState<string | null>(null);
  const [queue, setQueue] = useState<QueuedMessage[]>([]);
  const [composerDraftRequest, setComposerDraftRequest] = useState<{ id: number; text: string; merge?: boolean } | null>(null);
  const composerDraftSequence = useRef(0);
  const { connected, connectionEpoch, subscribe, send } = useSocket();
  const { conversations, load } = useConversation();
  const sessionRef = useRef(sessionId);
  const lastReattachKeyRef = useRef<string | null>(null);
  const seenReplayEventIdsRef = useRef<Set<string>>(new Set());
  // Tracks the requestId of the in-flight run so abortCurrent() can target
  // the right server-side AbortController. Cleared on terminal events.
  const currentRequestIdRef = useRef<string | null>(null);
  const queueRef = useRef<QueuedMessage[]>([]);
  // react-doctor-disable-next-line react-hooks-js/refs -- latest-value mirror of sessionId, read synchronously inside the async WS message handler (which is registered once via a stable subscribe and must not re-subscribe on every sessionId change); writing it in render keeps the mirror current for those deferred reads
  sessionRef.current = sessionId;

  useEffect(() => {
    if (conversations.length === 0) return;
    let aborted = false;

    const sorted = conversations.toSorted(
      (a, b) => b.updatedAt - a.updatedAt,
    );
    const latest = sorted[0];

    if (!sessionId && latest.messageCount > 0) {
      load(latest.id)
        .then((conv) => {
          if (!aborted && conv) {
            setSessionId(conv.id);
            setMessages(hydrateMessages(conv.messages));
          }
        })
        .catch((err) => {
          if (!aborted) {
            console.warn(`[chat] Failed to restore conversation "${latest.id}":`, err);
          }
        });
    }

    return () => {
      aborted = true;
    };
  }, [conversations, sessionId, load]);

  useEffect(() => {
    if (!connected || !sessionId) return;
    const key = `${sessionId}:${connectionEpoch}`;
    if (lastReattachKeyRef.current === key) return;
    lastReattachKeyRef.current = key;
    send({ type: "switch_session", sessionId });
  }, [connected, connectionEpoch, sessionId, send]);

  // react-doctor-disable-next-line react-doctor/no-cascading-set-state -- the multiple setState calls (setBusy/setCurrentTool/setQueue/setSessionId/setMessages) all fire from inside the async WebSocket message handler in response to discrete server events (a run's init -> tool -> result/error/aborted transition), never synchronously during render, so they are event-driven transitions and not a render-time cascade
  useEffect(() => {
    return subscribe((msg: ServerMessage) => {
      const eventId = "eventId" in msg && typeof msg.eventId === "string" ? msg.eventId : null;
      if (eventId) {
        const seen = seenReplayEventIdsRef.current;
        if (seen.has(eventId)) return;
        seen.add(eventId);
        while (seen.size > MAX_SEEN_REPLAY_EVENTS) {
          const oldest = seen.values().next().value;
          if (!oldest) break;
          seen.delete(oldest);
        }
      }

      if (msg.type === "kernel:init") {
        setSessionId(msg.sessionId);
        if (msg.requestId) {
          currentRequestIdRef.current = msg.requestId;
        }
        setBusy(true);
        return;
      }

      if (msg.type === "kernel:tool_start") {
        setCurrentTool(msg.tool);
        setMessages((prev) => reduceChat(prev, msg));
        return;
      }

      if (msg.type === "kernel:tool_end") {
        setCurrentTool(null);
        setMessages((prev) => reduceChat(prev, msg));
        return;
      }

      if (
        msg.type === "kernel:result" ||
        msg.type === "kernel:error" ||
        msg.type === "kernel:aborted"
      ) {
        setBusy(false);
        setCurrentTool(null);
        currentRequestIdRef.current = null;

        // Abort clears the queue: stopping means "I changed my mind".
        // Result/error drain the next queued message as before.
        if (msg.type === "kernel:aborted") {
          queueRef.current = [];
          setQueue([]);
        } else {
          const [next, ...rest] = queueRef.current;
          if (next) {
            queueRef.current = rest;
            setQueue(rest);
            send({
              type: "message",
              text: next.text,
              displayText: next.displayText,
              sessionId: sessionRef.current,
              requestId: next.requestId,
              model: next.model,
              effort: next.effort,
              accessSourceId: next.accessSourceId,
            });
            currentRequestIdRef.current = next.requestId;
            setBusy(true);
          }
        }

        if (msg.type === "kernel:error" || msg.type === "kernel:aborted") {
          setMessages((prev) => reduceChat(prev, msg));
        }
        return;
      }

      setMessages((prev) => reduceChat(prev, msg));
    });
  }, [subscribe, send]);

  // react-doctor-disable-next-line react-doctor/react-compiler-no-manual-memoization -- returned hook API / stable identity for effect dep
  const submitMessage = useCallback(
    (
      text: string,
      _files?: Array<{ name: string; type: string; data: string }>,
      options?: { displayText?: string; promptText?: string; model?: string; effort?: string; accessSourceId?: string },
    ) => {
      if (!text) return;

      const requestId = `req-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const outboundText = options?.promptText?.trim() || text;
      const displayText = options?.displayText?.trim() || text;

      setMessages((prev) => [
        ...prev,
        {
          id: `user-${Date.now()}`,
          role: "user",
          content: displayText,
          timestamp: Date.now(),
          requestId,
        },
      ]);

      if (busy) {
        const nextQueue = [...queueRef.current, {
          text: outboundText,
          displayText,
          requestId,
          model: options?.model,
          effort: options?.effort,
          accessSourceId: options?.accessSourceId,
        }];
        queueRef.current = nextQueue;
        setQueue(nextQueue);
      } else {
        send({
          type: "message",
          text: outboundText,
          displayText,
          sessionId,
          requestId,
          model: options?.model,
          effort: options?.effort,
          accessSourceId: options?.accessSourceId,
        });
        currentRequestIdRef.current = requestId;
        setBusy(true);
      }
    },
    [busy, send, sessionId],
  );

  // react-doctor-disable-next-line react-doctor/react-compiler-no-manual-memoization -- returned hook API / stable identity for effect dep
  const abortCurrent = useCallback(() => {
    const requestId = currentRequestIdRef.current;
    if (!requestId) return;
    send({ type: "abort", requestId });
    // Don't optimistically clear busy here -- wait for kernel:aborted from
    // the server so the message log stays consistent with the real run
    // state. The server-side abort takes ~50ms; visible stop button can
    // show a "stopping..." pending state in the meantime if needed.
  }, [send]);

  const requestComposerDraft = useCallback((text: string, options?: { merge?: boolean }) => {
    setComposerDraftRequest({ id: ++composerDraftSequence.current, text, ...(options?.merge ? { merge: true } : {}) });
  }, []);

  const consumeComposerDraft = useCallback((id: number) => {
    setComposerDraftRequest((current) => current?.id === id ? null : current);
  }, []);

  // react-doctor-disable-next-line react-doctor/react-compiler-no-manual-memoization -- returned hook API / stable identity for effect dep
  const newChat = useCallback(async () => {
    setMessages([]);
    queueRef.current = [];
    setQueue([]);
    try {
      const res = await fetch(`${GATEWAY_URL}/api/conversations`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
        signal: AbortSignal.timeout(GATEWAY_FETCH_TIMEOUT_MS),
      });
      if (res.ok) {
        const { id } = await res.json();
        setSessionId(id);
      } else {
        setSessionId(undefined);
      }
    } catch (err) {
      console.warn("[chat] Failed to create conversation:", err);
      setSessionId(undefined);
    }
  }, []);

  // react-doctor-disable-next-line react-doctor/react-compiler-no-manual-memoization -- returned hook API / stable identity for effect dep
  const switchConversation = useCallback(
    (id: string) => {
      load(id)
        .then((conv) => {
          if (conv) {
            setSessionId(conv.id);
            setMessages(hydrateMessages(conv.messages));
            queueRef.current = [];
            setQueue([]);
          }
        })
        .catch((err) => {
          console.warn(`[chat] Failed to switch to conversation "${id}":`, err);
        });
    },
    [load],
  );

  return {
    messages,
    sessionId,
    busy,
    currentTool,
    connected,
    queue,
    conversations,
    composerDraftRequest,
    requestComposerDraft,
    consumeComposerDraft,
    submitMessage,
    newChat,
    switchConversation,
    abortCurrent,
  };
}
