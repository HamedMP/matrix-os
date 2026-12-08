import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import { TEAM_STALE_AFTER_MS, type TeamRosterPage } from "@matrix-os/contracts";
import { TeamClientError, type TeamClient, type TeamClientErrorKind } from "./team-client.js";
import {
  applyRosterPage,
  deriveTeamPageView,
  initialTeamRosterState,
  membershipEventIsNewer,
  pageChangesEpoch,
  TEAM_SKELETON_DELAY_MS,
  type TeamPageView,
  type TeamRosterState,
} from "./team-roster-model.js";

export interface OrgMembershipEventSource {
  /**
   * Calls back on `org.membership.changed` for any organization. Returns an unsubscribe.
   * swarm-stub: WS-2 platform stream `client.subscribe(name, { after })`; renderers may pass a
   * focus/poll source until that stream lands.
   */
  subscribe(listener: (event: { organizationId: string; membershipEpoch: number }) => void): () => void;
}

type Action =
  | { type: "start"; scope: string; now: number }
  | { type: "page"; scope: string; page: TeamRosterPage; mode: "replace" | "append" }
  | { type: "failed"; scope: string; error: TeamClientErrorKind };

/** The roster is keyed by organization: stale data is only ever reused for a refresh of the same org. */
interface ScopedRoster {
  scope: string;
  roster: TeamRosterState;
}

function reduceRoster(state: TeamRosterState, action: Action): TeamRosterState {
  if (action.type === "start") return state.status === "ready" ? state : initialTeamRosterState(action.now);
  if (action.type === "page") return applyRosterPage(state, action.page, action.mode);
  // A temporary failure keeps the last roster (shown as stale); losing access clears it.
  const accessLost = action.error === "not_found" || action.error === "forbidden" || action.error === "unauthenticated";
  return state.status === "ready" && !accessLost ? state : { status: "failed", error: action.error };
}

function reduce(state: ScopedRoster, action: Action): ScopedRoster {
  if (action.type === "start" && action.scope !== state.scope) return { scope: action.scope, roster: initialTeamRosterState(action.now) };
  if (action.scope !== state.scope) return state; // a response for an org we have left
  return { scope: state.scope, roster: reduceRoster(state.roster, action) };
}

function errorKind(error: unknown): TeamClientErrorKind {
  return error instanceof TeamClientError ? error.kind : "failed";
}

export interface TeamRosterController {
  view: TeamPageView;
  state: TeamRosterState;
  retry(): void;
  loadMore(): void;
}

export function useTeamRoster(options: {
  client: TeamClient;
  organizationId: string;
  events?: OrgMembershipEventSource;
  now?: () => number;
}): TeamRosterController {
  const now = options.now ?? Date.now;
  const [scoped, dispatch] = useReducer(reduce, undefined, () => ({ scope: options.organizationId, roster: initialTeamRosterState(now()) }));
  // Until the load for a newly selected org starts, show it as loading, never the previous org's roster.
  const state = scoped.scope === options.organizationId ? scoped.roster : initialTeamRosterState(now());
  const [tick, setTick] = useState(0);
  const stateRef = useRef(state);
  useEffect(() => {
    stateRef.current = state;
  }, [state]);
  const generation = useRef(0);
  const restart = useRef<() => void>(() => undefined);

  const load = useCallback((mode: "replace" | "append", cursor?: string) => {
    const request = ++generation.current;
    const scope = options.organizationId;
    dispatch({ type: "start", scope, now: now() });
    options.client.members.list({ organizationId: scope, ...(cursor ? { cursor } : {}) })
      .then((page) => {
        if (request !== generation.current) return;
        // The membership changed between pages: start again from the first page instead of mixing epochs.
        if (mode === "append" && pageChangesEpoch(stateRef.current, page)) restart.current();
        else dispatch({ type: "page", scope, page, mode });
      })
      .catch((error: unknown) => {
        if (request === generation.current) dispatch({ type: "failed", scope, error: errorKind(error) });
      });
  }, [now, options.client, options.organizationId]);
  useEffect(() => {
    restart.current = () => load("replace");
  }, [load]);

  // react-doctor-disable-next-line react-doctor/no-fetch-in-effect -- the roster is an account-scoped platform read with no server-rendered consumer; stale responses are discarded by generation.
  useEffect(() => {
    load("replace");
    return () => {
      generation.current += 1;
    };
  }, [load]);

  useEffect(() => {
    if (!options.events) return;
    return options.events.subscribe((event) => {
      if (membershipEventIsNewer(stateRef.current, event)) load("replace");
    });
  }, [load, options.events]);

  // Re-render once the skeleton delay passes, so a fast load never flashes a skeleton.
  useEffect(() => {
    if (state.status !== "loading") return;
    const timer = setTimeout(() => setTick((value) => value + 1), TEAM_SKELETON_DELAY_MS);
    return () => clearTimeout(timer);
  }, [state.status]);

  // A ready roster turns stale two minutes after it was observed, even with no new data.
  const staleAt = state.status === "ready" ? Date.parse(state.observedAt) + TEAM_STALE_AFTER_MS : null;
  useEffect(() => {
    if (staleAt === null || Number.isNaN(staleAt)) return;
    const wait = staleAt - Date.now();
    if (wait <= 0) return;
    const timer = setTimeout(() => setTick((value) => value + 1), wait + 50);
    return () => clearTimeout(timer);
  }, [staleAt]);

  void tick;
  return {
    view: deriveTeamPageView(state, now()),
    state,
    retry: () => restart.current(),
    loadMore: () => {
      const current = stateRef.current;
      if (current.status === "ready" && current.nextCursor) load("append", current.nextCursor);
    },
  };
}
