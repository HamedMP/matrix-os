"use client";
import { botSetupReview, chatReplyRuns, planAwaitingApproval, QUEUED_EDIT_SAVE_FAILED, queuedTurnEditParts, type CanonicalChatClientAdmission } from "@matrix-os/ui";
import { randomUUID } from "@matrix-os/ui/random-uuid";
import { browserRetryTarget } from "@matrix-os/ui/browser-runs";
import { createCanonicalChatRowActions } from "@/lib/canonical-chat-client";
import { browserPermissionRequest, canonicalChatFileScope, type BrowserPermissionChoice } from "@matrix-os/contracts";

import {
  generatedChatTitle,
  mergeCanonicalChatRecord,
  mergeChatNavigationRecord,
  type ChatNavigationRecord,
  mergeChatReadState,
  sharedChatMembershipFromProjection,
  type ChatCollaborationView,
} from "@matrix-os/ui";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  CollaborationIdSchema,
  CollaborationRevisionSchema,
  type CanonicalChatMessagePart,
  type CanonicalChatApprovalDecision,
  type CanonicalSubmitChatInputRequest,
  type CanonicalChatDetailResponse,
  canonicalChatApprovals,
  canonicalChatDisplayedIncomingSeq,
  canonicalChatExecutionControls,
} from "@matrix-os/contracts";
import {
  createChatMentionRequestTracker,
  createSharedCanonicalChatEventSource,
  createCanonicalChatRefresh,
  useCanonicalChatStopRecovery,
  applyCanonicalChatContent,
  type CanonicalChatEventConnectionState,
  type CanonicalChatInvalidation,
} from "@matrix-os/ui";
import { useShellChatNavigation } from "./useChatNavigation";
import { useUnreadChatNavigation } from "./useUnreadChatNavigation";
import { useCanonicalChatAuthority } from "./useCanonicalChatAuthority";
import { useCanonicalChatSelection } from "./useCanonicalChatSelection";
import { useSocket } from "@/hooks/useSocket";
import type { ChatState, ChatSubmitOptions } from "@/hooks/useChatState";
import { getGatewayUrl } from "@/lib/gateway";
import {
  CanonicalShellChatRequestError,
  createCanonicalShellChatClient,
  canonicalShellChatFailureMessage,
  isDefinitiveCanonicalChatRejection,
} from "@/lib/canonical-chat-client";
import { createCanonicalChatAdmissionTracker, ChatAdmissionUnconfirmed, CHAT_ADMISSION_UNCONFIRMED, type PendingCanonicalTurn } from "@matrix-os/ui";
import { canonicalTranscriptWithPendingSend, nextPendingCanonicalSend, optimisticCanonicalSendParts, type PendingCanonicalSend } from "./canonical-chat-pending-send";
import { admitShellChatTurn, advanceChatRecordForRoutineReceipts } from "./canonical-chat-turn-admission";
import { publishWebMemoryRemembered } from "@/components/chat/web-memory-remembered";

const ACTIVE_RUN_FALLBACK_POLL_MS = 2_000;
const EVENT_INVALIDATION_COALESCE_MS = 200;

function requestId(): string {
  return `req_${randomUUID().replaceAll("-", "")}`;
}

// Events that can add, move, remove or reclassify a Chat. Run, queue and
// interaction events only change a Chat's state, which the shared list carries.
const CHAT_MEMBERSHIP_EVENTS: ReadonlySet<string> = new Set([
  "chat.created", "chat.updated", "chat.deleted", "chat.user_state_updated",
  "migration.completed", "bot.created", "bot.authority.changed",
]);

export function isChatMembershipEvent(event: CanonicalChatInvalidation): boolean {
  return event.type === "chat.full_refresh" || CHAT_MEMBERSHIP_EVENTS.has(event.eventType);
}

// Events that start or end a run or change what it waits on. Streamed run text
// (run.activity, run.message) leaves the status unchanged.
const CHAT_RUN_STATUS_EVENTS: ReadonlySet<string> = new Set([
  "turn.accepted", "queue.claimed", "run.completed", "run.failed", "run.aborted",
  "interaction.requested", "interaction.resolved",
]);

export function isChatRunStatusEvent(event: CanonicalChatInvalidation): event is Extract<CanonicalChatInvalidation, { type: "chat.changed" }> {
  return event.type === "chat.changed" && CHAT_RUN_STATUS_EVENTS.has(event.eventType);
}

// The newest run status changes, each tagged with its own revision so a consumer
// can act only on changes after the last revision it handled.
const MAX_RUN_STATUS_CHANGES = 32;

export type ChatRunStatusChanges = {
  revision: number;
  changes: readonly { revision: number; chatId: string }[];
};

export function appendChatRunStatusChange(previous: ChatRunStatusChanges | undefined, chatId: string | null): ChatRunStatusChanges {
  const base = previous ?? { revision: 0, changes: [] };
  if (chatId === null) return base;
  const revision = base.revision + 1;
  return { revision, changes: [...base.changes, { revision, chatId }].slice(-MAX_RUN_STATUS_CHANGES) };
}

function conversationMeta(record: ChatNavigationRecord) {
  return {
    canonicalRecord: record,
    readState: record.readState,
    id: record.chat.id,
    title: record.chat.title,
    preview: record.chat.title,
    messageCount: record.chat.messageCount,
    createdAt: Date.parse(record.chat.createdAt),
    updatedAt: Date.parse(record.chat.activityAt ?? record.chat.createdAt),
  };
}

function projectSkillRootAvailability(detail: CanonicalChatDetailResponse | null): boolean | "pending" {
  if (!detail?.record.projectId || detail.record.chat.collaboration?.mode === "shared") return false;
  const activeRunId = detail.record.activeRun?.runId;
  if (activeRunId) {
    const root = detail.runs.find(run => run.id === activeRunId)?.executionRoot;
    // The active-run record can arrive before the run and its checkout projection.
    if (!root) return "pending";
    if (root.kind !== "project" || root.projectId !== detail.record.projectId) return false;
  }
  const latestRoot = detail.runs.at(-1)?.executionRoot;
  return !latestRoot || (latestRoot.kind === "project" && latestRoot.projectId === detail.record.projectId);
}

function collaborationViewFromLocation(pathname: string, search = ""): ChatCollaborationView | null {
  if (pathname === "/shared" || pathname === "/shared/") return { kind: "home" };
  const match = /^\/shared\/(chat|project|app)\/([^/]+)\/?$/.exec(pathname);
  if (!match) return null;
  const scopeId = CollaborationIdSchema.safeParse(match[2]);
  if (!scopeId.success) return null;
  return match[1] === "project" ? { kind: "project", scopeId: scopeId.data }
    : match[1] === "app" ? sharedAppViewFromLocation(scopeId.data, search)
    : { kind: "chat", scopeId: scopeId.data };
}

function sharedAppViewFromLocation(scopeId: string, search: string): ChatCollaborationView | null {
  const query = new URLSearchParams(search);
  const allowed = new Set(["expectedBuildId", "expectedShareRevision"]);
  if ([...query.keys()].some((key) => !allowed.has(key))
    || query.getAll("expectedBuildId").length > 1
    || query.getAll("expectedShareRevision").length > 1) return null;
  const expectedBuildId = query.get("expectedBuildId") ?? undefined;
  if (expectedBuildId && !/^[a-f0-9]{64}$/.test(expectedBuildId)) return null;
  const revisionInput = query.get("expectedShareRevision") ?? undefined;
  const revision = revisionInput === undefined ? undefined : CollaborationRevisionSchema.safeParse(revisionInput);
  if (revision && !revision.success) return null;
  return {
    kind: "app",
    scopeId,
    ...(expectedBuildId ? { expectedBuildId } : {}),
    ...(revision?.success ? { expectedShareRevision: revision.data } : {}),
  };
}

function pushShellChatPath(pathname: string): void {
  if (typeof window !== "undefined" && window.location.pathname !== pathname) {
    window.history.pushState(null, "", pathname);
  }
}

function leaveSharedChatPath(): void {
  if (typeof window !== "undefined" && /^\/shared(?:\/|$)/.test(window.location.pathname)) {
    window.history.pushState(null, "", "/");
  }
}

export function useCanonicalChatState({ initialDraft, initialCollaborationView, navigationScope,navigationGeneration }: {
  initialDraft?: string | null;
  navigationScope?:string;
  navigationGeneration?:string;
  initialCollaborationView?: ChatCollaborationView;
} = {}): ChatState {
  const [mentionRequests] = useState(createChatMentionRequestTracker);
  const [admissions] = useState(createCanonicalChatAdmissionTracker);
  // The message being sent, shown from the moment it is sent.
  const [pendingSend, setPendingSend] = useState<PendingCanonicalSend | null>(null);
  // Each New Chat starts a draft session; a draft send shows only in its own.
  const [draftSession, setDraftSession] = useState(0);
  const draftSessionRef = useRef(0);
  const [gatewayUrl] = useState(getGatewayUrl);
  const client = useMemo(() => createCanonicalShellChatClient({ gatewayUrl, followUpSuggestions: true }), [gatewayUrl]);
  const eventSource = useMemo(() => createSharedCanonicalChatEventSource({
    openStream: (input) => client.openEventStream(input),
  }), [client]);
  const { connected } = useSocket();
  const [unreadOnly, setUnreadOnly] = useState(false);
  const navigation = useShellChatNavigation(client, eventSource, navigationScope, navigationGeneration);
  const authority = useCanonicalChatAuthority(navigation, client.agents, navigationScope, navigationGeneration);
  const { isCurrent } = authority;
  const composerIdentity = useMemo(() => ({ client, scope: navigationScope }), [client, navigationScope]);
  const unreadNavigation = useUnreadChatNavigation(client, navigation, unreadOnly);
  const { records, update: updateUnreadRecords, refresh: refreshUnread } = unreadNavigation;
  const setRecords = useCallback((update: (records: ChatNavigationRecord[]) => ChatNavigationRecord[], invalidateUnread = true) => {
    if (!isCurrent()) return;
    updateUnreadRecords(update, invalidateUnread);
    // Streaming patches use the non-invalidating store path at the event boundary;
    // durable changes reconcile membership and fence older list responses.
    if (!invalidateUnread) return;
    navigation.store?.update(current => {
      const updated = update(current);
      if (updated === current) return current;
      return updated.flatMap(record => {
        const known = current.find(item => item.chat.id === record.chat.id);
        return known ? [mergeChatNavigationRecord(known, record)] : [];
      });
    });
  }, [navigation.store, updateUnreadRecords, isCurrent]);
  const recordsRef = useRef(records);
  useEffect(() => { recordsRef.current = records; }, [records]);
  const navigationIdentity = authority.identity;
  const [detailError, setDetailError] = useState<{ scope: string; chatId: string; notFound: boolean } | null>(null);
  const [activeChatId, setActiveChatId] = useCanonicalChatSelection({
    scope: composerIdentity, candidates: records, authoritativeItems: navigation.items,
    fresh: navigation.fresh, truncated: navigation.truncated,
    missing: detailError?.scope === navigationIdentity && detailError.notFound ? detailError : undefined,
    initialExplicit: Boolean(initialDraft || initialCollaborationView),
  });
  const [selectedCollaborationView, setSelectedCollaborationView] = useState<ChatCollaborationView | null>(
    initialCollaborationView ?? null,
  );
  const [detail, setDetail] = useState<CanonicalChatDetailResponse | null>(null);
  // The project a new Chat will be created in, picked from the composer before the first send.
  // Scoped to the computer and owner it was picked on, so it never follows a runtime switch.
  const [draftProject, setDraftProject] = useState<{ identity: string; projectId: string } | null>(null);
  const draftProjectId = draftProject?.identity === navigationIdentity ? draftProject.projectId : undefined;
  const draftProjectRef = useRef(draftProject);
  const setDraftProjectId = useCallback((projectId: string | undefined) => {
    const next = projectId ? { identity: navigationIdentity, projectId } : null;
    draftProjectRef.current = next;
    setDraftProject(next);
  }, [navigationIdentity]);
  const [submitting, setSubmitting] = useState(false);
  const submittingRef = useRef(false);
  const latestAdmissionId = useRef<string | undefined>(undefined);
  const [safeError, setSafeError] = useState<string | null>(null);
  const [eventConnectionState, setEventConnectionState] = useState<CanonicalChatEventConnectionState>(
    eventSource.connectionState(),
  );
  const [botEventRevision, setBotEventRevision] = useState(0);
  // Bumps only when a Chat may have been added, moved, removed or reclassified, so scoped reads can refresh.
  const [chatChangeRevision, setChatChangeRevision] = useState(0);
  // Retain the newest 500 read mutations, scoped to the verified owner/runtime.
  // Older paged rows are not inserted into the global navigation window.
  const [readUpdates, setReadUpdates] = useState<{ identity: string; records: ChatNavigationRecord[] }>({ identity: navigationIdentity, records: [] });
  const rememberReadState = useCallback((record: ChatNavigationRecord) => {
    if (!isCurrent() || !record.readState) return;
    setReadUpdates(previous => {
      const records = previous.identity === navigationIdentity ? previous.records : [];
      const known = records.find(item => item.chat.id === record.chat.id);
      const latest = known ? mergeChatReadState(known, record) : record;
      return { identity: navigationIdentity, records: [...records.filter(item => item.chat.id !== record.chat.id).slice(-499), latest] };
    });
  }, [navigationIdentity, isCurrent]);
  const [chatRunStatusChange, setChatRunStatusChange] = useState<ChatRunStatusChanges>(() => appendChatRunStatusChange(undefined, null));
  const [composerDraftRequest, setComposerDraftRequest] = useState<{ id: number; text: string; merge?: boolean } | null>(null);
  // One active input attempt per hook; bounded and retained for ambiguous retries.
  const inputAttempt = useRef<{ key: string; clientRequestId: string; inFlight: boolean } | null>(null);
  // One unresolved draft send; replaced on changed payload, cleared on acceptance or a new draft.
  const draftSendAttempt = useRef<{ payload: string; clientRequestId: string } | null>(null);
  const composerDraftSequence = useRef(0);
  const detailRequestGeneration = useRef(0);
  const pendingEventSourceDisposalRef = useRef<{
    source: typeof eventSource;
    cancelled: boolean;
  } | null>(null);
  const detailRef = useRef(detail);
  useEffect(() => { if (isCurrent()) admissions.observe(navigationIdentity, detail); }, [admissions, navigationIdentity, detail, isCurrent]);
  const activeChatIdRef = useRef(activeChatId);
  const initialDraftConsumed = useRef(false);
  const previousNavigationIdentity = useRef(navigationIdentity);
  const previousComposerIdentity = useRef(composerIdentity);
  const sameAuthority = previousNavigationIdentity.current === navigationIdentity && isCurrent();
  detailRef.current = sameAuthority && detail?.record.chat.id === activeChatId ? detail : null;
  activeChatIdRef.current = activeChatId;

  useEffect(() => {
    if (previousNavigationIdentity.current === navigationIdentity) return;
    const initialAuthorityResolved = previousComposerIdentity.current.scope === undefined && navigationScope !== undefined;
    previousNavigationIdentity.current = navigationIdentity;
    detailRequestGeneration.current += 1;
    activeChatIdRef.current = activeChatId;
    detailRef.current = null;
    setDetail(null);
    // Startup sign-in must not erase a deep link. Re-read the validated URL so
    // an intervening New Chat wins; switching verified viewers still clears it.
    setSelectedCollaborationView(initialAuthorityResolved && typeof window !== "undefined"
      ? collaborationViewFromLocation(window.location.pathname, window.location.search) : null);
    setSafeError(null);
    inputAttempt.current = null;
    draftSendAttempt.current = null;
    submittingRef.current = false;
    setSubmitting(false);
    if (previousComposerIdentity.current !== composerIdentity) {
      previousComposerIdentity.current = composerIdentity;
      setComposerDraftRequest(null);
    }
  }, [navigationIdentity, activeChatId, composerIdentity, navigationScope]);

  useEffect(() => {
    const synchronizeFromHistory = () => {
      if (!isCurrent()) return;
      const view = collaborationViewFromLocation(window.location.pathname, window.location.search);
      if (view) {
        activeChatIdRef.current = undefined;
        detailRef.current = null;
        detailRequestGeneration.current += 1;
        setActiveChatId(undefined);
        setDetail(null);
        setSafeError(null);
      }
      setSelectedCollaborationView(view);
    };
    window.addEventListener("popstate", synchronizeFromHistory);
    return () => window.removeEventListener("popstate", synchronizeFromHistory);
  }, [setActiveChatId, isCurrent]);

  useEffect(() => {
    if (!initialDraft || initialDraftConsumed.current) return;
    initialDraftConsumed.current = true;
    activeChatIdRef.current = undefined;
    detailRef.current = null;
    detailRequestGeneration.current += 1;
    setActiveChatId(undefined);
    setDetail(null);
    setComposerDraftRequest({ id: ++composerDraftSequence.current, text: initialDraft });
  }, [initialDraft, setActiveChatId]);

  const loadList=useCallback(async()=>{if (!isCurrent()) return; refreshUnread(); await navigation.store?.refresh();},[navigation.store, refreshUnread, isCurrent]);

  const loadDetail = useCallback(async (chatId: string, onFailure?: (error: unknown) => void) => {
    if (!isCurrent()) return null;
    const generation = ++detailRequestGeneration.current;
    try {
      let value = await client.detail(chatId);
      if (!isCurrent() || activeChatIdRef.current !== chatId || detailRequestGeneration.current !== generation) {
        return null;
      }
      const current = detailRef.current;
      if (current?.record.chat.id === chatId
        && current.record.chat.revision > value.record.chat.revision) {
        return current;
      }
      const known = recordsRef.current.find((item) => item.chat.id === chatId);
      const merged = known ? mergeChatNavigationRecord(value.record, known) : value.record;
      const titleRecord = current?.record.chat.id === chatId
        ? mergeCanonicalChatRecord(current.record, merged) : merged;
      value = { ...value, record: { ...value.record, chat: { ...value.record.chat,
        title: titleRecord.chat.title, titleVersion: titleRecord.chat.titleVersion,
      } } };
      if (current) value = { ...value, record: mergeChatReadState(value.record, current.record) };
      detailRef.current = value;
      setDetail(value);
      setDetailError(null);
      return value;
    } catch (error: unknown) {
      if (!isCurrent() || activeChatIdRef.current !== chatId || detailRequestGeneration.current !== generation) {
        return null;
      }
      console.warn("[canonical-chat] Shell detail unavailable:", error instanceof Error ? error.name : "UnknownError");
      setDetailError({ scope: navigationIdentity, chatId, notFound: error instanceof CanonicalShellChatRequestError && error.status === 404 });
      onFailure?.(error);
      return null;
    }
  }, [client, navigationIdentity, isCurrent]);

  const reconcileStop = useCanonicalChatStopRecovery(client, isCurrent() ? activeChatId : null, loadDetail);


  useEffect(() => {
    const pendingDisposal = pendingEventSourceDisposalRef.current;
    if (pendingDisposal?.source === eventSource) {
      pendingDisposal.cancelled = true;
      pendingEventSourceDisposalRef.current = null;
    }
    const stateSubscription = eventSource.subscribeConnectionState(() => {
      setEventConnectionState(eventSource.connectionState());
    });
    void eventSource.start();
    return () => {
      stateSubscription.dispose();
      const disposal = { source: eventSource, cancelled: false };
      pendingEventSourceDisposalRef.current = disposal;
      queueMicrotask(() => {
        if (!disposal.cancelled) disposal.source.dispose();
        if (pendingEventSourceDisposalRef.current === disposal) {
          pendingEventSourceDisposalRef.current = null;
        }
      });
    };
  }, [eventSource]);

  useEffect(() => {
    const selectedRefresh = createCanonicalChatRefresh(async () => {
      if (!activeChatId || !isCurrent() || activeChatIdRef.current !== activeChatId) return true;
      let retry = true;
      const snapshot = await loadDetail(activeChatId, error => {
        if (error instanceof CanonicalShellChatRequestError && error.status >= 400 && error.status < 500) {
          retry = error.status === 408 || error.status === 429;
        }
      });
      return Boolean(snapshot) || !retry;
    });
    const subscription = eventSource.subscribe((event) => {
      if (!isCurrent()) return;
      // Every open window of this chat shows its Remembered card at once (spec 2783 R15).
      if (event.type === "chat.changed" && event.eventType === "chat.memory.remembered" && event.memoryId) publishWebMemoryRemembered(event.chatId, event.memoryId);
      if (isChatMembershipEvent(event)) setChatChangeRevision((revision) => (revision + 1) % 1_000_000);
      if (isChatRunStatusEvent(event)) {
        const { chatId } = event;
        setChatRunStatusChange((previous) => appendChatRunStatusChange(previous, chatId));
      }
      admissions.invalidate(navigationIdentity, event.type === "chat.changed" ? event.chatId : undefined);
      if (event.type === "chat.changed" && event.chatId === activeChatId
        && /^(?:interaction\.|bot\.)/.test(event.eventType)) {
        setBotEventRevision((revision) => revision + 1);
      }
      if (event.type === "chat.changed" && event.content) {
        const record = event.content.content.record;
        if (event.eventType === "run.message") navigation.store?.patch(record);
        setRecords((current) => current.map((item) => item.chat.id === record.chat.id
          ? mergeChatNavigationRecord(item, record) : item), event.eventType !== "run.message");
        if (event.chatId === activeChatId) {
          const current = detailRef.current;
          const next = current ? applyCanonicalChatContent(current, event.content) : null;
          if (next && current) {
            const merged = { ...next, record: mergeCanonicalChatRecord(current.record, next.record) };
            detailRef.current = merged;
            setDetail(merged);
            setDetailError(null);
            // A metadata-only update (rewind, Undo) may hide or restore messages: reread the transcript. The
            // gateway's projection sends an empty array, not a missing key, when an update carries no messages.
            if (event.eventType === "chat.updated" && !event.content.content.messages?.length) selectedRefresh.schedule(EVENT_INVALIDATION_COALESCE_MS);
          } else selectedRefresh.schedule();
        }
        return;
      }
      if (event.type === "chat.full_refresh" || event.eventType !== "run.message") {
        refreshUnread();
      }
      if (event.type === "chat.full_refresh" || event.chatId === activeChatId) {
        selectedRefresh.schedule(EVENT_INVALIDATION_COALESCE_MS);
      }

    });
    // Subscribe first. Admission may have missed events received in the draft view.
    if (activeChatId) selectedRefresh.schedule();
    else setDetail(null);
    return () => {
      subscription.dispose();
      selectedRefresh.dispose();
    };
  }, [activeChatId, eventSource, loadDetail, setRecords, refreshUnread, navigation.store, isCurrent]);

  useEffect(() => {
    let cancelled = false;
    let refreshing = false;
    let pending = false;
    const refreshVisible = async () => {
      if (refreshing) {
        pending = true;
        return;
      }
      refreshing = true;
      do {
        pending = false;
        const selectedChatId = activeChatIdRef.current;
        await Promise.all([
          navigation.store?.ensure(),
          ...(selectedChatId ? [loadDetail(selectedChatId)] : []),
        ]);
      } while (!cancelled && pending);
      refreshing = false;
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") void refreshVisible();
    };
    window.addEventListener("focus", refreshVisible);
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      cancelled = true;
      window.removeEventListener("focus", refreshVisible);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [loadDetail, navigation.store]);

  useEffect(() => {
    if (!activeChatId || !detail?.record.activeRun || eventConnectionState === "open") return;
    let cancelled = false;
    let timer: number | undefined;
    const poll = () => {
      timer = window.setTimeout(async () => {
        await loadDetail(activeChatId);
        if (!cancelled) poll();
      }, ACTIVE_RUN_FALLBACK_POLL_MS);
    };
    poll();
    return () => {
      cancelled = true;
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [activeChatId, Boolean(detail?.record.activeRun), eventConnectionState, loadDetail]);

  /** Moves a queued turn into the Chat's active run when that run takes same-run steering; throws if refused. */
  const steerQueuedIntoActiveRun = useCallback(async (chatId: string, queuedTurnId: string) => {
    const current = detailRef.current;
    const activeRun = current?.record.activeRun;
    const run = activeRun ? current?.runs.find((candidate) => candidate.id === activeRun.runId) : undefined;
    if (current?.record.chat.id !== chatId || !activeRun || run?.capabilitySnapshot.steering !== "same_run") return false;
    await client.steerQueuedTurn(chatId, activeRun.runId, queuedTurnId, {
      clientRequestId: requestId(), baseRevision: current.record.chat.revision, expectedTurnId: activeRun.turnId,
    });
    if (!isCurrent() || activeChatIdRef.current !== chatId) return false;
    await loadDetail(chatId);
    return isCurrent();
  }, [client, isCurrent, loadDetail]);

  /**
   * Saves the queued row's Edit in place (as on Electron Desktop), keeping the turn's references and attachments. False
   * when the turn has left the queue or the gateway refused it; the queue is then re-read and the generic error shown.
   */
  const saveQueuedTurnEdit = useCallback(async (chatId: string, baseRevision: number, queuedTurnId: string,
    parts: CanonicalChatMessagePart[], clientRequestId: string) => {
    const refused = async () => {
      if (activeChatIdRef.current === chatId) {
        await loadDetail(chatId);
        setSafeError(QUEUED_EDIT_SAVE_FAILED);
      }
      return false;
    };
    const current = detailRef.current;
    const editing = current?.record.chat.id === chatId ? current.queuedTurns?.find((turn) => turn.id === queuedTurnId) : undefined;
    if (!editing) return refused();
    const updated = await client.updateQueuedTurn(chatId, editing.id, { clientRequestId, baseRevision, parts: queuedTurnEditParts(editing, parts) })
      .catch((error: unknown) => {
        console.warn("[canonical-chat] Queued edit failed:", error instanceof Error ? error.name : "UnknownError");
        return null;
      });
    if (!isCurrent()) return false;
    if (!updated) return refused();
    const latest = detailRef.current;
    if (latest?.record.chat.id === chatId) {
      const next = { ...latest, queuedTurns: (latest.queuedTurns ?? []).map((turn) => turn.id === editing.id ? updated.queuedTurn : turn) };
      detailRef.current = next;
      setDetail(next);
    }
    return true;
  }, [client, isCurrent, loadDetail]);

  const submitMessage = useCallback(async (
    text: string,
    files?: Array<{ name: string; type: string; data: string }>,
    options?: ChatSubmitOptions,
  ) => {
    if (!isCurrent()) return false;
    if ((!text.trim() && !options?.resources?.length && !files?.length) || submittingRef.current) return false;
    if (activeChatId && detailRef.current?.record.chat.id !== activeChatId) {
      setSafeError("Wait for this chat to finish loading.");
      return false;
    }
    if (!options?.instanceId || !options.model || !options.interactionMode || !options.permissionMode) {
      setSafeError("Choose an available harness and model.");
      return false;
    }
    const sourceChatId = activeChatId;
    const currentDraftProjectId = () => {
      const current = draftProjectRef.current;
      return current?.identity === navigationIdentity ? current.projectId : undefined;
    };
    const projectSkillProjectId = options.projectSkillProjectId;
    const currentProjectSkillScope = () => {
      if (!projectSkillProjectId) return true;
      if (activeChatIdRef.current !== sourceChatId) return false;
      if (sourceChatId) {
        const current = detailRef.current;
        return current?.record.projectId === projectSkillProjectId && projectSkillRootAvailability(current) === true;
      }
      return currentDraftProjectId() === projectSkillProjectId;
    };
    if (!currentProjectSkillScope()) {
      setSafeError("The selected project skill is unavailable in this Chat.");
      return false;
    }
    submittingRef.current = true;
    latestAdmissionId.current = undefined;
    setSubmitting(true);
    setSafeError(null);
    const pendingToken = {};
    const sendDraftSession = draftSessionRef.current;
    // Picking a project changes the draft's destination within the same session.
    const sourceIsSelected = () => activeChatIdRef.current === sourceChatId
      && (sourceChatId !== undefined
        || (draftSessionRef.current === sendDraftSession && currentDraftProjectId() === draftProjectId));
    const showPending = (turn: Omit<PendingCanonicalTurn, "createdAt">) => {
      // A draft send whose New Chat session has ended no longer shows.
      if (sourceChatId === undefined && draftSessionRef.current !== sendDraftSession) return;
      setPendingSend(previous => sourceChatId === undefined && draftSessionRef.current !== sendDraftSession ? previous
        : nextPendingCanonicalSend(previous, { token: pendingToken, identity: navigationIdentity, sourceChatId, draftSession: sendDraftSession }, turn));
      // Shown: the composer empties now, not on acceptance, so the text never shows twice.
      options.onShown?.();
    };
    const optimisticParts = optimisticCanonicalSendParts(text, options.promptText, options.resources);
    const send = async () => {
      const uploadedReferences: string[] = [];
      const removeUploads = () => Promise.allSettled(uploadedReferences.map(reference => client.deleteAttachment(reference)));
      const matchesProjectSkill = (projectId?: string) => currentProjectSkillScope() && (!projectSkillProjectId || projectId === projectSkillProjectId);
      let turnAdmitted = false;
      let admissionAttempted = false;
      let draftRequestId: string | undefined;
      try {
        const selection = {
          instanceId: options.instanceId!,
          model: options.model!,
          ...(options.modelOptions && options.modelOptions.length > 0
            ? { options: options.modelOptions }
            : {}),
        };
        let record = detailRef.current?.record ?? null;
        if (!record) {
          const payload = JSON.stringify({ title: generatedChatTitle(options.displayText?.trim() || text),
            text: text.trim() ? options.promptText?.trim() || text.trim() : "",
            files: files ?? [], resources: options.resources ?? [], selection,
            interactionMode: options.interactionMode, permissionMode: options.permissionMode,
            clientRequestId: options.clientRequestId, projectId: draftProjectId });
          if (draftSendAttempt.current?.payload !== payload) {
            draftSendAttempt.current = { payload, clientRequestId: options.clientRequestId ?? requestId() };
          }
          draftRequestId = draftSendAttempt.current.clientRequestId;
          showPending({ requestId: draftRequestId, chatId: "", parts: optimisticParts });
          setActiveChatId(undefined);
          record = await client.create({
            clientRequestId: `${draftRequestId}_chat`,
            title: generatedChatTitle(options.displayText?.trim() || text),
            currentSelection: selection,
            ...(draftProjectId ? { projectId: draftProjectId } : {}),
          });
          if (!isCurrent() || !matchesProjectSkill(record.projectId)) return false;
          showPending({ requestId: draftRequestId, chatId: record.chat.id, parts: optimisticParts });
        } else if (!options.editQueuedTurnId) {
          // A queued-turn edit changes the queued row, never the transcript, so it shows no pending message.
          showPending({ requestId: options.clientRequestId ?? requestId(), chatId: record.chat.id, parts: optimisticParts });
        }
        if ((files?.length ?? 0) > 8) throw new Error("TooManyAttachments");
        const uploadResults = await Promise.allSettled((files ?? []).map(async (file, index) => {
          const retryId = draftRequestId ?? options.clientRequestId;
          const retryKey = retryId ? `${retryId}:${index}` : undefined;
          const reference = await client.uploadAttachment(file, retryKey);
          if (!reference.ownerReference) throw new Error("InvalidAttachmentReference");
          uploadedReferences.push(reference.ownerReference);
          return reference;
        }));
        if (!isCurrent()) return false;
        if (!matchesProjectSkill(record.projectId)) {
          await removeUploads();
          return false;
        }
        const failedUpload = uploadResults.find((result) => result.status === "rejected");
        if (failedUpload?.status === "rejected") throw failedUpload.reason;
        const attachmentParts = uploadResults.flatMap((result) =>
          result.status === "fulfilled" ? [result.value] : []);
        record = advanceChatRecordForRoutineReceipts(record, detailRef.current);
        admissionAttempted = true;
        const parts: CanonicalChatMessagePart[] = [
          ...(text.trim() ? [{ type: "text" as const, text: options.promptText?.trim() || text.trim() }] : []),
          ...(options.resources ?? []).map((resource) => ({ type: "resource_reference" as const, resource })),
          ...attachmentParts,
        ];
        const input = {
          clientRequestId: draftRequestId ?? options.clientRequestId ?? requestId(), baseRevision: record.chat.revision,
          parts, selection, interactionMode: options.interactionMode!, permissionMode: options.permissionMode!,
          ...(projectSkillProjectId ? { executionRoot: { kind: "project" as const, projectId: projectSkillProjectId } } : {}),
          ...(options.replyToMessageId ? { replyTo: { messageId: options.replyToMessageId } } : {}),
        };
        if (options.editQueuedTurnId) {
          // The queued row's Edit (parity with Electron Desktop): replace the queued turn in place, keeping its
          // references and attachments, on the same update route. A refused save keeps the row as it was.
          const saved = await saveQueuedTurnEdit(record.chat.id, record.chat.revision, options.editQueuedTurnId, parts, input.clientRequestId);
          if (!saved) {
            await removeUploads();
            return false;
          }
          turnAdmitted = true;
          options.onAccepted?.();
          return isCurrent();
        }
        const requestScope = record.chat.id;
        // Anything sent while a run is active waits behind it (Figma 5.12), as on Electron Desktop.
        let operation = record.activeRun ? "queue" as const : "send" as const;
        {
          const { clientRequestId: _generatedId, baseRevision: _revision, ...semanticInput } = input;
          const attempt = mentionRequests.resolve(authority.summaryClient ?? client, requestScope, semanticInput, operation, draftRequestId ?? options.clientRequestId);
          input.clientRequestId = attempt.clientRequestId;
          operation = attempt.operation;
        }
        if (operation === "queue") {
          const queued = await client.queueTurn(record.chat.id, input);
          if (!isCurrent()) return false;
          turnAdmitted = true;
          mentionRequests.accepted(requestScope, input.clientRequestId);
          const current = detailRef.current;
          if (activeChatIdRef.current === record.chat.id && current?.record.chat.id === record.chat.id) {
            const queuedTurns = [...(current.queuedTurns ?? []).filter((row) => row.id !== queued.queuedTurn.id), ...(queued.alreadyClaimed ? [] : [queued.queuedTurn])];
            const next = { ...current, queuedTurns };
            detailRef.current = next;
            setDetail(next);
          }
          await loadDetail(record.chat.id);
          if (options.steerActiveRun && !queued.alreadyClaimed && isCurrent()) {
            // The turn is admitted either way: a refused steer leaves it queued after this turn.
            try { await steerQueuedIntoActiveRun(record.chat.id, queued.queuedTurn.id); }
            catch (error: unknown) {
              if (!isCurrent()) return false;
              console.warn("[canonical-chat] Steering the queued message failed:", error instanceof Error ? error.name : "UnknownError");
              if (activeChatIdRef.current === record.chat.id) setSafeError("The run could not be steered. Your message is queued.");
            }
          }
          return isCurrent();
        }
        const submittedDraft = composerDraftSequence.current;
        const canSelectAdmittedChat = () => sourceIsSelected() && composerDraftSequence.current === submittedDraft;
        showPending({ requestId: input.clientRequestId, chatId: record.chat.id, parts });
        const admitted: CanonicalChatClientAdmission = await admitShellChatTurn({ tracker: admissions, identity: navigationIdentity, client, record, input,
          seed: input.clientRequestId, current: () => detailRef.current, isCurrent,
          onRejected: () => mentionRequests.accepted(requestScope, input.clientRequestId),
          onPrepared: id => { latestAdmissionId.current = id; },
          onAccepted: () => {
            mentionRequests.accepted(requestScope, input.clientRequestId);
            options.onAccepted?.(sourceChatId === undefined && canSelectAdmittedChat() ? record.chat.id : undefined);
          },
          onConfirmed: id => {
            if (isCurrent() && latestAdmissionId.current === id && canSelectAdmittedChat()) {
              setSafeError(current => current === CHAT_ADMISSION_UNCONFIRMED ? null : current);
              activeChatIdRef.current = record.chat.id; setActiveChatId(record.chat.id);
            }
          } });
        if (!isCurrent()) return false;
        turnAdmitted = true;
        if (draftSendAttempt.current?.clientRequestId === draftRequestId) draftSendAttempt.current = null;
        mentionRequests.accepted(requestScope, admitted.turn.clientRequestId);
        // Seed the transcript immediately, including when confirmation already opened it.
        if (canSelectAdmittedChat() || activeChatIdRef.current === record.chat.id) {
          activeChatIdRef.current = record.chat.id;
          setActiveChatId(record.chat.id);
          const current = detailRef.current?.record.chat.id === record.chat.id ? detailRef.current : null;
          if (!current || current.record.chat.revision < admitted.record.chat.revision) {
            const next = admitted.recoveredDetail ?? {
              record: admitted.record,
              messages: [...(current?.messages ?? []), admitted.message],
              turns: [...(current?.turns ?? []), admitted.turn], runs: [...(current?.runs ?? []), admitted.run],
              activities: current?.activities ?? [], queuedTurns: current?.queuedTurns,
            };
            detailRef.current = next;
            setDetail(next);
          }
        }
        // New Chats catch up in the selection effect. Existing Chats need a
        // post-send read only if the live stream can't carry the changes.
        if (eventSource.connectionState() !== "open") {
          await loadList();
          if (sourceChatId !== undefined && activeChatIdRef.current === record.chat.id) await loadDetail(record.chat.id);
        }
        return isCurrent();
      } catch (error: unknown) {
        if (!isCurrent()) return false;
        const definitelyUnadmitted = !admissionAttempted || isDefinitiveCanonicalChatRejection(error);
        if (!turnAdmitted && definitelyUnadmitted && uploadedReferences.length > 0) {
          await removeUploads();
        }
        if (!isCurrent()) return false;
        console.warn("[canonical-chat] Shell Turn admission failed:", error instanceof Error ? error.name : "UnknownError");
        if (!turnAdmitted && !definitelyUnadmitted) options.onAdmissionUnconfirmed?.();
        if (sourceIsSelected()) setSafeError(error instanceof ChatAdmissionUnconfirmed
          ? CHAT_ADMISSION_UNCONFIRMED : canonicalShellChatFailureMessage(error));
        return turnAdmitted;
      }
    };
    return send().finally(() => {
      // Clear only this send's message; a newer send may already show its own.
      // An accepted send's turn is in the detail by now; a rejected send's text
      // goes back to the composer, which let it go when the message showed.
      setPendingSend(pending => pending?.token === pendingToken ? null : pending);
      if (!isCurrent()) return;
      submittingRef.current = false;
      setSubmitting(false);
    });
  }, [activeChatId, client, eventSource, loadDetail, loadList, mentionRequests, setActiveChatId, isCurrent, authority.summaryClient, admissions, navigationIdentity, draftProjectId, steerQueuedIntoActiveRun, saveQueuedTurnEdit]);

  const cancelQueuedTurn = useCallback(async (queuedTurnId: string) => {
    if (!isCurrent()) return false;
    const current = detailRef.current;
    if (!activeChatId || current?.record.chat.id !== activeChatId) return false;
    try {
      await client.cancelQueuedTurn(activeChatId, queuedTurnId, { clientRequestId: requestId(), baseRevision: current.record.chat.revision });
      // Reloading a Chat the owner has left would supersede the newly selected Chat's pending load.
      if (!isCurrent() || activeChatIdRef.current !== activeChatId) return false;
      await loadDetail(activeChatId);
      return isCurrent();
    } catch (error: unknown) {
      if (!isCurrent()) return false;
      console.warn("[canonical-chat] Queue cancellation failed:", error instanceof Error ? error.name : "UnknownError");
      if (activeChatIdRef.current === activeChatId) setSafeError("Queued request could not be cancelled. Try again.");
      return false;
    }
  }, [activeChatId, client, loadDetail, isCurrent]);

  const steerQueuedTurn = useCallback(async (queuedTurnId: string) => {
    if (!isCurrent() || !activeChatId) return false;
    try {
      return await steerQueuedIntoActiveRun(activeChatId, queuedTurnId);
    } catch (error: unknown) {
      if (!isCurrent()) return false;
      // The queue panel shows the failure next to the row; a page-level error would repeat it.
      console.warn("[canonical-chat] Queue steering failed:", error instanceof Error ? error.name : "UnknownError");
      return false;
    }
  }, [activeChatId, steerQueuedIntoActiveRun, isCurrent]);

  const newChat = useCallback(async (projectId?: string) => {
    if (!isCurrent()) return;
    draftSendAttempt.current = null;
    draftSessionRef.current += 1;
    setDraftSession(draftSessionRef.current);
    setPendingSend(pending => pending?.sourceChatId === undefined ? null : pending);
    setDraftProjectId(projectId);
    activeChatIdRef.current = undefined;
    detailRef.current = null;
    detailRequestGeneration.current += 1;
    setActiveChatId(undefined);
    setDetail(null);
    setSafeError(null);
    setSelectedCollaborationView(null);
    leaveSharedChatPath();
  }, [setActiveChatId, setDraftProjectId, isCurrent]);

  const switchConversation = useCallback((chatId: string) => {
    if (!isCurrent()) return;
    if (activeChatIdRef.current === chatId) {
      setActiveChatId(chatId);
      void loadDetail(chatId);
      return;
    }
    setDraftProjectId(undefined);
    activeChatIdRef.current = chatId;
    detailRef.current = null;
    detailRequestGeneration.current += 1;
    setActiveChatId(chatId);
    setDetail(null);
    setSafeError(null);
    setSelectedCollaborationView(null);
    leaveSharedChatPath();
  }, [setActiveChatId, setDraftProjectId, isCurrent, loadDetail]);

  const openSharedChat = useCallback((scopeId: string) => {
    if (!isCurrent()) return;
    activeChatIdRef.current = undefined;
    detailRef.current = null;
    detailRequestGeneration.current += 1;
    setActiveChatId(undefined);
    setDetail(null);
    setSafeError(null);
    setSelectedCollaborationView({ kind: "chat", scopeId });
    pushShellChatPath(`/shared/chat/${encodeURIComponent(scopeId)}`);
  }, [setActiveChatId, isCurrent]);

  const openSharedProject = useCallback((scopeId: string) => {
    if (!isCurrent()) return;
    activeChatIdRef.current = undefined;
    detailRef.current = null;
    detailRequestGeneration.current += 1;
    setActiveChatId(undefined);
    setDetail(null);
    setSafeError(null);
    setSelectedCollaborationView({ kind: "project", scopeId });
    pushShellChatPath(`/shared/project/${encodeURIComponent(scopeId)}`);
  }, [setActiveChatId, isCurrent]);

  const openSharedHome = useCallback(() => {
    if (!isCurrent()) return;
    activeChatIdRef.current = undefined;
    detailRef.current = null;
    detailRequestGeneration.current += 1;
    setActiveChatId(undefined);
    setDetail(null);
    setSafeError(null);
    setSelectedCollaborationView({ kind: "home" });
    pushShellChatPath("/shared");
  }, [setActiveChatId, isCurrent]);

  const abortCurrent = useCallback(() => {
    if (!isCurrent()) return false;
    const current = detailRef.current;
    if (!current?.record.activeRun || current.record.chat.id !== activeChatIdRef.current) return;
    const chatId = current.record.chat.id;
    void client.cancelRun(chatId, current.record.activeRun.runId, requestId())
      .then(() => { if (isCurrent() && activeChatIdRef.current === chatId) reconcileStop(chatId, current.record.activeRun!.runId); })
      .catch((error: unknown) => {
        if (!isCurrent()) return;
        console.warn("[canonical-chat] Shell cancellation failed:", error instanceof Error ? error.name : "UnknownError");
        if (activeChatIdRef.current === chatId) setSafeError("The run could not be stopped. Try again.");
      });
  }, [client, reconcileStop, isCurrent]);

  const submitInput = useCallback(async (
    runId: string,
    inputRequestId: string,
    input: Omit<CanonicalSubmitChatInputRequest, "clientRequestId">,
  ) => {
    if (!isCurrent()) return false;
    const current = detailRef.current;
    if (!current?.record.activeRun || current.record.chat.id !== activeChatIdRef.current
      || current.record.activeRun.runId !== runId || inputAttempt.current?.inFlight) return false;
    const chatId = current.record.chat.id;
    // Retry identity never contains answers, including secret text.
    const key = JSON.stringify([chatId, runId, inputRequestId]);
    const attempt = inputAttempt.current?.key === key
      ? inputAttempt.current : { key, clientRequestId: requestId(), inFlight: false };
    inputAttempt.current = attempt;
    attempt.inFlight = true;
    try {
      await client.submitInput(chatId, runId, inputRequestId, { ...input, clientRequestId: attempt.clientRequestId });
      if (!isCurrent()) return false;
      if (activeChatIdRef.current === chatId) await loadDetail(chatId);
      return isCurrent();
    } catch (error: unknown) {
      if (!isCurrent()) return false;
      console.warn("[canonical-chat] Shell input submission failed:", error instanceof Error ? error.name : "UnknownError");
      if (activeChatIdRef.current === chatId) await loadDetail(chatId);
      if (isCurrent() && activeChatIdRef.current === chatId) setSafeError("Your answer could not be submitted. Try again.");
      return false;
    } finally {
      attempt.inFlight = false;
    }
  }, [client, loadDetail, isCurrent]);

  const submitApproval = useCallback(async (
    runId: string,
    approvalId: string,
    decision: CanonicalChatApprovalDecision,
    browserChoice?: BrowserPermissionChoice,
  ) => {
    if (!isCurrent()) return false;
    const current = detailRef.current;
    if (!current?.record.activeRun || current.record.chat.id !== activeChatIdRef.current
      || current.record.activeRun.runId !== runId) {
      setSafeError("The approval could not be submitted. Refresh and try again.");
      return false;
    }
    try {
      const approval = canonicalChatApprovals(current).find(item =>
        item.pending && item.runId === runId && item.approvalId === approvalId);
      const browserInput = browserChoice ? browserPermissionRequest(approval, browserChoice, requestId()) : undefined;
      if (approval?.browserApproval && !browserInput) throw new Error("Browser scope required");
      await client.submitApproval(
        current.record.chat.id,
        runId,
        approvalId,
        browserInput?.decision ?? decision,
        browserInput?.clientRequestId ?? requestId(),
        approval?.actionDigest,
        browserInput?.browserApproval,
      );
      if (!isCurrent()) return false;
      await loadDetail(current.record.chat.id);
      return isCurrent();
    } catch (error: unknown) {
      if (!isCurrent()) return false;
      console.warn("[canonical-chat] Shell approval failed:", error instanceof Error ? error.name : "UnknownError");
      setSafeError("The approval could not be submitted. Refresh and try again.");
      await loadDetail(current.record.chat.id);
      return false;
    }
  }, [client, loadDetail, isCurrent]);

  const retryTurn = useCallback(async (turnId: string) => {
    if (!isCurrent()) return false;
    const current = detailRef.current;
    if (!current || current.record.activeRun || current.record.chat.id !== activeChatIdRef.current) return false;
    const chatId = current.record.chat.id;
    try {
      const admitted = await client.retryTurn(chatId, turnId, { clientRequestId: requestId(), baseRevision: current.record.chat.revision });
      // Reloading a Chat the owner has left would supersede the newly selected Chat's pending load.
      if (!isCurrent() || activeChatIdRef.current !== chatId) return false;
      setSafeError(null);
      const shown = detailRef.current;
      // Show the admitted Run first: the fallback poll only runs for a detail with an active Run.
      if (shown?.record.chat.id === chatId && shown.record.chat.revision < admitted.record.chat.revision) {
        const next = { ...shown, record: mergeCanonicalChatRecord(shown.record, admitted.record),
          turns: shown.turns.map((turn) => turn.id === admitted.turn.id ? admitted.turn : turn),
          runs: [...shown.runs.filter((run) => run.id !== admitted.run.id), admitted.run] };
        detailRef.current = next;
        setDetail(next);
      }
      await loadDetail(chatId);
      return isCurrent();
    } catch (error: unknown) {
      if (!isCurrent()) return false;
      console.warn("[canonical-chat] Shell retry failed:", error instanceof Error ? error.name : "UnknownError");
      if (activeChatIdRef.current !== chatId) return false;
      setSafeError("The Run could not be retried. Refresh and try again.");
      await loadDetail(chatId);
      return false;
    }
  }, [client, loadDetail, isCurrent]);

  const renameConversation = useCallback(async (chatId: string, title: string, onSavedVersion?: (version: number) => void) => {
    if (!isCurrent()) return false;
    let current = detailRef.current?.record.chat.id === chatId
      ? detailRef.current.record
      : records.find((record) => record.chat.id === chatId);
    try {
      if (current === undefined) current = (await client.detail(chatId)).record;
      if (!isCurrent()) return false;
      const updated = await client.updateTitle(chatId, {
        expectedTitleVersion: current.chat.titleVersion ?? 0,
        title,
      });
      if (!isCurrent()) return false;
      setRecords((existing) => existing.map((record) => record.chat.id === chatId
        ? mergeChatNavigationRecord(record, updated) : record));
      const active = detailRef.current;
      if (active?.record.chat.id === chatId) {
        const merged = mergeCanonicalChatRecord(active.record, updated);
        const next = { ...active, record: { ...active.record, chat: { ...active.record.chat,
          title: merged.chat.title, titleVersion: merged.chat.titleVersion,
        } } };
        detailRef.current = next;
        setDetail(next);
      }
      setSafeError(null);
      if (updated.chat.titleVersion !== undefined) onSavedVersion?.(updated.chat.titleVersion);
      return true;
    } catch (error: unknown) {
      if (!isCurrent()) return false;
      console.warn("[canonical-chat] Shell rename failed:", error instanceof Error ? error.name : "UnknownError");
      await loadList();
      await loadDetail(chatId);
      if (isCurrent()) setSafeError("The Chat could not be renamed. Try again.");
      return false;
    }
  }, [client, records, loadList, loadDetail, setRecords, isCurrent]);

  /** Picks the project for a new Chat, or moves the open Chat; null removes it. */
  const setChatProject = useCallback(async (projectId: string | null) => {
    if (!isCurrent()) return false;
    const current = detailRef.current;
    if (!current) {
      if (activeChatIdRef.current) return false;
      setDraftProjectId(projectId ?? undefined);
      return true;
    }
    const chatId = current.record.chat.id;
    const stillOpen = () => isCurrent() && activeChatIdRef.current === chatId;
    try {
      const updated = await client.updateProject(chatId, { baseRevision: current.record.chat.revision, projectId });
      if (!stillOpen()) return false;
      setRecords((existing) => existing.map((record) => record.chat.id === chatId
        ? mergeChatNavigationRecord(record, updated) : record));
      const active = detailRef.current;
      if (active?.record.chat.id === chatId) {
        // A late response from an older move loses to the newer revision already shown.
        const { projectId: _previous, ...record } = active.record;
        const merged = mergeCanonicalChatRecord(active.record, updated);
        const next = { ...active, record: {
          ...record,
          ...(merged.projectId ? { projectId: merged.projectId } : {}),
          chat: { ...active.record.chat, revision: merged.chat.revision },
        } };
        detailRef.current = next;
        setDetail(next);
      }
      setSafeError(null);
      return true;
    } catch (error: unknown) {
      if (!stillOpen()) return false;
      console.warn("[canonical-chat] Shell project move failed:", error instanceof Error ? error.name : "UnknownError");
      await loadDetail(chatId);
      if (stillOpen()) setSafeError("The Chat could not be moved. Try again.");
      return false;
    }
  }, [client, loadDetail, setRecords, setDraftProjectId, isCurrent]);

  /** Permanent; the dialog owns failure copy, so this only reports success. */
  const deleteConversation = useCallback(async (chatId: string) => {
    if (!isCurrent()) return false;
    try {
      await client.delete(chatId, requestId());
      if (!isCurrent()) return false;
      setRecords((existing) => existing.filter((record) => record.chat.id !== chatId));
      if (activeChatIdRef.current === chatId) await newChat();
      return true;
    } catch (error: unknown) {
      console.warn("[canonical-chat] Shell delete failed:", error instanceof Error ? error.name : "UnknownError");
      return false;
    }
  }, [client, setRecords, newChat, isCurrent]);

  const archiveConversation = useCallback(async (chatId: string) => {
    if (!isCurrent()) return null;
    try {
      const current = recordsRef.current.find((item) => item.chat.id === chatId)
        ?? (await client.detail(chatId)).record;
      if (!isCurrent() || current.activeRun) return null;
      const updated = await client.updateLifecycle(chatId, { lifecycle: "archived", baseRevision: current.chat.revision });
      if (!isCurrent()) return null;
      setRecords((existing) => existing.filter((record) => record.chat.id !== chatId));
      if (activeChatIdRef.current === chatId) await newChat();
      return { chatId, revision: updated.chat.revision };
    } catch (error: unknown) {
      console.warn("[canonical-chat] Shell archive failed:", error instanceof Error ? error.name : "UnknownError");
      if (isCurrent()) setSafeError("The Chat could not be archived. Try again.");
      return null;
    }
  }, [client, setRecords, newChat, isCurrent]);

  const restoreConversation = useCallback(async (chatId: string, revision: number) => {
    if (!isCurrent()) return false;
    try {
      await client.updateLifecycle(chatId, { lifecycle: "active", baseRevision: revision });
      if (!isCurrent()) return false;
      await loadList();
      return true;
    } catch (error: unknown) {
      console.warn("[canonical-chat] Shell restore failed:", error instanceof Error ? error.name : "UnknownError");
      if (isCurrent()) setSafeError("The Chat could not be restored. Try again.");
      return false;
    }
  }, [client, loadList, isCurrent]);
  const chatRowActions = useMemo(() => createCanonicalChatRowActions({
    client, isCurrent, records: () => navigation.store?.getSnapshot().items ?? [],
    publish: updated => {
      setRecords(current => current.map(record => record.chat.id === updated.chat.id ? mergeChatNavigationRecord(record, updated) : record));
      setDetail(current => current?.record.chat.id === updated.chat.id ? { ...current, record: updated } : current);
      void loadList();
    }, reportFailure: () => setSafeError("The Chat could not be updated. Try again."),
  }), [client, isCurrent, setRecords, loadList, navigation.store]);
  const archiveClient = useMemo(() => ({
    list: client.list, search: client.search,
    updateLifecycle: async (id: string, input: { baseRevision: number; lifecycle: "active" | "archived" }) => {
      if (!isCurrent()) throw new Error("ChatAuthorityChanged");
      const updated = await client.updateLifecycle(id, input);
      if (!isCurrent()) throw new Error("ChatAuthorityChanged");
      setRecords(current => input.lifecycle === "archived" ? current.filter(row => row.chat.id !== id)
        : [updated, ...current.filter(row => row.chat.id !== id)].slice(0, 1000));
      if (input.lifecycle === "archived" && activeChatIdRef.current === id) await newChat();
      return updated;
    },
    delete: async (...args: Parameters<typeof client.delete>) => {
      const [id] = args;
      if (!isCurrent()) throw new Error("ChatAuthorityChanged");
      const result = await client.delete(...args);
      if (!isCurrent()) throw new Error("ChatAuthorityChanged");
      setRecords(current => current.filter(row => row.chat.id !== id));
      return result;
    },
  }), [client, isCurrent, newChat, setRecords]);
  const listArchivedConversations = useCallback((cursor?: string) => client.list({ lifecycle: "archived", limit: 50, ...(cursor ? { cursor } : {}) }), [client]);
  const archiveProjectChats = useCallback(async (projectId: string) => {
    if (!isCurrent()) return null;
    try {
      const result = await client.archiveProjectChats(projectId);
      if (!isCurrent()) return null;
      setRecords(current => current.filter(record => !result.archivedIds.includes(record.chat.id)));
      if (activeChatIdRef.current && result.archivedIds.includes(activeChatIdRef.current)) await newChat();
      return result;
    } catch (error: unknown) {
      console.warn("[canonical-chat] Shell project archive failed:", error instanceof Error ? error.name : "UnknownError");
      if (isCurrent()) setSafeError("Project chats could not be archived. Try again.");
      return null;
    }
  }, [client, isCurrent, newChat, setRecords]);
  const restoreArchivedChats = useCallback(async (chats: Array<{ chatId: string; revision: number }>) => {
    if (!isCurrent()) return [];
    const restoredIds: string[] = [];
    let failed = false;
    for (const chat of chats) {
      try {
        await client.updateLifecycle(chat.chatId, { lifecycle: "active", baseRevision: chat.revision });
        restoredIds.push(chat.chatId);
      } catch (error: unknown) {
        failed = true;
        console.warn("[canonical-chat] Shell project restore failed:", error instanceof Error ? error.name : "UnknownError");
      }
    }
    if (!isCurrent()) return restoredIds;
    try {
      await loadList();
    } catch (error: unknown) {
      console.warn("[canonical-chat] Shell project restore failed:", error instanceof Error ? error.name : "UnknownError");
      failed = true;
    }
    if (failed && isCurrent()) setSafeError("Some project chats could not be restored. Try again.");
    return restoredIds;
  }, [client, isCurrent, loadList]);

  const updateReadState = useCallback(async (chatId: string, input: import("@matrix-os/contracts").CanonicalUpdateChatReadStateRequest) => {
    if (!isCurrent()) return false;
    try {
      const response = await client.updateReadState(chatId, input);
      if (!isCurrent()) return false;
      rememberReadState(response);
      setRecords((current) => current.map((record) => mergeChatReadState(record, response)));
      const current = detailRef.current;
      if (current?.record.chat.id === chatId) {
        const next = { ...current, record: mergeChatReadState(current.record, response) };
        detailRef.current = next;
        setDetail(next);
      }
      return true;
    } catch (error: unknown) {
      if (!isCurrent()) return false;
      console.warn("[chat] Read state update failed:", error instanceof Error ? error.name : "UnknownError");
      setSafeError("The Chat could not be updated. Try again.");
      return false;
    }
  }, [client, setRecords, isCurrent, rememberReadState]);

  const selectedDetail = sameAuthority && detail?.record.chat.id === activeChatId ? detail : null;
  const replyRuns = useMemo(() => chatReplyRuns(selectedDetail), [selectedDetail]);
  const browserRetry = useMemo(() => browserRetryTarget(selectedDetail), [selectedDetail]);
  const messages = canonicalTranscriptWithPendingSend({ detail: selectedDetail, activeChatId, draftSession,
    pending: sameAuthority && pendingSend?.identity === navigationIdentity ? pendingSend : null,
    collaborationViewOpen: Boolean(selectedCollaborationView) });
  const selectedDetailError = detailError?.scope === navigationIdentity && detailError.chatId === activeChatId
    ? "Chat could not be loaded. Try again." : null;
  const visibleError = (sameAuthority ? safeError : null) ?? selectedDetailError ?? unreadNavigation.error ?? navigation.error;
  if (visibleError) {
    messages.push({ id: "canonical-safe-error", role: "system", content: visibleError, timestamp: Date.now() });
  }
  const activeRecord = selectedDetail
    ? selectedDetail.record
    : records.find((record) => record.chat.id === activeChatId);
  const detailLoading = activeChatId !== undefined && detail?.record.chat.id !== activeChatId;
  // A newly opened setup Chat can be absent from navigation until its first detail arrives.
  const sharedRecord = activeRecord && "collaboration" in activeRecord.chat
    && activeRecord.chat.collaboration?.mode === "shared";
  const checkoutPending = sameAuthority && detailLoading && !selectedDetailError
    && (!activeRecord || (Boolean(activeRecord.projectId) && !sharedRecord));
  const projectedSharedChat = sharedChatMembershipFromProjection(selectedDetail?.record.chat.collaboration);
  const collaborationView = (sameAuthority ? selectedCollaborationView : null)
    ?? (projectedSharedChat && activeRecord
      ? { kind: "canonical-chat" as const, chatId: activeRecord.chat.id,
        ...(activeRecord.projectId ? { projectId: activeRecord.projectId } : {}) }
      : undefined);
  return {
    collaborationView,
    openSharedChat,
    openSharedProject,
    openSharedHome,
    unreadOnly, setUnreadOnly,
    readState: selectedDetail?.record.readState,
    displayedThroughSeq: canonicalChatDisplayedIncomingSeq(selectedDetail?.messages ?? [], selectedDetail?.runs),
    updateReadState,
    messages,
    sessionId: activeChatId,
    loadedChatId: selectedDetail?.record.chat.id,
    busy: (sameAuthority && submitting) || detailLoading || Boolean(selectedDetail?.record.activeRun),
    activeRunId: selectedDetail?.record.activeRun?.runId,
    botSetupReview: botSetupReview(selectedDetail),
    currentTool: null,
    connected,
    queue: [],
    agentClient: authority.agentClient,
    sideChatClient: client,
    archiveClient,
    chatRowActions,
    terminalSessionIds: selectedDetail?.terminalSessionIds ?? [],
    browserPermissions: client.browserPermissions,
    readApprovalDiff: client.readApprovalDiff,
    agentSummaryClient: authority.summaryClient,
    authorityKey: navigationIdentity,
    gatewayUrl,
    composerIdentity,
    isCurrentAuthority: isCurrent,
    botEventRevision,
    routineOriginChat: selectedDetail?.record.chat,
    routineOriginEvents: eventSource,
    queuedTurns: selectedDetail?.queuedTurns ?? [],
    cancelQueuedTurn,
    steerQueuedTurn,
    chatProjectId: activeChatId ? activeRecord?.projectId : draftProjectId,
    chatFileScope: activeChatId ? canonicalChatFileScope(selectedDetail) : draftProjectId
      ? { kind: "project" as const, projectId: draftProjectId } : { kind: "home" as const },
    projectSkillRootAvailable: activeChatId
      ? checkoutPending ? "pending" : projectSkillRootAvailability(selectedDetail)
      : Boolean(draftProjectId),
    setChatProject,
    canSteerQueuedTurns: selectedDetail?.runs.find((run) => run.id === selectedDetail.record.activeRun?.runId)?.capabilitySnapshot.steering === "same_run",
    canEditQueuedTurns: true,
    providerSelection: selectedDetail?.record.chat.currentSelection,
    executionControls: selectedDetail ? canonicalChatExecutionControls({
      chatId: selectedDetail.record.chat.id, currentSelection: selectedDetail.record.chat.currentSelection, runs: selectedDetail.runs,
    }) : undefined,
    boundProviderInstanceId: selectedDetail?.record.providerBinding?.instanceId,
    boundProviderDriverKind: selectedDetail?.record.providerBinding?.driverKind,
    replyRuns,
    conversations: records.map(conversationMeta),
    navigationFresh:navigation.fresh,
    navigationTruncated:navigation.truncated,
    chatChangeRevision,
    chatReadStateUpdates: readUpdates.identity === navigationIdentity && sameAuthority ? readUpdates.records : [],
    chatRunStatusChange, planAwaitingApproval: planAwaitingApproval(detail),
    navigationPage: client.navigationPage,
    searchConversations: client.search,
    navigationUpdatedAt: navigation.updatedAt,
    navigationClassifications: unreadNavigation.items.map(item=>({chatId:item.chat.id,classification:item.classification})),
    activeConversationTitle: activeRecord?.chat.title,
    renameConversation,
    deleteConversation,
    archiveConversation,
    restoreConversation,
    listArchivedConversations,
    archiveProjectChats,
    restoreArchivedChats,
    composerDraftRequest: sameAuthority && previousComposerIdentity.current === composerIdentity ? composerDraftRequest : null,
    requestComposerDraft: (text, options) => {
      if (isCurrent()) setComposerDraftRequest({ id: ++composerDraftSequence.current, text, ...(options?.merge ? { merge: true } : {}) });
    },
    consumeComposerDraft: (id) => { if (isCurrent()) setComposerDraftRequest((current) => current?.id === id ? null : current); },
    submitMessage,
    newChat,
    switchConversation,
    abortCurrent,
    submitApproval,
    retryTurn,
    browserRetry: browserRetry ? { target: browserRetry, start: retryTurn } : undefined,
    submitInput,
  };
}
