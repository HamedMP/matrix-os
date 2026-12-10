import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import { TEAM_STALE_AFTER_MS, type TeamRosterPage } from "@matrix-os/contracts";
import { TeamClientError, type TeamClient, type TeamClientErrorKind } from "./team-client.js";
import {
  applyRosterPage,
  deriveTeamPageView,
  initialTeamRosterState,
  membershipEventIsNewer,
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
  | { type: "start"; now: number }
  | { type: "page"; page: TeamRosterPage; mode: "replace" | "append" }
  | { type: "failed"; error: TeamClientErrorKind };

function reduce(state: TeamRosterState, action: Action): TeamRosterState {
  if (action.type === "start") return state.status === "ready" ? state : initialTeamRosterState(action.now);
  if (action.type === "page") return applyRosterPage(state, action.page, action.mode);
  // A temporary failure keeps the last roster (shown as stale); losing access clears it.
  const accessLost = action.error === "not_found" || action.error === "forbidden" || action.error === "unauthenticated";
  return state.status === "ready" && !accessLost ? state : { status: "failed", error: action.error };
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
  const [state, dispatch] = useReducer(reduce, undefined, () => initialTeamRosterState(now()));
  // The clock the view derives from lives in state: React Compiler memoizes `deriveTeamPageView(state, now())`
  // on its inputs, so a bare re-render (the old tick counter) never re-read the time in the Next build.
  const [clock, setClock] = useState(now);
  const stateRef = useRef(state);
  useEffect(() => {
    stateRef.current = state;
  }, [state]);
  const generation = useRef(0);

  const load = useCallback((mode: "replace" | "append", cursor?: string) => {
    const request = ++generation.current;
    dispatch({ type: "start", now: now() });
    options.client.members.list({ organizationId: options.organizationId, ...(cursor ? { cursor } : {}) })
      .then((page) => {
        if (request === generation.current) dispatch({ type: "page", page, mode });
      })
      .catch((error: unknown) => {
        if (request === generation.current) dispatch({ type: "failed", error: errorKind(error) });
      });
  }, [now, options.client, options.organizationId]);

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
    const timer = setTimeout(() => setClock(now()), TEAM_SKELETON_DELAY_MS);
    return () => clearTimeout(timer);
  }, [now, state.status]);

  // A ready roster turns stale two minutes after it was observed, even with no new data.
  const staleAt = state.status === "ready" ? Date.parse(state.observedAt) + TEAM_STALE_AFTER_MS : null;
  useEffect(() => {
    if (staleAt === null || Number.isNaN(staleAt)) return;
    // Already past (an old observation, or the clock predates this response): refresh the clock right away.
    const wait = Math.max(0, staleAt - now() + 50);
    const timer = setTimeout(() => setClock(now()), wait);
    return () => clearTimeout(timer);
  }, [now, staleAt]);

  return {
    view: deriveTeamPageView(state, clock),
    state,
    retry: () => load("replace"),
    loadMore: () => {
      const current = stateRef.current;
      if (current.status === "ready" && current.nextCursor) load("append", current.nextCursor);
    },
  };
}
