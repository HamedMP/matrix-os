import type { MatrixClient } from "@matrix-os/client";
import { useEffect } from "react";
import { create } from "zustand";
import type { Tab } from "@/platform/feature";
import { useClient } from "@/platform/client";
import { fixtureActive } from "@/platform/launch";
import { readPersisted, writePersisted } from "@/platform/persist";
import { useComputers } from "@/platform/use-computers";
import { selectActiveTab, useWorkspace } from "@/platform/workspace";
import { useTerminals } from "@/features/terminals/store";
import type { TerminalFacts } from "@/features/terminals/model";
import { GatewayError, listRepos } from "./api";
import { FIXTURE_REPO } from "./fixture";
import type { RepoRef } from "./types";

/**
 * Which repo the Changes views show: a project picked while this tab is active, else the active tab's
 * project (a Source control tab, a chat in a project, a terminal in a project workspace), else the one
 * picked last, else the first project.
 */
const REFRESH_MS = 60_000;
const PICK_KEY = "source-control.pick.v1";

export interface RepoPick { computer: string; slug: string; tabId: string | null }

interface ReposState {
  byComputer: Record<string, RepoRef[]>;
  loadedAt: Record<string, number>;
  failed: Record<string, boolean>;
  pick: RepoPick | null;
  choose(repo: RepoRef): void;
}

function readPick(): RepoPick | null {
  const saved = readPersisted(PICK_KEY);
  if (!saved || typeof saved !== "object") return null;
  const { computer, slug } = saved as { computer?: unknown; slug?: unknown };
  return typeof computer === "string" && typeof slug === "string" ? { computer, slug, tabId: null } : null;
}

export const useRepos = create<ReposState>((set) => ({
  byComputer: {},
  loadedAt: {},
  failed: {},
  pick: readPick(),
  choose(repo) {
    writePersisted(PICK_KEY, { computer: repo.computer, slug: repo.slug });
    set({ pick: { computer: repo.computer, slug: repo.slug, tabId: useWorkspace.getState().activeTabId } });
  },
}));

const inflight = new Map<string, Promise<void>>();

export function refreshRepos(client: MatrixClient, computer: string, force = false): Promise<void> {
  const state = useRepos.getState();
  if (!force && Date.now() - (state.loadedAt[computer] ?? 0) < REFRESH_MS) return Promise.resolve();
  const running = inflight.get(computer);
  if (running) return running;
  const work = listRepos(client, computer)
    .then((repos) => {
      const current = useRepos.getState();
      useRepos.setState({ byComputer: { ...current.byComputer, [computer]: repos }, loadedAt: { ...current.loadedAt, [computer]: Date.now() }, failed: { ...current.failed, [computer]: false } });
    }, (error: unknown) => {
      console.warn("[source-control] projects unavailable", error instanceof GatewayError ? error.kind : "unknown");
      const current = useRepos.getState();
      useRepos.setState({ loadedAt: { ...current.loadedAt, [computer]: Date.now() }, failed: { ...current.failed, [computer]: true } });
    })
    .finally(() => inflight.delete(computer));
  inflight.set(computer, work);
  return work;
}

export interface RepoHint { computer: string; id?: string; slug?: string }

/** The project the active tab belongs to, if any. */
export function tabProject(tab: Tab | null, facts: Readonly<Record<string, TerminalFacts>>): RepoHint | null {
  if (!tab || !tab.computer) return null;
  if (tab.kind === "source-control" && typeof tab.params.slug === "string") return { computer: tab.computer, slug: tab.params.slug };
  if (typeof tab.params.projectId === "string") return { computer: tab.computer, id: tab.params.projectId };
  if (tab.kind === "terminal" && typeof tab.params.workspaceId === "string" && typeof tab.params.tabId === "string") {
    const fact = facts[`${tab.computer}|${tab.params.workspaceId}:${tab.params.tabId}`];
    if (fact?.projectId) return { computer: tab.computer, id: fact.projectId };
  }
  return null;
}

export function resolveRepo(
  hint: RepoHint | null,
  byComputer: Readonly<Record<string, RepoRef[]>>,
  pick: RepoPick | null,
  computers: readonly string[],
  activeTabId: string | null,
): RepoRef | null {
  const find = (computer: string, match: (repo: RepoRef) => boolean) => byComputer[computer]?.find(match) ?? null;
  const picked = pick ? find(pick.computer, (repo) => repo.slug === pick.slug) : null;
  if (picked && pick?.tabId !== null && pick?.tabId === activeTabId) return picked;
  if (hint) {
    const match = find(hint.computer, (repo) => (hint.slug ? repo.slug === hint.slug : repo.id === hint.id));
    if (match) return match;
  }
  if (picked) return picked;
  for (const computer of computers) {
    const first = byComputer[computer]?.[0];
    if (first) return first;
  }
  return null;
}

const encodeHint = (hint: RepoHint | null) => (hint ? `${hint.computer}\n${hint.id ?? ""}\n${hint.slug ?? ""}` : "");
const decodeHint = (value: string): RepoHint | null => {
  if (!value) return null;
  const [computer = "", id = "", slug = ""] = value.split("\n");
  return { computer, ...(id ? { id } : {}), ...(slug ? { slug } : {}) };
};

/** The repo for the Changes panel and status item, plus every known repo for the picker. */
export function useActiveRepo(): { repo: RepoRef | null; repos: RepoRef[]; loading: boolean } {
  const client = useClient();
  const { computers } = useComputers();
  const figma = fixtureActive("figma");
  const tab = useWorkspace(selectActiveTab);
  // Only the active tab's project id, so terminal output elsewhere doesn't re-render the panel.
  const hint = useTerminals((state) => encodeHint(tabProject(tab, state.facts)));
  const byComputer = useRepos((state) => state.byComputer);
  const loadedAt = useRepos((state) => state.loadedAt);
  const pick = useRepos((state) => state.pick);
  const slotKey = computers.map((computer) => computer.slot).filter((slot) => slot !== "this-mac").join(",");

  useEffect(() => {
    if (figma) return;
    const targets = slotKey ? slotKey.split(",") : ["primary"];
    for (const slot of targets) void refreshRepos(client, slot);
    const timer = setInterval(() => { for (const slot of targets) void refreshRepos(client, slot); }, REFRESH_MS);
    return () => clearInterval(timer);
  }, [client, figma, slotKey]);

  if (figma) return { repo: FIXTURE_REPO, repos: [FIXTURE_REPO], loading: false };
  const targets = slotKey ? slotKey.split(",") : ["primary"];
  const repo = resolveRepo(decodeHint(hint), byComputer, pick, targets, tab?.id ?? null);
  const repos = targets.flatMap((slot) => byComputer[slot] ?? []);
  return { repo, repos, loading: targets.some((slot) => loadedAt[slot] === undefined) };
}
