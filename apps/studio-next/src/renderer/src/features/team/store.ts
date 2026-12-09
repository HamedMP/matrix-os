import type { MatrixClient } from "@matrix-os/client";
import { useEffect } from "react";
import { create } from "zustand";
import { currentBearer, useClient } from "@/platform/client";
import { fixtureActive } from "@/platform/launch";
import { createTeamApi, TeamApiError, teamErrorCopy, type TeamApi } from "./api";
import { FIGMA_TEAM } from "./fixtures";
import { defaultGroups, EMPTY_TEAM, employeesFromRabbits, peopleFromRoster, type TeamGroup, type TeamView } from "./model";

const REFRESH_MS = 60_000;

let api: TeamApi | null = null;
export function teamApi(): TeamApi {
  api ??= createTeamApi({ fetch: (...args) => globalThis.fetch(...args), bearer: currentBearer });
  return api;
}

interface TeamState {
  view: TeamView;
  status: "loading" | "ready";
  /** Safe one-line copy when part of the team could not load; null when everything loaded. */
  problem: string | null;
  load(client: MatrixClient): Promise<void>;
}

let inflight: Promise<void> | null = null;

async function loadView(client: MatrixClient): Promise<{ view: TeamView; problem: string | null }> {
  const problems: unknown[] = [];
  const [orgResult, rabbitResult] = await Promise.allSettled([
    teamApi().organizations(),
    client.rabbits.list({ employee: true, limit: 100 }),
  ]);
  const employees = rabbitResult.status === "fulfilled" ? employeesFromRabbits(rabbitResult.value.rabbits) : [];
  if (rabbitResult.status === "rejected") problems.push(rabbitResult.reason);

  let view: TeamView = { ...EMPTY_TEAM, employees };
  if (orgResult.status === "fulfilled") {
    const org = orgResult.value.organizations[0];
    if (org) {
      const [roster, groups] = await Promise.allSettled([teamApi().roster(org.organizationId), teamApi().groups(org.organizationId)]);
      const people = roster.status === "fulfilled" ? peopleFromRoster(roster.value) : [];
      if (roster.status === "rejected") problems.push(roster.reason);
      const named = new Map([...people.map((person) => [person.id, person.name] as const)]);
      const orgGroups: TeamGroup[] = groups.status === "fulfilled"
        ? groups.value.groups.map((group) => ({
          id: group.groupId,
          name: group.name,
          members: group.memberActorIds.flatMap((id) => {
            const person = people.find((candidate) => candidate.id === id);
            return person ? [{ id, name: named.get(id) ?? id, kind: "person" as const, meta: person.title }] : [];
          }),
        }))
        : [];
      view = { ...view, org: { id: org.organizationId, name: org.name, role: org.role }, people };
      view = { ...view, groups: orgGroups.length ? orgGroups : defaultGroups(view) };
    } else {
      view = { ...view, groups: defaultGroups(view) };
    }
  } else if (!(orgResult.reason instanceof TeamApiError && orgResult.reason.code === "signed_out")) {
    problems.push(orgResult.reason);
    view = { ...view, groups: defaultGroups(view) };
  } else {
    // Platform identity is not available for this sign-in (dev door, self-hosted): personal team only.
    console.warn("[team] organizations need a platform sign-in; showing your own team");
    view = { ...view, groups: defaultGroups(view) };
  }
  return { view, problem: problems.length ? teamErrorCopy(problems[0]) : null };
}

export const useTeamStore = create<TeamState>((set) => ({
  view: fixtureActive("figma") ? FIGMA_TEAM : EMPTY_TEAM,
  status: fixtureActive("figma") ? "ready" : "loading",
  problem: null,
  load(client) {
    if (fixtureActive("figma")) return Promise.resolve();
    inflight ??= loadView(client)
      .then((result) => set({ view: result.view, problem: result.problem, status: "ready" }))
      .catch((error: unknown) => {
        console.error("[team] load failed", error instanceof Error ? error.name : "UnknownError");
        set({ problem: teamErrorCopy(error), status: "ready" });
      })
      .finally(() => { inflight = null; });
    return inflight;
  },
}));

/** The Team view, loaded on first use and refreshed every minute while a Team screen is mounted. */
export function useTeam(): TeamState & { reload(): Promise<void> } {
  const client = useClient();
  const state = useTeamStore();
  useEffect(() => {
    void useTeamStore.getState().load(client);
    const timer = setInterval(() => void useTeamStore.getState().load(client), REFRESH_MS);
    return () => clearInterval(timer);
  }, [client]);
  return { ...state, reload: () => useTeamStore.getState().load(client) };
}
