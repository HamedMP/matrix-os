import { safeHttpStatus } from "../chat-agents/safe-http-status.js";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { BotInteraction, RoutineChatOriginView } from "@matrix-os/contracts";
import {
  isRoutineOriginApproval, ROUTINE_ORIGIN_ERROR, type RoutineOriginClient, type RoutineOriginDecision,
} from "./routine-origin-client.js";

type Scope = { client?: RoutineOriginClient | null; chatId?: string | null; eligible: boolean; identity?: unknown; requiredReview?: boolean };
type ExactDecision = { interactionId: string; baseRevision: number; decision: RoutineOriginDecision["decision"] };
type Status = {
  view: RoutineChatOriginView | null; pending: boolean; error: string; notice: string; uncertain: ExactDecision | null;
};
const empty: Status = { view: null, pending: false, error: "", notice: "", uncertain: null };
const POLL_INTERVAL_MS = 5_000;
// The Gateway read quota has a one-minute window. Even explicit refresh must
// wait for that window after 429 rather than repeatedly consuming the quota.
const RATE_LIMIT_COOLDOWN_MS = 60_000;
type ReadBudget = Pick<Scope, "client" | "chatId" | "identity"> & { nextReadAt: number; retryAt: number };
type Session = { scope: Scope; budget: ReadBudget; controller: AbortController; status: Status; sequence: number; reading: boolean; knownSchedule: boolean };

/** A source view may contain private proposal text. Invalidate the read and all
 * transports together when the source or owner/Computer scope changes.
 * Explicit review pages report read errors even before their first good view;
 * ordinary Chat's speculative probe does not establish schedule context. */
export function useRoutineOrigin({ client, chatId, eligible, revision = 0, identity, requiredReview = false }: Scope & { revision?: number }) {
  const scope = useMemo(() => ({ client, chatId, eligible, identity, requiredReview }), [client, chatId, eligible, identity, requiredReview]);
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
    const session = { scope, budget: timing, controller: new AbortController(), status: empty, sequence: 0, reading: false,
      knownSchedule: scope.requiredReview };
    current.current = session;
    return () => { current.current = null; session.controller.abort(); };
  }, [scope]);
  const update = useCallback((session: Session, patch: Partial<Status>) => {
    if (current.current !== session) return;
    session.status = { ...session.status, ...patch };
    setStored({ scope: session.scope, status: session.status });
  }, []);
  const load = useCallback(async (kind: "poll" | "refresh" | "reconcile" = "poll") => {
    const session = current.current;
    if (!session || session.scope !== scope || !client || !chatId || !eligible) return;
    if (kind !== "reconcile" && (session.reading || session.status.pending)) return;
    // Chat bot/interaction events can arrive with every streamed update. They
    // invalidate the view; they must not turn a five-second poll into a stream.
    const now = Date.now();
    if (now < session.budget.retryAt || (kind === "poll" && now < session.budget.nextReadAt)) return;
    session.budget.nextReadAt = now + POLL_INTERVAL_MS;
    const sequence = ++session.sequence;
    session.reading = true;
    try {
      const view = await client.get(chatId, session.controller.signal);
      if (view.sourceChatId !== chatId || [...view.pending, ...(view.history ?? [])].some(item =>
        item.sourceChatId !== chatId || !isRoutineOriginApproval(item.interaction)) ||
        view.history?.some(item => item.interaction.status === "pending")) throw new Error(ROUTINE_ORIGIN_ERROR);
      if (sequence === session.sequence) {
        session.knownSchedule ||= Boolean(view.pending.length || view.history?.length || view.deliveries.length || view.deliveryPending || view.hasMore);
        const pin = session.status.uncertain;
        const stillPending = view.pending.some(({ interaction }) =>
          interaction.interactionId === pin?.interactionId && interaction.revision === pin.baseRevision);
        update(session, { view, error: "", uncertain: stillPending ? pin : null });
      }
    } catch (error: unknown) {
      if (!session.controller.signal.aborted && sequence === session.sequence) {
        if (safeHttpStatus(error) === 429) session.budget.retryAt = Date.now() + RATE_LIMIT_COOLDOWN_MS;
        // The source endpoint comes online separately on older Computers.
        // A missing endpoint cannot clear an unresolved decision or a prior view.
        if (safeHttpStatus(error) === 404 && !session.knownSchedule && !session.status.view && !session.status.uncertain) return;
        console.warn("[routine-origin] Read unavailable", error instanceof Error ? error.name : "UnknownError");
        // Every private Chat probes this endpoint, including Chats with no
        // schedules. Probe failure alone must not add scheduling UI to them.
        update(session, { view: null, error: session.knownSchedule || session.status.uncertain ? ROUTINE_ORIGIN_ERROR : "" });
      }
    } finally {
      if (sequence === session.sequence) session.reading = false;
    }
  }, [client, chatId, eligible, scope, update]);
  useEffect(() => {
    if (!eligible || !client || !chatId) return;
    void load("refresh");
    const timer = setInterval(() => void load(), POLL_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [load, eligible, client, chatId]);
  useEffect(() => { void load(); }, [load, revision]);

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
    session.sequence++; // An earlier poll must not overwrite the post-decision read.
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
    }
  };
  return { ...state, fresh: state.view !== null, resolve, refresh: () => void load("refresh") };
}
export type RoutineOriginState = ReturnType<typeof useRoutineOrigin>;
