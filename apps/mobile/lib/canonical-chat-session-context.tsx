import type { CanonicalChatModelSelection } from "@matrix-os/contracts";
import {
  createContext,
  use,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useAuth } from "@clerk/clerk-expo";
import { useQueryClient } from "@tanstack/react-query";

import { createCanonicalChatCacheSync, type CanonicalChatCacheSync } from "@/lib/canonical-chat-cache-sync";
import { createCanonicalChatEventSource, type CanonicalChatInvalidation } from "@/lib/canonical-chat-events";
import { mobileQueryKeys } from "@/lib/requests";
import { HOSTED_GATEWAY_URL } from "@/lib/storage";
import { useCanonicalChats } from "@/lib/queries/use-canonical-chats";

interface CanonicalChatSessionContextValue {
  /** The chat currently shown, or null for a draft chat not yet created. */
  activeChatId: string | null;
  /** User-driven: opens an existing chat. */
  selectChat: (id: string) => void;
  /**
   * User-driven: starts a blank draft — no chat is created until the first
   * send. Pass a projectId to pre-select it (e.g. "New chat" from within a
   * project's section in the drawer).
   */
  startDraftChat: (projectId?: string | null) => void;
  /**
   * Leaves the chat with this id, if it is the open one, for a blank draft: it
   * was archived or deleted. Nobody asked for a new chat, so the keyboard stays
   * down.
   */
  leaveChat: (id: string) => void;
  /**
   * How many times `startDraftChat` has been called. The chat screen puts the
   * cursor in its composer when this changes: asking for a new chat is the
   * one thing that should open the keyboard without a tap on the composer.
   */
  draftChatRequests: number;
  /**
   * Binds the id of a chat the draft flow just lazily created on first send —
   * unlike `selectChat`, this does not reset `selectionOverride` or
   * `permissionModeOverride` (what was just used to create it stays
   * authoritative).
   */
  bindDraftChatId: (id: string) => void;
  /** The model/harness the user explicitly picked for the active chat, if any. */
  selectionOverride: CanonicalChatModelSelection | null;
  setSelectionOverride: (selection: CanonicalChatModelSelection) => void;
  /**
   * The permission mode the user picked for the active chat, if any. Like
   * `selectionOverride` it is cleared when another chat is opened or a new one
   * started, and kept when a draft becomes a chat. It applies only to the
   * account and computer it was picked on.
   */
  permissionModeOverride: string | null;
  setPermissionModeOverride: (mode: string) => void;
  /**
   * The Project a draft chat should be created in, if the user picked one.
   * Only meaningful before the chat exists -- an existing chat's project is
   * set once at creation (see use-send-chat-message.ts) and isn't repointed
   * from here.
   */
  selectedProjectId: string | null;
  setSelectedProjectId: (projectId: string | null) => void;
  /** Fires on any invalidation for the active chat or a full-refresh signal. */
  subscribe: (listener: (event: CanonicalChatInvalidation) => void) => () => void;
  /**
   * Whether the chat event stream is connected and delivering changes as they
   * happen. While it is, queries rely on it instead of polling.
   */
  streamLive: boolean;
}

const CanonicalChatSessionContext = createContext<CanonicalChatSessionContextValue>({
  activeChatId: null,
  selectChat: () => {},
  startDraftChat: () => {},
  leaveChat: () => {},
  draftChatRequests: 0,
  bindDraftChatId: () => {},
  selectionOverride: null,
  setSelectionOverride: () => {},
  permissionModeOverride: null,
  setPermissionModeOverride: () => {},
  selectedProjectId: null,
  setSelectedProjectId: () => {},
  subscribe: () => () => {},
  streamLive: false,
});

export function useCanonicalChatSession(): CanonicalChatSessionContextValue {
  return use(CanonicalChatSessionContext);
}

export function CanonicalChatSessionProvider({ children }: { children: ReactNode }) {
  const [activeChatId, setActiveChatId] = useState<string | null>(null);
  const [selectionOverride, setSelectionOverride] = useState<CanonicalChatModelSelection | null>(null);
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(null);
  const [draftChatRequests, setDraftChatRequests] = useState(0);
  const [streamLive, setStreamLive] = useState(false);
  const { getToken, userId } = useAuth();
  const { computer } = useCanonicalChats();
  const queryClient = useQueryClient();
  const eventSourceRef = useRef<ReturnType<typeof createCanonicalChatEventSource> | null>(null);
  const cacheSyncRef = useRef<CanonicalChatCacheSync | null>(null);
  const computerKey = computer ? `${computer.handle}:${computer.runtimeSlot}` : null;
  // This provider outlives sign-out and a computer switch, so the mode is kept
  // with the account and computer it was picked on, as the remembered choice
  // is: a mode left on an unsent draft never reaches another account's first
  // message, or another computer's.
  const modeScope = `${userId ?? "signed-out"}:${computerKey ?? "none"}`;
  const [pickedMode, setPickedMode] = useState<{ scope: string; mode: string } | null>(null);
  const permissionModeOverride = pickedMode?.scope === modeScope ? pickedMode.mode : null;
  const setPermissionModeOverride = useCallback(
    (mode: string) => setPickedMode({ scope: modeScope, mode }),
    [modeScope],
  );

  useEffect(() => {
    if (!computerKey || !computer) return;
    const source = createCanonicalChatEventSource({
      gatewayUrl: `${HOSTED_GATEWAY_URL}${computer.gatewayPath}`,
      getToken: async () => getToken(),
    });
    eventSourceRef.current = source;
    source.subscribeLive(setStreamLive);
    source.connect();
    return () => {
      eventSourceRef.current = null;
      // Also reports the stream as no longer live before dropping its listeners.
      source.disconnect();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [computerKey]);

  useEffect(() => {
    const source = eventSourceRef.current;
    if (!source) return;
    const sync = createCanonicalChatCacheSync({
      queryClient,
      chatsKey: mobileQueryKeys.canonicalChats(userId ?? "signed-out", computerKey ?? "none"),
      // The Agents tab's badge counts agents waiting on the person.
      agentStatusesKey: mobileQueryKeys.agentStatusesAll(userId ?? "signed-out", computerKey ?? "none"),
    });
    cacheSyncRef.current = sync;
    const unsubscribe = source.subscribe(sync.handle);
    return () => {
      unsubscribe();
      cacheSyncRef.current = null;
      sync.dispose();
    };
  }, [computerKey, userId, queryClient]);

  // Separate from the effect above so that opening another chat does not
  // rebuild the sync, which would drop a chat-list refresh it still owes.
  useEffect(() => {
    const uid = userId ?? "signed-out";
    cacheSyncRef.current?.setActiveChat(activeChatId ? {
      chatId: activeChatId,
      detailKey: mobileQueryKeys.canonicalChatDetail(uid, computerKey ?? "none", activeChatId),
      botKey: computer
        ? mobileQueryKeys.botChat(uid, `${HOSTED_GATEWAY_URL}${computer.gatewayPath}`, activeChatId)
        : null,
    } : null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeChatId, computerKey, userId, queryClient]);

  // The chat open now, for an answer that arrives after another was opened.
  const activeChatRef = useRef(activeChatId);
  useEffect(() => { activeChatRef.current = activeChatId; }, [activeChatId]);

  const selectChat = useCallback((id: string) => {
    setActiveChatId(id);
    setSelectionOverride(null);
    setPickedMode(null);
    setSelectedProjectId(null);
  }, []);

  const startDraftChat = useCallback((projectId: string | null = null) => {
    setActiveChatId(null);
    setSelectionOverride(null);
    setPickedMode(null);
    setSelectedProjectId(projectId);
    setDraftChatRequests((count) => count + 1);
  }, []);

  const leaveChat = useCallback((id: string) => {
    if (activeChatRef.current !== id) return;
    setActiveChatId(null);
    setSelectionOverride(null);
    setPickedMode(null);
    setSelectedProjectId(null);
  }, []);

  const bindDraftChatId = useCallback((id: string) => {
    setActiveChatId(id);
  }, []);

  const subscribe = useCallback((listener: (event: CanonicalChatInvalidation) => void) => {
    const source = eventSourceRef.current;
    if (!source) return () => {};
    return source.subscribe(listener);
  }, []);

  const value = useMemo<CanonicalChatSessionContextValue>(
    () => ({
      activeChatId,
      selectChat,
      startDraftChat,
      leaveChat,
      draftChatRequests,
      bindDraftChatId,
      selectionOverride,
      setSelectionOverride,
      permissionModeOverride,
      setPermissionModeOverride,
      selectedProjectId,
      setSelectedProjectId,
      subscribe,
      streamLive,
    }),
    [
      activeChatId,
      selectChat,
      startDraftChat,
      leaveChat,
      draftChatRequests,
      bindDraftChatId,
      selectionOverride,
      permissionModeOverride,
      setPermissionModeOverride,
      selectedProjectId,
      subscribe,
      streamLive,
    ],
  );

  return <CanonicalChatSessionContext value={value}>{children}</CanonicalChatSessionContext>;
}
