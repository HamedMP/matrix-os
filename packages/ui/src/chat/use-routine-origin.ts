import { safeHttpStatus } from "../chat-agents/safe-http-status.js";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { CanonicalChatEventConsumer, CanonicalChatInvalidation } from "../canonical-chat-event-source.js";
import type { BotInteraction, RoutineChatOriginView } from "@matrix-os/contracts";
import {
  isRoutineOriginApproval, ROUTINE_ORIGIN_ERROR, type RoutineOriginClient, type RoutineOriginDecision,
} from "./routine-origin-client.js";

type Scope = { client?: RoutineOriginClient | null; chatId?: string | null; eligible: boolean; identity?: unknown; requiredReview?: boolean; reportReadErrors?: boolean; events?: CanonicalChatEventConsumer };
type ExactDecision = { interactionId: string; baseRevision: number; decision: RoutineOriginDecision["decision"] };
type Status = {
  view: RoutineChatOriginView | null; pending: boolean; error: string; notice: string; uncertain: ExactDecision | null;
};
const empty: Status = { view: null, pending: false, error: "", notice: "", uncertain: null };
const READ_SPACING_MS = 5_000;
// The Gateway read quota has a one-minute window. Even explicit refresh must
// wait for that window after 429 rather than repeatedly consuming the quota.
const RATE_LIMIT_COOLDOWN_MS = 60_000;
type ReadKind = "initial" | "poll" | "event" | "refresh" | "reconcile";
type ReadBudget = Pick<Scope, "client" | "chatId" | "identity"> & { nextReadAt: number; retryAt: number };
type Session = {
  scope: Scope;
  budget: ReadBudget;
  controller: AbortController;
  status: Status;
  sequence: number;
  reading: boolean;
  knownSchedule: boolean;
  readRequested: boolean;
  read?: (kind: "event" | "poll") => void;
  retryDelayMs: number;
  trailingRead?: ReturnType<typeof setTimeout>;
  legacyPoll?: ReturnType<typeof setInterval>;
};

function drainRequestedRead(session: Session) {
  if (!session.readRequested || !session.read || session.reading || session.status.pending || session.controller.signal.aborted) return;
  if (session.trailingRead !== undefined) clearTimeout(session.trailingRead);
  const delay = Math.max(session.budget.nextReadAt, session.budget.retryAt) - Date.now();
  if (delay > 0) {
    session.trailingRead = setTimeout(() => {
      session.trailingRead = undefined;
      drainRequestedRead(session);
    }, delay);
    return;
  }
  session.trailingRead = undefined;
  session.read("event");
}

function isTransientReadFailure(error: unknown, status: number | null): boolean {
  if (status !== null) return status === 408 || status === 500 || status === 502 || status === 503 || status === 504;
  return error instanceof TypeError || error instanceof DOMException && error.name === "TimeoutError"
    || Boolean(error && typeof error === "object" && "category" in error &&
      (error.category === "offline" || error.category === "timeout"));
}

function affectsRoutineOrigin(event: CanonicalChatInvalidation, chatId: string): boolean {
  if (event.type === "chat.full_refresh") return true;
  if (event.chatId !== chatId) return false;
  if (event.eventType === "interaction.requested" || event.eventType === "interaction.resolved") return true;
  if (event.eventType !== "chat.updated") return false;
  // The stream falls back to metadata for oversized or older frames.
  return !event.content || Boolean(event.content.content.messages?.some(message =>
    message.parts.some(part => part.type === "routine_receipt")));
}

/** A source view may contain private proposal text. Invalidate the read and all
 * transports together when the source or owner/Computer scope changes.
 * Explicit review pages need read errors even before their first good view.
 * Native Mobile reports read errors for its refresh control while preserving
 * the initial missing-endpoint exception. */
export function useRoutineOrigin({ client, chatId, eligible, revision = 0, identity, requiredReview = false,
  reportReadErrors = false, events }: Scope & { revision?: number }) {
  const scope = useMemo(() => ({ client, chatId, eligible, identity, requiredReview, reportReadErrors, events }),
    [client, chatId, eligible, identity, requiredReview, reportReadErrors, events]);
  // Keep timing only across a temporary eligibility loss, never private data.
  const budget = useRef<ReadBudget | null>(null);
  const current = useRef<Session | null>(null);
  const [stored, setStored] = useState<{ scope: Scope; status: Status } | null>(null);
  const state = stored?.scope === scope ? stored.status : empty;
  useLayoutEffect(() => {
    const previous = budget.current;
    const timing = previous && previous.client === scope.client && previous.chatId === scope.chatId && previous.identity === scope.identity
      ? previous : { client: scope.client, chatId: scope.chatId, identity: scope.identity, nextReadAt: 0, retryAt: 0 };
    budget.current = timing;
    const session: Session = { scope, budget: timing, controller: new AbortController(), status: empty, sequence: 0, reading: false,
      knownSchedule: scope.requiredReview, readRequested: false, retryDelayMs: 0 };
    current.current = session;
    return () => {
      current.current = null;
      session.controller.abort();
      clearTimeout(session.trailingRead);
      clearInterval(session.legacyPoll);
    };
  }, [scope]);
  const update = useCallback((session: Session, patch: Partial<Status>) => {
    if (current.current !== session) return;
    session.status = { ...session.status, ...patch };
    setStored({ scope: session.scope, status: session.status });
  }, []);
  const load = useCallback(async (kind: ReadKind = "poll") => {
    const session = current.current;
    if (!session || session.scope !== scope || !client || !chatId || !eligible) return;
    if (kind !== "reconcile" && (session.reading || session.status.pending)) return;
    const now = Date.now();
    if (now < session.budget.retryAt) {
      if (events && session.legacyPoll === undefined) {
        session.readRequested = true;
        drainRequestedRead(session);
      }
      return;
    }
    if ((kind === "event" || kind === "poll") && now < session.budget.nextReadAt) return;
    const retryWhenTransient = kind === "initial" || kind === "event" || kind === "reconcile" || session.readRequested;
    session.readRequested = false;
    clearTimeout(session.trailingRead);
    session.trailingRead = undefined;
    session.budget.nextReadAt = now + READ_SPACING_MS;
    const sequence = ++session.sequence;
    session.reading = true;
    try {
      const view = events ? await client.get(chatId, session.controller.signal, true)
        : await client.get(chatId, session.controller.signal);
      if (view.sourceChatId !== chatId || [...view.pending, ...(view.history ?? [])].some(item =>
        item.sourceChatId !== chatId || !isRoutineOriginApproval(item.interaction)) ||
        view.history?.some(item => item.interaction.status === "pending")) throw new Error(ROUTINE_ORIGIN_ERROR);
      if (current.current === session && sequence === session.sequence) {
        session.retryDelayMs = 0;
        // Older Gateways do not mirror all approval events. Preserve delivery on
        // mixed versions once the client has successfully negotiated their GET.
        if (events && !view.sourceEvents && session.legacyPoll === undefined) {
          session.legacyPoll = setInterval(() => session.read?.("poll"), READ_SPACING_MS);
        }
        session.knownSchedule ||= Boolean(view.pending.length || view.history?.length || view.deliveries.length || view.deliveryPending || view.hasMore);
        const pin = session.status.uncertain;
        const stillPending = view.pending.some(({ interaction }) =>
          interaction.interactionId === pin?.interactionId && interaction.revision === pin.baseRevision);
        update(session, { view, error: "", uncertain: stillPending ? pin : null });
      }
    } catch (error: unknown) {
      if (!session.controller.signal.aborted && sequence === session.sequence) {
        const status = safeHttpStatus(error);
        const eventDriven = Boolean(events && session.legacyPoll === undefined);
        if (status === 429) {
          session.budget.retryAt = Date.now() + RATE_LIMIT_COOLDOWN_MS;
          if (eventDriven) session.readRequested = true;
        } else if (eventDriven && retryWhenTransient && isTransientReadFailure(error, status)) {
          // Complete capability negotiation or reconcile the event after a temporary failure.
          session.retryDelayMs = Math.min(RATE_LIMIT_COOLDOWN_MS, Math.max(READ_SPACING_MS, 2 * session.retryDelayMs));
          session.budget.nextReadAt = Date.now() + session.retryDelayMs;
          session.readRequested = true;
        }
        // The source endpoint comes online separately on older Computers.
        // A missing endpoint cannot clear an unresolved decision or a prior view.
        if (status === 404 && !session.knownSchedule && !session.status.view && !session.status.uncertain) return;
        console.warn("[routine-origin] Read unavailable", error instanceof Error ? error.name : "UnknownError");
        // Speculative Chat probes stay quiet until scheduling context is known.
        const showError = scope.reportReadErrors || session.knownSchedule || session.status.uncertain;
        update(session, { view: null, error: showError ? ROUTINE_ORIGIN_ERROR : "" });
      }
    } finally {
      if (sequence === session.sequence) {
        session.reading = false;
        drainRequestedRead(session);
      }
    }
  }, [client, chatId, eligible, events, scope, update]);
  useEffect(() => {
    const session = current.current;
    if (!session || session.scope !== scope || !eligible || !client || !chatId) return;
    session.read = (kind) => void load(kind);
    const subscription = events?.subscribe((event) => {
      if (!affectsRoutineOrigin(event, chatId)) return;
      session.readRequested = true;
      drainRequestedRead(session);
    });
    if (!events) session.legacyPoll = setInterval(session.read, READ_SPACING_MS, "poll");
    void load("initial");
    return () => subscription?.dispose();
  }, [load, eligible, client, chatId, events, scope]);
  useEffect(() => { if (!events) void load(); }, [load, revision, events]);

  const resolve = async (interaction: BotInteraction, input: RoutineOriginDecision) => {
    const session = current.current;
    if (!session || session.scope !== scope || !client || !chatId || !eligible) throw new Error(ROUTINE_ORIGIN_ERROR);
    const { view, pending, uncertain } = session.status;
    const exact = { interactionId: interaction.interactionId, baseRevision: input.baseRevision, decision: input.decision };
    if (pending || interaction.revision !== exact.baseRevision ||
        !view?.pending.some(item => item.interaction.interactionId === exact.interactionId &&
          item.interaction.revision === exact.baseRevision) ||
        (uncertain && (uncertain.interactionId !== exact.interactionId ||
          uncertain.baseRevision !== exact.baseRevision || uncertain.decision !== exact.decision))) throw new Error(ROUTINE_ORIGIN_ERROR);
    session.sequence++; // An earlier read must not overwrite the post-decision read.
    session.reading = false;
    update(session, { pending: true });
    try {
      const response = await client.resolve(chatId, exact.interactionId, input, session.controller.signal);
      update(session, { uncertain: null, notice: response.continuationPending
        ? "Your decision was saved. Continuation was not confirmed. Check execution history for current status." : "" });
      await load("reconcile");
      return response;
    } catch (error: unknown) {
      update(session, { view: null, uncertain: exact, notice: "Your decision could not be confirmed. Check execution history before retrying." });
      await load("reconcile");
      throw new Error(ROUTINE_ORIGIN_ERROR, { cause: error });
    } finally {
      update(session, { pending: false });
      drainRequestedRead(session);
    }
  };
  return { ...state, fresh: state.view !== null, resolve, refresh: () => void load("refresh") };
}
export type RoutineOriginState = ReturnType<typeof useRoutineOrigin>;
