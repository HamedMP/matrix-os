import { useDesktopRoutineConfirmation } from "./use-desktop-routine-confirmation";
import { RoutineActionIdSchema } from "@matrix-os/contracts";
import { browserPermissionRequest, type BrowserPermissionChoice } from "@matrix-os/contracts";
import { useChatReadState, mergeChatReadState, type CanonicalChatClientAdmission } from "@matrix-os/ui";
import { canonicalChatApprovals, canonicalChatDisplayedIncomingSeq, type CanonicalUpdateChatReadStateRequest } from "@matrix-os/contracts";
import { useCanonicalInputSubmission } from "./use-canonical-input-submission";
import type {
  CanonicalChatDetailResponse,
  CanonicalChatExecutionRootRef,
  CanonicalChatApprovalDecision,
  CanonicalChatRecord,
  CanonicalChatTurnAdmissionResponse,
  CanonicalCreateChatTurnRequest,
  CanonicalQueueChatTurnRequest,
  CanonicalSteerChatRunRequest,
  CanonicalUpdateQueuedChatTurnRequest,
} from "@matrix-os/contracts";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import type {
  CanonicalChatClient,
  CanonicalChatEventConsumer,
  CanonicalChatInvalidation,
} from "../../lib/canonical-chat-client";
import { diagnosticErrorKind } from "../../lib/errors";
import { createCanonicalChatRefresh, applyCanonicalChatContent, useCanonicalChatStopRecovery } from "@matrix-os/ui";
import { canonicalChatSubmitFailureMessage, FACTORY_CHAT_SENT_NOTICE, isCanonicalChatFactorySend } from "./canonical-chat-submit-error";
import { canonicalChatRequestId } from "./canonical-chat-submission";
import { completedResponseAnalytics } from "../../lib/canonical-chat-analytics";
import { createCanonicalChatAdmissionTracker, ChatAdmissionUnconfirmed, CHAT_ADMISSION_UNCONFIRMED } from "@matrix-os/ui";
import { useCanonicalPendingSend } from "./use-canonical-pending-send";
import { admitDesktopChatTurn, resolveDesktopAdmittedDetail, withChatContinuationRoot } from "./canonical-chat-turn-admission";

export type CanonicalChatRouteStatus = "idle" | "loading" | "ready" | "error";
const INITIAL_DETAIL_RETRY_MS = 200;
const INITIAL_DETAIL_MAX_RETRY_MS = 2_000;
const ACTIVE_RUN_FALLBACK_POLL_MS = 2_000;
const ACTIVE_RUN_FALLBACK_MAX_RETRY_MS = 10_000;
const STREAM_MESSAGE_REFRESH_COALESCE_MS = 200;
const MAX_STREAMED_MESSAGE_IDS = 200;

function detailWithRecord(
  detail: CanonicalChatDetailResponse,
  record: CanonicalChatRecord,
): CanonicalChatDetailResponse {
  return detail.record.chat.revision > record.chat.revision ? detail : { ...detail, record: mergeChatReadState(record, detail.record) };
}

function shouldApplyAcknowledgement(
  current: CanonicalChatRecord,
  response: CanonicalChatRecord,
  acknowledgedRunId: string,
): boolean {
  if (response.chat.id !== current.chat.id) return false;
  const currentCompletion = current.latestSuccessfulCompletion;
  const responseCompletion = response.latestSuccessfulCompletion;
  const responseHasStrictlyNewerCompletion = responseCompletion !== undefined
    && (currentCompletion === undefined || responseCompletion.completedAt > currentCompletion.completedAt);
  if (response.chat.revision < current.chat.revision) return false;
  if (responseCompletion?.runId !== acknowledgedRunId && !responseHasStrictlyNewerCompletion) {
    return false;
  }
  if (currentCompletion?.runId !== acknowledgedRunId && !responseHasStrictlyNewerCompletion) {
    return false;
  }
  return true;
}

export function useCanonicalChatRouteController({
  client,
  projectId,
  active,
  initialChatId = null,
  autoSelectFirst = true,
  externalNavigation = false,
  eventSource,
  onInvalidation,
  admissionIdentity = client,
}: {
  client: CanonicalChatClient;
  projectId: string | null;
  active: boolean;
  initialChatId?: string | null;
  autoSelectFirst?: boolean;
  externalNavigation?: boolean;
  eventSource?: CanonicalChatEventConsumer;
  onInvalidation?: (event: CanonicalChatInvalidation) => void;
  admissionIdentity?: unknown;
}) {
  const [admissions] = useState(createCanonicalChatAdmissionTracker);
  const pendingSend = useCanonicalPendingSend(admissionIdentity);
  const { startDraftSession, show: showPendingSend, clear: clearPendingSend } = pendingSend;
  const admissionSequence = useRef(0);
  const latestAdmissionId = useRef<string | undefined>(undefined);
  const selectionEpoch = useRef(0);
  const admissionAuthority = useRef({ client, identity: admissionIdentity, valid: active, mounted: true });
  useLayoutEffect(() => {
    const value = { client, identity: admissionIdentity, valid: active, mounted: true };
    admissionAuthority.current = value;
    return () => { value.valid = false; value.mounted = false; };
  }, [client, admissionIdentity, active]);
  const [items, setItems] = useState<CanonicalChatRecord[]>([]);
  const [activeChatId, setActiveChatId] = useState<string | null>(initialChatId);
  const [detail, setDetail] = useState<CanonicalChatDetailResponse | null>(null);
  const [status, setStatus] = useState<CanonicalChatRouteStatus>("idle");
  const [error, setError] = useState<string | null>(null);
  const activeChatIdRef = useRef<string | null>(initialChatId);
  const detailRef = useRef<CanonicalChatDetailResponse | null>(null);
  useEffect(() => { if (active) admissions.observe(admissionIdentity, detail); }, [admissions, admissionIdentity, detail, active]);
  useEffect(() => { if (active) admissions.invalidate(admissionIdentity); }, [admissions, admissionIdentity, active]);
  const onInvalidationRef = useRef(onInvalidation);
  onInvalidationRef.current = onInvalidation;
  const streamedMessagesRef = useRef<{ chatId: string | null; ids: string[] }>({
    chatId: initialChatId,
    ids: [],
  });
  const routeScopeRef = useRef<{ active: boolean; client: CanonicalChatClient; projectId: string | null; identity: unknown } | null>(null);
  const listRequestSequence = useRef(0);
  const detailRequestSequence = useRef(0);
  // Keep the stream checkpoint synchronous. React may defer/replay a state
  // updater after a newer SSE frame has already advanced detailRef.
  const updateDetail = useCallback((update: (
    current: CanonicalChatDetailResponse | null,
  ) => CanonicalChatDetailResponse | null) => {
    const next = update(detailRef.current);
    detailRef.current = next;
    setDetail(next);
  }, []);
  const acknowledgementAttemptRef = useRef<{
    client: CanonicalChatClient;
    chatId: string;
    runId: string;
  } | null>(null);
  const subscribeConnectionState = useCallback((notify: () => void) => {
    const subscription = eventSource?.subscribeConnectionState?.(notify);
    return () => subscription?.dispose();
  }, [eventSource]);
  const getConnectionState = useCallback(
    () => eventSource?.connectionState?.() ?? "idle",
    [eventSource],
  );
  const eventStreamState = useSyncExternalStore(
    subscribeConnectionState,
    getConnectionState,
    getConnectionState,
  );

  const loadDetail = useCallback(async (
    chatId: string,
    options: { background?: boolean } = {},
  ) => {
    const sequence = ++detailRequestSequence.current;
    try {
      let loaded = await client.getDetail(chatId, { limit: 200 });
      if (sequence !== detailRequestSequence.current) return null;
      const current = detailRef.current;
      if (current?.record.chat.id === loaded.record.chat.id
        && current.record.chat.revision > loaded.record.chat.revision) {
        return current;
      }
      if (current?.record.chat.id === loaded.record.chat.id) {
        loaded = { ...loaded, record: mergeChatReadState(loaded.record, current.record) };
      }
      detailRef.current = loaded;
      setDetail(loaded);
      if (!options.background) setError(null);
      return loaded;
    } catch (error: unknown) {
      console.warn("[canonical-chat] detail load failed:", diagnosticErrorKind(error));
      if (sequence !== detailRequestSequence.current) return null;
      if (!options.background) setError("Chat could not be loaded. Try again.");
      return null;
    }
  }, [client]);

  const reconcileStop = useCanonicalChatStopRecovery(admissionIdentity, active ? activeChatId : null,
    (chatId) => loadDetail(chatId, { background: true }));

  const load = useCallback(async (query = "", options: { background?: boolean } = {}) => {
    const sequence = ++listRequestSequence.current;
    // WorkRail owns the complete navigation cohort. Detail reads and replay
    // still run here; a selection must not restart its legacy list loader.
    if (externalNavigation && !query.trim()) {
      setStatus("ready");
      return;
    }
    if (!options.background) setStatus("loading");
    try {
      const page = query.trim()
        ? await client.search(query, { projectId, limit: 100 })
        : await client.list({ projectId, limit: 100 });
      if (sequence !== listRequestSequence.current) return;
      setItems((current) => page.items.map((item) => {
        const previous = current.find((candidate) => candidate.chat.id === item.chat.id);
        return previous ? mergeChatReadState(item, previous) : item;
      }));
      if (!options.background) setError(null);
      setStatus("ready");
      setActiveChatId((current) => {
        const next = current && page.items.some((record) => record.chat.id === current)
          ? current
          : autoSelectFirst ? page.items[0]?.chat.id ?? null : null;
        activeChatIdRef.current = next;
        return next;
      });
      if (page.items.length === 0) {
        detailRef.current = null;
        setDetail(null);
      }
    } catch (error: unknown) {
      console.warn("[canonical-chat] list load failed:", diagnosticErrorKind(error));
      if (sequence !== listRequestSequence.current) return;
      if (!options.background) setStatus("error");
      if (!options.background) setError("Chats could not be loaded. Try again.");
    }
  }, [autoSelectFirst, client, externalNavigation, projectId]);

  useLayoutEffect(() => {
    const previousScope = routeScopeRef.current;
    const visibilityOnly = previousScope?.active !== active && previousScope?.client === client
      && previousScope.projectId === projectId && previousScope.identity === admissionIdentity && initialChatId === activeChatIdRef.current;
    const scopeChanged = previousScope?.active !== active
      || previousScope.client !== client
      || previousScope.identity !== admissionIdentity
      || previousScope.projectId !== projectId;
    routeScopeRef.current = { active, client, projectId, identity: admissionIdentity };
    if (!scopeChanged && initialChatId === activeChatIdRef.current) return;
    listRequestSequence.current += 1;
    detailRequestSequence.current += 1;
    acknowledgementAttemptRef.current = null;
    if (visibilityOnly) {
      if (active) {
        void load("", { background: true });
        if (initialChatId) void loadDetail(initialChatId, { background: true });
      }
      return;
    }
    setItems([]);
    detailRef.current = null;
    setDetail(null);
    setActiveChatId(initialChatId);
    activeChatIdRef.current = initialChatId;
    setStatus("idle");
    setError(null);
    if (active) void load();
  }, [active, initialChatId, load, loadDetail, projectId, admissionIdentity]);

  useEffect(() => {
    if (!active || !eventSource) return;
    let current = true;
    let listRefreshInFlight = false;
    let listRefreshPending = false;
    const detailRefresh = createCanonicalChatRefresh(async () => (
      !activeChatId || Boolean(await loadDetail(activeChatId, { background: true }))
    ));
    const refreshList = async () => {
      if (listRefreshInFlight) {
        listRefreshPending = true;
        return;
      }
      listRefreshInFlight = true;
      do {
        listRefreshPending = false;
        await load("", { background: true });
      } while (current && listRefreshPending);
      listRefreshInFlight = false;
    };
    const subscription = eventSource.subscribe((event) => {
      admissions.invalidate(admissionIdentity, event.type === "chat.changed" ? event.chatId : undefined);
      if (event.type === "chat.changed" && event.chatId === activeChatIdRef.current) {
        onInvalidationRef.current?.(event);
      }
      if (event.type === "chat.changed" && event.content) {
        const record = event.content.content.record;
        setItems((current) => current.map((item) => item.chat.id === record.chat.id
          && item.chat.revision < record.chat.revision ? mergeChatReadState(record, item) : item));
        if (event.chatId === activeChatIdRef.current) {
          const streamedMessageId = event.content.content.messageDelta?.message.id;
          if (streamedMessageId) {
            const currentStream = streamedMessagesRef.current;
            const ids = currentStream.chatId === event.chatId
              ? currentStream.ids.filter((id) => id !== streamedMessageId)
              : [];
            streamedMessagesRef.current = {
              chatId: event.chatId,
              ids: [...ids, streamedMessageId].slice(-MAX_STREAMED_MESSAGE_IDS),
            };
          }
          const current = detailRef.current;
          const next = current ? applyCanonicalChatContent(current, event.content) : null;
          if (next) {
            detailRef.current = next;
            setDetail(next);
          } else detailRefresh.schedule();
        }
        return;
      }
      if (event.type === "chat.full_refresh") {
        void refreshList();
        detailRefresh.schedule();
        return;
      }
      if (event.chatId === activeChatIdRef.current) {
        detailRefresh.schedule(
          event.eventType === "run.message" ? STREAM_MESSAGE_REFRESH_COALESCE_MS : 0,
        );
      }
    });
    return () => {
      current = false;
      listRefreshPending = false;
      detailRefresh.dispose();
      subscription.dispose();
    };
  }, [active, activeChatId, eventSource, load, loadDetail, admissions, admissionIdentity]);

  useEffect(() => {
    if (!active || !activeChatId || detail?.record.chat.id === activeChatId) return;
    let cancelled = false;
    let timeout: number | undefined;
    let consecutiveFailures = 0;
    const loadInitialDetail = async () => {
      const loaded = await loadDetail(activeChatId);
      if (cancelled || loaded) return;
      consecutiveFailures += 1;
      timeout = window.setTimeout(
        () => void loadInitialDetail(),
        Math.min(
          INITIAL_DETAIL_RETRY_MS * (2 ** consecutiveFailures),
          INITIAL_DETAIL_MAX_RETRY_MS,
        ),
      );
    };
    void loadInitialDetail();
    return () => {
      cancelled = true;
      if (timeout !== undefined) window.clearTimeout(timeout);
    };
  }, [active, activeChatId, detail?.record.chat.id, loadDetail]);

  useEffect(() => {
    const completion = detail?.record.latestSuccessfulCompletion;
    if (!active || !activeChatId || detail?.record.chat.id !== activeChatId || !completion) {
      acknowledgementAttemptRef.current = null;
      return;
    }
    if (!completion.unacknowledged) return;
    const existing = acknowledgementAttemptRef.current;
    if (existing?.client === client
      && existing.chatId === activeChatId
      && existing.runId === completion.runId) {
      return;
    }
    const routeScope = routeScopeRef.current;
    const attempt = { client, chatId: activeChatId, runId: completion.runId };
    acknowledgementAttemptRef.current = attempt;
    const analytics = completedResponseAnalytics(detail, completion.runId);
    const acknowledgement = analytics
      ? client.acknowledgeCompletion(activeChatId, completion.runId, analytics)
      : client.acknowledgeCompletion(activeChatId, completion.runId);
    void acknowledgement.then((record) => {
      if (!routeScope?.active || routeScopeRef.current !== routeScope
        || activeChatIdRef.current !== attempt.chatId) {
        return;
      }
      const current = detailRef.current;
      if (!current || current.record.chat.id !== attempt.chatId
        || !shouldApplyAcknowledgement(current.record, record, attempt.runId)) {
        return;
      }
      const next = detailWithRecord(current, record);
      detailRef.current = next;
      setDetail(next);
      setItems((items) => items.map((item) => (
        item.chat.id === record.chat.id
          && shouldApplyAcknowledgement(item, record, attempt.runId)
          ? mergeChatReadState(record, item)
          : item
      )));
    }).catch((error: unknown) => {
      console.warn("[canonical-chat] completion acknowledgement failed:", diagnosticErrorKind(error));
      if (acknowledgementAttemptRef.current === attempt) {
        acknowledgementAttemptRef.current = null;
      }
    });
  }, [
    active,
    activeChatId,
    client,
    detail?.record.chat.id,
    detail?.record.latestSuccessfulCompletion?.runId,
    detail?.record.latestSuccessfulCompletion?.unacknowledged,
  ]);

  useEffect(() => {
    if (!active || !activeChatId || !detail?.record.activeRun || eventStreamState === "open") return;
    let cancelled = false;
    let timeout: number | undefined;
    let consecutiveFailures = 0;
    const poll = (delay = ACTIVE_RUN_FALLBACK_POLL_MS) => {
      timeout = window.setTimeout(async () => {
        const loaded = await loadDetail(activeChatId, { background: true });
        if (cancelled) return;
        if (!loaded) {
          consecutiveFailures += 1;
          poll(Math.min(
            ACTIVE_RUN_FALLBACK_POLL_MS * (2 ** consecutiveFailures),
            ACTIVE_RUN_FALLBACK_MAX_RETRY_MS,
          ));
          return;
        }
        consecutiveFailures = 0;
        if (loaded.record.activeRun) poll();
      }, delay);
    };
    poll();
    return () => {
      cancelled = true;
      if (timeout !== undefined) window.clearTimeout(timeout);
    };
  }, [active, activeChatId, Boolean(detail?.record.activeRun), eventStreamState, loadDetail]);

  const selectChat = useCallback((chatId: string | null) => {
    admissionSequence.current += 1;
    selectionEpoch.current += 1;
    startDraftSession(selectionEpoch.current);
    detailRequestSequence.current += 1;
    setActiveChatId(chatId);
    activeChatIdRef.current = chatId;
    detailRef.current = null;
    setDetail(null);
    setError(null);
  }, [startDraftSession]);

  const search = useCallback(async (query: string) => {
    await load(query);
  }, [load]);

  const moveProject = useCallback(async (targetProjectId: string | null) => {
    if (!detail) return null;
    const routeScope = routeScopeRef.current;
    const selectedChatId = detail.record.chat.id;
    const isCurrentScope = () => Boolean(routeScope?.active && routeScopeRef.current === routeScope
      && activeChatIdRef.current === selectedChatId);
    try {
      const record = await client.updateProject(detail.record.chat.id, {
        baseRevision: detail.record.chat.revision,
        projectId: targetProjectId,
      });
      if (!isCurrentScope()) return null;
      updateDetail((current) => {
        const next = current ? detailWithRecord(current, record) : current;
        return next;
      });
      setItems((current) => current.map((item) => (
        item.chat.id === record.chat.id ? record : item
      )));
      setError(null);
      return record;
    } catch (error: unknown) {
      console.warn("[canonical-chat] project move failed:", diagnosticErrorKind(error));
      if (!isCurrentScope()) return null;
      await loadDetail(detail.record.chat.id);
      if (isCurrentScope()) setError("The Chat could not be moved. Refresh and try again.");
      return null;
    }
  }, [client, detail, loadDetail, updateDetail]);

  const pendingDraft = (draftKey: string) => {
    const chatId = activeChatIdRef.current;
    return chatId ? admissions.pendingDraft(admissionIdentity, chatId, draftKey) : null;
  };

  const canOfferProjectCheckout = (
    input: Omit<CanonicalCreateChatTurnRequest, "clientRequestId" | "baseRevision">,
    worktree: Extract<CanonicalChatExecutionRootRef, { kind: "worktree" }>,
    revision: number,
  ) => {
    const current = detailRef.current;
    const chatId = activeChatIdRef.current;
    const authority = admissionAuthority.current;
    if (!authority.valid || authority.client !== client || authority.identity !== admissionIdentity
      || !routeScopeRef.current?.active || !current || !chatId || current.record.chat.id !== chatId || current.record.activeRun
      || current.record.chat.revision !== revision) return false;
    const inherited = withChatContinuationRoot(input, current, chatId);
    const root = inherited.executionRoot;
    return !input.executionRoot && root?.kind === "worktree" && root.projectId === worktree.projectId
      && root.worktreeId === worktree.worktreeId && !admissions.hasUnresolved(admissionIdentity, chatId, input);
  };

  const submitTurn = useCallback(async (
    input: Omit<CanonicalCreateChatTurnRequest, "clientRequestId" | "baseRevision"> & { clientRequestId?: string },
    title: string,
    initialProjectId: string | null = projectId,
    onAccepted?: () => void,
    onRejected?: () => void,
    options?: {
      draftKey?: string;
      confirmed?: (receipt: CanonicalChatTurnAdmissionResponse) => void;
      unconfirmed?: () => void;
    },
    /** The pending message shows; the composer lets its draft go. */
    onShown?: () => void,
  ) => {
    const routeScope = routeScopeRef.current;
    const selectedChatId = activeChatIdRef.current;
    const authority = admissionAuthority.current;
    const sequence = ++admissionSequence.current;
    latestAdmissionId.current = undefined;
    const isCurrentScope = () => Boolean(routeScope?.active && routeScopeRef.current === routeScope
      && activeChatIdRef.current === selectedChatId && authority.valid && admissionAuthority.current === authority);
    if (!isCurrentScope()) return null;
    let pendingRequestId: string | undefined;
    let admissionConfirmed = false;
    const pendingToken = {};
    const sendDraftSession = selectionEpoch.current;
    try {
      const current = detailRef.current;
      const admitted: CanonicalChatClientAdmission | null = await admitDesktopChatTurn({ client, tracker: admissions, identity: admissionIdentity,
        scope: selectedChatId ?? `new:${initialProjectId ?? "global"}:${selectionEpoch.current}`,
        input, title, projectId: initialProjectId, detail: current, selectedChatId, draftKey: options?.draftKey,
        current: () => detailRef.current,
        isCurrent: () => admissionAuthority.current.valid && admissionAuthority.current.mounted
          && admissionAuthority.current.client === client && admissionAuthority.current.identity === admissionIdentity,
        canAcknowledge: () => admissionAuthority.current.mounted && admissionAuthority.current.client === client
          && admissionAuthority.current.identity === admissionIdentity,
        mayDispatch: isCurrentScope,
        onPrepared: id => {
          latestAdmissionId.current = id;
          if (selectedChatId) pendingRequestId = id;
          const sessionEnded = () => selectionEpoch.current !== sendDraftSession;
          showPendingSend({ token: pendingToken, identity: admissionIdentity, sourceChatId: selectedChatId ?? undefined, draftSession: sendDraftSession },
            { requestId: id, chatId: selectedChatId ?? "", parts: input.parts }, sessionEnded);
          if ((selectedChatId ?? undefined) !== undefined || !sessionEnded()) onShown?.();
        },
        onAccepted: () => onAccepted?.(), onRejected,
        onConfirmed: (id, receipt) => {
          const current = admissionAuthority.current;
          if (!current.valid || !current.mounted || current.client !== client || current.identity !== admissionIdentity
            || activeChatIdRef.current !== selectedChatId) return;
          if (latestAdmissionId.current !== id) return;
          admissionConfirmed = true;
          setError(current => current === CHAT_ADMISSION_UNCONFIRMED ? null : current);
          if (isCurrentScope() && receipt.turn.clientRequestId === id) options?.confirmed?.(receipt);
        },
        onSnapshot: fresh => {
          if (!isCurrentScope() || admissionSequence.current !== sequence) return;
          const previous = detailRef.current;
          if (previous && previous.record.chat.revision > fresh.record.chat.revision) return;
          detailRef.current = fresh; setDetail(fresh);
        },
      });
      if (!admitted) return null;
      if (!isCurrentScope() || admissionSequence.current !== sequence) return null;
      const resolved = resolveDesktopAdmittedDetail(admitted, current, detailRef.current);
      setActiveChatId(admitted.record.chat.id);
      activeChatIdRef.current = admitted.record.chat.id;
      detailRef.current = resolved;
      setDetail(resolved);
      setItems((existing) => [
        resolved.record,
        ...existing.filter((item) => item.chat.id !== admitted.record.chat.id),
      ]);
      setError(null);
      return admitted;
    } catch (error: unknown) {
      console.warn("[canonical-chat] submit failed:", diagnosticErrorKind(error instanceof ChatAdmissionUnconfirmed ? error.cause : error));
      if (!isCurrentScope() || admissionSequence.current !== sequence || admissionConfirmed) return null;
      if (selectedChatId && isCanonicalChatFactorySend(error)) { // Card chat factory mode: the factory mirrors the thread here.
        onAccepted?.(); await loadDetail(selectedChatId, { background: true });
        if (isCurrentScope()) setError(FACTORY_CHAT_SENT_NOTICE);
        return null;
      }
      if (pendingRequestId && error instanceof ChatAdmissionUnconfirmed) options?.unconfirmed?.();
      setError(error instanceof ChatAdmissionUnconfirmed ? CHAT_ADMISSION_UNCONFIRMED : canonicalChatSubmitFailureMessage(error));
      return null;
    } finally {
      // Accepted turns now come from the detail; a rejected send's draft goes
      // back to the composer. Clear only this send's message, even after a chat
      // switch, never a newer one.
      clearPendingSend(pendingToken);
    }
  }, [client, projectId, admissions, admissionIdentity, showPendingSend, clearPendingSend, loadDetail]);

  const cancelActiveRun = useCallback(async () => {
    const activeRun = detail?.record.activeRun;
    if (!detail || !activeRun) return;
    const routeScope = routeScopeRef.current;
    const isCurrentScope = () => Boolean(routeScope?.active && routeScopeRef.current === routeScope
      && activeChatIdRef.current === detail.record.chat.id);
    try {
      await client.cancelRun(detail.record.chat.id, activeRun.runId, {
        clientRequestId: canonicalChatRequestId(),
      });
      if (!isCurrentScope()) return;
      reconcileStop(detail.record.chat.id, activeRun.runId);
    } catch (error: unknown) {
      console.warn("[canonical-chat] cancel failed:", diagnosticErrorKind(error));
      if (!isCurrentScope()) return;
      setError("The active Run could not be stopped. Try again.");
    }
  }, [client, detail, reconcileStop]);

  const steerActiveRun = useCallback(async (parts: CanonicalSteerChatRunRequest["parts"]) => {
    const current = detailRef.current;
    const activeRun = current?.record.activeRun;
    const run = activeRun
      ? current?.runs.find((candidate) => candidate.id === activeRun.runId)
      : undefined;
    if (!current || !activeRun || run?.capabilitySnapshot.steering !== "same_run") return null;
    const routeScope = routeScopeRef.current;
    const isCurrentScope = () => Boolean(routeScope?.active && routeScopeRef.current === routeScope);
    try {
      const response = await client.steerRun(current.record.chat.id, activeRun.runId, {
        clientRequestId: canonicalChatRequestId(),
        expectedTurnId: activeRun.turnId,
        parts,
      });
      if (!isCurrentScope()) return null;
      detailRequestSequence.current += 1;
      updateDetail((currentDetail) => {
        if (!currentDetail || currentDetail.record.chat.id !== current.record.chat.id
          || currentDetail.record.chat.revision > current.record.chat.revision) return currentDetail;
        const messages = currentDetail.messages.some((message) => message.id === response.message.id)
          ? currentDetail.messages
          : [...currentDetail.messages, response.message];
        const next = {
          ...currentDetail,
          record: response.steering === "accepted" ? {
            ...currentDetail.record,
            chat: {
              ...currentDetail.record.chat,
              revision: currentDetail.record.chat.revision + 2,
              messageCount: currentDetail.record.chat.messageCount + 1,
              updatedAt: response.message.createdAt,
            },
          } : currentDetail.record,
          messages,
        };
        return next;
      });
      setError(null);
      return response;
    } catch (error: unknown) {
      console.warn("[canonical-chat] steer failed:", diagnosticErrorKind(error));
      if (!isCurrentScope()) return null;
      setError("The active Run could not be steered. Try Queue next instead.");
      await loadDetail(current.record.chat.id);
      return null;
    }
  }, [client, loadDetail, updateDetail]);

  const queueTurn = useCallback(async (
    input: Omit<CanonicalQueueChatTurnRequest, "clientRequestId" | "baseRevision"> & { clientRequestId?: string },
    onAccepted?: () => void,
  ) => {
    const current = detailRef.current;
    if (!current || (!current.record.activeRun && !input.clientRequestId)) return null;
    const routeScope = routeScopeRef.current;
    const isCurrentScope = () => Boolean(routeScope?.active && routeScopeRef.current === routeScope
      && activeChatIdRef.current === current.record.chat.id);
    if (!isCurrentScope()) return null;
    try {
      const response = await client.queueTurn(current.record.chat.id, {
        ...withChatContinuationRoot(input, current, activeChatIdRef.current),
        clientRequestId: input.clientRequestId ?? canonicalChatRequestId(),
        baseRevision: current.record.chat.revision,
      });
      // Actual admission settles the original draft even when current-view publication is stale.
      onAccepted?.();
      if (!isCurrentScope()) return null;
      if (response.alreadyClaimed) {
        await loadDetail(current.record.chat.id);
        if (!isCurrentScope()) return null;
        setError(null);
        return response;
      }
      detailRequestSequence.current += 1;
      updateDetail((currentDetail) => {
        if (!currentDetail || currentDetail.record.chat.id !== current.record.chat.id
          || currentDetail.record.chat.revision > current.record.chat.revision) return currentDetail;
        const existing = currentDetail.queuedTurns ?? [];
        const queuedTurns = existing.some((turn) => turn.id === response.queuedTurn.id)
          ? existing.map((turn) => turn.id === response.queuedTurn.id ? response.queuedTurn : turn)
          : [...existing, response.queuedTurn];
        const next = {
          ...currentDetail,
          record: {
            ...currentDetail.record,
            chat: {
              ...currentDetail.record.chat,
              revision: currentDetail.record.chat.revision + 1,
              updatedAt: response.queuedTurn.updatedAt,
            },
          },
          queuedTurns,
        };
        return next;
      });
      setError(null);
      return response;
    } catch (error: unknown) {
      console.warn("[canonical-chat] queue failed:", diagnosticErrorKind(error));
      if (!isCurrentScope() || activeChatIdRef.current !== current.record.chat.id) return null;
      await loadDetail(current.record.chat.id);
      if (!isCurrentScope() || activeChatIdRef.current !== current.record.chat.id) return null;
      setError("The message could not be queued. Refresh and try again.");
      return null;
    }
  }, [client, loadDetail, updateDetail]);

  const updateQueuedTurn = useCallback(async (
    queuedTurnId: string,
    parts: CanonicalUpdateQueuedChatTurnRequest["parts"],
    onAccepted?: () => void,
  ) => {
    const current = detailRef.current;
    if (!current) return null;
    const routeScope = routeScopeRef.current;
    const isCurrentScope = () => Boolean(routeScope?.active && routeScopeRef.current === routeScope
      && activeChatIdRef.current === current.record.chat.id);
    try {
      const response = await client.updateQueuedTurn(current.record.chat.id, queuedTurnId, {
        clientRequestId: canonicalChatRequestId(),
        baseRevision: current.record.chat.revision,
        parts,
      });
      // Actual admission settles the original draft even when current-view publication is stale.
      onAccepted?.();
      if (!isCurrentScope()) return null;
      detailRequestSequence.current += 1;
      updateDetail((currentDetail) => {
        if (!currentDetail || currentDetail.record.chat.id !== current.record.chat.id
          || currentDetail.record.chat.revision > current.record.chat.revision) return currentDetail;
        const next = {
          ...currentDetail,
          record: {
            ...currentDetail.record,
            chat: {
              ...currentDetail.record.chat,
              revision: currentDetail.record.chat.revision + 1,
              updatedAt: response.queuedTurn.updatedAt,
            },
          },
          queuedTurns: (currentDetail.queuedTurns ?? []).map((turn) => (
            turn.id === queuedTurnId ? response.queuedTurn : turn
          )),
        };
        return next;
      });
      setError(null);
      return response;
    } catch (error: unknown) {
      console.warn("[canonical-chat] queue update failed:", diagnosticErrorKind(error));
      if (!isCurrentScope() || activeChatIdRef.current !== current.record.chat.id) return null;
      await loadDetail(current.record.chat.id);
      if (!isCurrentScope() || activeChatIdRef.current !== current.record.chat.id) return null;
      setError("The queued message could not be saved. Refresh and try again.");
      return null;
    }
  }, [client, loadDetail, updateDetail]);

  const steerQueuedTurn = useCallback(async (queuedTurnId: string) => {
    const current = detailRef.current;
    const activeRun = current?.record.activeRun;
    const run = activeRun
      ? current?.runs.find((candidate) => candidate.id === activeRun.runId)
      : undefined;
    if (!current || !activeRun || run?.capabilitySnapshot.steering !== "same_run") return null;
    const routeScope = routeScopeRef.current;
    const isCurrentScope = () => Boolean(routeScope?.active && routeScopeRef.current === routeScope);
    try {
      const response = await client.steerQueuedTurn(
        current.record.chat.id,
        activeRun.runId,
        queuedTurnId,
        {
          clientRequestId: canonicalChatRequestId(),
          baseRevision: current.record.chat.revision,
          expectedTurnId: activeRun.turnId,
        },
      );
      if (!isCurrentScope()) return null;
      detailRequestSequence.current += 1;
      updateDetail((currentDetail) => {
        if (!currentDetail || currentDetail.record.chat.id !== current.record.chat.id
          || currentDetail.record.chat.revision > current.record.chat.revision) return currentDetail;
        const messages = currentDetail.messages.some((message) => message.id === response.message.id)
          ? currentDetail.messages
          : [...currentDetail.messages, response.message];
        const next = {
          ...currentDetail,
          record: response.steering === "accepted" ? {
            ...currentDetail.record,
            chat: {
              ...currentDetail.record.chat,
              revision: currentDetail.record.chat.revision + 2,
              messageCount: currentDetail.record.chat.messageCount + 1,
              updatedAt: response.message.createdAt,
            },
          } : currentDetail.record,
          messages,
          queuedTurns: (currentDetail.queuedTurns ?? []).filter((turn) => turn.id !== queuedTurnId),
        };
        return next;
      });
      setError(null);
      return response;
    } catch (error: unknown) {
      console.warn("[canonical-chat] queued steer failed:", diagnosticErrorKind(error));
      if (!isCurrentScope()) return null;
      await loadDetail(current.record.chat.id);
      setError("The queued message could not steer this Run. It remains in Queue.");
      return null;
    }
  }, [client, loadDetail, updateDetail]);

  const reorderQueuedTurns = useCallback(async (queuedTurnIds: string[]) => {
    const current = detailRef.current;
    if (!current) return false;
    const routeScope = routeScopeRef.current;
    const isCurrentScope = () => Boolean(routeScope?.active && routeScopeRef.current === routeScope);
    try {
      const response = await client.reorderQueuedTurns(current.record.chat.id, {
        clientRequestId: canonicalChatRequestId(),
        baseRevision: current.record.chat.revision,
        queuedTurnIds,
      });
      if (!isCurrentScope()) return false;
      detailRequestSequence.current += 1;
      updateDetail((currentDetail) => {
        if (!currentDetail || currentDetail.record.chat.id !== current.record.chat.id
          || currentDetail.record.chat.revision > current.record.chat.revision) return currentDetail;
        const next = {
          ...currentDetail,
          record: {
            ...currentDetail.record,
            chat: {
              ...currentDetail.record.chat,
              revision: currentDetail.record.chat.revision + 1,
            },
          },
          queuedTurns: response.queuedTurns,
        };
        return next;
      });
      setError(null);
      return true;
    } catch (error: unknown) {
      console.warn("[canonical-chat] queue reorder failed:", diagnosticErrorKind(error));
      if (!isCurrentScope()) return false;
      setError("The Queue order could not be saved. Refresh and try again.");
      await loadDetail(current.record.chat.id);
      return false;
    }
  }, [client, loadDetail, updateDetail]);

  const cancelQueuedTurn = useCallback(async (queuedTurnId: string) => {
    const current = detailRef.current;
    if (!current) return false;
    const routeScope = routeScopeRef.current;
    const isCurrentScope = () => Boolean(routeScope?.active && routeScopeRef.current === routeScope);
    try {
      const response = await client.cancelQueuedTurn(current.record.chat.id, queuedTurnId, {
        clientRequestId: canonicalChatRequestId(),
        baseRevision: current.record.chat.revision,
      });
      if (!isCurrentScope()) return false;
      detailRequestSequence.current += 1;
      updateDetail((currentDetail) => {
        if (!currentDetail || currentDetail.record.chat.id !== current.record.chat.id
          || currentDetail.record.chat.revision > current.record.chat.revision) return currentDetail;
        const next = {
          ...currentDetail,
          record: response.cancellation === "cancelled" ? {
            ...currentDetail.record,
            chat: {
              ...currentDetail.record.chat,
              revision: currentDetail.record.chat.revision + 1,
            },
          } : currentDetail.record,
          queuedTurns: (currentDetail.queuedTurns ?? []).filter((turn) => turn.id !== queuedTurnId),
        };
        return next;
      });
      setError(null);
      return true;
    } catch (error: unknown) {
      console.warn("[canonical-chat] queue cancellation failed:", diagnosticErrorKind(error));
      if (!isCurrentScope()) return false;
      setError("The queued message could not be cancelled. Refresh and try again.");
      await loadDetail(current.record.chat.id);
      return false;
    }
  }, [client, loadDetail, updateDetail]);

  const submitInput = useCanonicalInputSubmission({ client, detailRef, scopeRef: routeScopeRef, loadDetail, setError });

  const routineConfirmation = useDesktopRoutineConfirmation({ client, identity: admissionIdentity, active, chatId: activeChatId, projectId });
  const submitApproval = useCallback(async (
    approvalId: string,
    decision: CanonicalChatApprovalDecision,
    browserChoice?: BrowserPermissionChoice,
  ) => {
    const routine = RoutineActionIdSchema.safeParse(approvalId).success;
    if (routine && !routineConfirmation.isCurrent()) return false;
    const current = detailRef.current;
    const activeRun = current?.record.activeRun;
    if (!current || !activeRun) return false;
    const routeScope = routeScopeRef.current;
    const isCurrentScope = () => Boolean(routeScope?.active && routeScopeRef.current === routeScope && (!routine || routineConfirmation.isCurrent()));
    try {
      const approval = canonicalChatApprovals(current).find(item =>
        item.pending && item.runId === activeRun.runId && item.approvalId === approvalId);
      if (approval?.browserApproval && !browserChoice) throw new Error("Browser scope required");
      if (routine) {
        if (!approval) return false;
        await routineConfirmation.open(approvalId);
        return isCurrentScope(); // Browser opening is pending; canonical events alone settle the decision.
      }
      await client.submitApproval(current.record.chat.id, activeRun.runId, approvalId, browserChoice ? browserPermissionRequest(approval, browserChoice, canonicalChatRequestId()) : {
        clientRequestId: canonicalChatRequestId(),
        decision,
        ...(approval?.actionDigest !== undefined ? { actionDigest: approval.actionDigest } : {}),
      });
      if (!isCurrentScope()) return false;
      await loadDetail(current.record.chat.id);
      return true;
    } catch (error: unknown) {
      console.warn("[canonical-chat] approval failed:", diagnosticErrorKind(error));
      if (!isCurrentScope()) return false;
      setError("The approval could not be submitted. Refresh and try again.");
      await loadDetail(current.record.chat.id);
      return false;
    }
  }, [client, loadDetail, routineConfirmation]);

  const retryTurn = useCallback(async (turnId: string) => {
    const current = detailRef.current;
    if (!current || current.record.activeRun) return null;
    const routeScope = routeScopeRef.current;
    const isCurrentScope = () => Boolean(routeScope?.active && routeScopeRef.current === routeScope);
    try {
      const admitted = await client.retryTurn(current.record.chat.id, turnId, {
        clientRequestId: canonicalChatRequestId(),
        baseRevision: current.record.chat.revision,
      });
      if (!isCurrentScope()) return null;
      const existing = detailRef.current;
      if (!existing || existing.record.chat.id !== admitted.record.chat.id) return null;
      if (existing.record.chat.revision >= admitted.record.chat.revision) return admitted;
      const next = {
        ...existing,
        record: admitted.record,
        runs: [
          ...existing.runs.filter((run) => run.id !== admitted.run.id),
          admitted.run,
        ],
      };
      detailRef.current = next;
      setDetail(next);
      setItems((existing) => existing.map((item) => (
        item.chat.id === admitted.record.chat.id ? admitted.record : item
      )));
      setError(null);
      return admitted;
    } catch (error: unknown) {
      console.warn("[canonical-chat] retry failed:", diagnosticErrorKind(error));
      if (!isCurrentScope()) return null;
      setError("The Run could not be retried. Refresh and try again.");
      await loadDetail(current.record.chat.id);
      return null;
    }
  }, [client, loadDetail]);

  const deleteChat = useCallback(async (chatId: string) => {
    const routeScope = routeScopeRef.current;
    const isCurrentScope = () => Boolean(routeScope?.active && routeScopeRef.current === routeScope);
    try {
      await client.delete(chatId, canonicalChatRequestId());
      if (!isCurrentScope()) return false;
      setItems((current) => current.filter((item) => item.chat.id !== chatId));
      if (activeChatIdRef.current === chatId) selectChat(null);
      setError(null);
      return true;
    } catch (error: unknown) {
      console.warn("[canonical-chat] delete failed:", diagnosticErrorKind(error));
      if (!isCurrentScope()) return false;
      setError("The Chat could not be deleted. Try again.");
      return false;
    }
  }, [client, selectChat]);

  const updateReadState = useCallback(async (chatId: string, input: CanonicalUpdateChatReadStateRequest) => {
    const scope = routeScopeRef.current;
    try {
      const response = await client.updateReadState(chatId, input);
      if (routeScopeRef.current !== scope) return false;
      setItems((current) => current.map((item) => mergeChatReadState(item, response)));
      updateDetail((current) => current ? { ...current, record: mergeChatReadState(current.record, response) } : current);
      return true;
    } catch (error: unknown) {
      console.warn("[chat] Read state update failed:", diagnosticErrorKind(error));
      if (routeScopeRef.current === scope) setError("The Chat could not be updated. Try again.");
      return false;
    }
  }, [client, updateDetail]);
  useChatReadState({
    chatId: activeChatId,
    state: detail?.record.chat.id === activeChatId ? detail.record.readState : undefined,
    throughSeq: canonicalChatDisplayedIncomingSeq(detail?.messages ?? [], detail?.runs),
    active, onRead: updateReadState,
  });

  return {
    updateReadState,
    items,
    activeChatId,
    detail,
    pendingTurn: pendingSend.pendingTurn,
    displayTranscript: pendingSend.transcript(detail, activeChatId),
    streamedMessageIds: streamedMessagesRef.current.chatId === activeChatId
      ? streamedMessagesRef.current.ids
      : [],
    status,
    error,
    selectChat,
    search,
    refresh: load,
    moveProject,
    submitTurn,
    canOfferProjectCheckout,
    pendingDraft,
    cancelActiveRun,
    steerActiveRun,
    queueTurn,
    updateQueuedTurn,
    steerQueuedTurn,
    reorderQueuedTurns,
    cancelQueuedTurn,
    submitApproval,
    submitInput,
    retryTurn,
    deleteChat,
    startNewChat: () => selectChat(null),
  };
}
