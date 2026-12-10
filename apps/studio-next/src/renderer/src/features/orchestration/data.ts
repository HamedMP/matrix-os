import type { MatrixClient } from "@matrix-os/client";
import type { GoalDetail, GoalSummary } from "@matrix-os/contracts/agents-mission";
import { useEffect } from "react";
import { create } from "zustand";
import { placements, workerTask, type MixHarness } from "@/features/agents/board-model";
import { useClient } from "@/platform/client";
import { fixtureActive } from "@/platform/launch";
import { notify } from "@/platform/notifications";
import { useComputersStore } from "@/platform/use-computers";
import { FIXTURE_DETAILS } from "./fixtures";
import { orFallback } from "@/platform/json";

/**
 * Goals the Matrix orchestrator drives (section 94), from the main computer's Board
 * (`agents.goals.list/get`). Goals live on the owner's main computer; workers run anywhere.
 * One feed for the window, refreshed every 15 s while a surface watches.
 */

const POLL_MS = 15_000;
const TIMEOUT_MS = 8_000;
const MAX_DETAILS = 24;
const MAX_PROGRAMS = 8;

export interface GoalEntry { summary: GoalSummary; programName: string; detail: GoalDetail | null; started: boolean }

interface GoalsState {
  goals: GoalEntry[];
  status: "loading" | "ready" | "error";
  starting: string[];
}

const FIXTURE = fixtureActive("figma");

export const useGoals = create<GoalsState>(() => (FIXTURE
  ? { goals: FIXTURE_DETAILS.map((detail) => ({ summary: detail.goal, programName: "Studio v2 launch", detail, started: detail.orchestration?.state !== "awaiting_approval" })), status: "ready", starting: [] }
  : { goals: [], status: "loading", starting: [] }));

async function load(client: MatrixClient): Promise<void> {
  const main = client.computer("primary");
  const signal = () => AbortSignal.timeout(TIMEOUT_MS);
  try {
    const first = await main.agents.goals.list({}, { signal: signal() });
    const programs = first.programs.slice(0, MAX_PROGRAMS);
    const lists = await Promise.all(programs.map((program) => (program.id === first.program?.id
      ? Promise.resolve(first)
      : main.agents.goals.list({ programId: program.id }, { signal: signal() }).catch((error: unknown) => {
        console.warn("[orchestration] program goals unavailable", error instanceof Error ? error.name : "UnknownError");
        return null;
      }))));
    const summaries = lists.flatMap((list, index) => (list ? list.goals.map((summary) => ({ summary, programName: programs[index]!.name })) : []));
    const details = await Promise.all(summaries.slice(0, MAX_DETAILS).map(({ summary }) => main.agents.goals.get({ goalId: summary.id }, { signal: signal() }).catch((error: unknown) => {
      console.warn("[orchestration] goal detail unavailable", error instanceof Error ? error.name : "UnknownError");
      return null;
    })));
    const labelled = await goalsWithWorkers(client);
    useGoals.setState({
      status: "ready",
      goals: summaries.map((entry, index) => {
        const detail = details[index] ?? null;
        const started = labelled.has(entry.summary.id) || (detail?.children.length ?? 0) > 0 || (detail?.orchestration ? detail.orchestration.state !== "awaiting_approval" : true);
        return { ...entry, detail, started };
      }),
    });
  } catch (error: unknown) {
    console.warn("[orchestration] goals unavailable", error instanceof Error ? error.name : "UnknownError");
    useGoals.setState((state) => ({ status: state.goals.length ? "ready" : "error" }));
  }
}

/** Goal ids that already have workers on some computer (nodes labelled `goal=<id>`). */
async function goalsWithWorkers(client: MatrixClient): Promise<Set<string>> {
  const slots = useComputersStore.getState().computers.filter((computer) => computer.kind !== "this-mac" && computer.health !== "offline").map((computer) => computer.slot);
  const results = await Promise.all((slots.length ? slots : ["primary"]).map((slot) => client.computer(slot).agents.nodes.list({}, { signal: AbortSignal.timeout(TIMEOUT_MS) }).catch(orFallback("orchestration workers", { nodes: [] }))));
  const ids = new Set<string>();
  for (const result of results) for (const node of result.nodes) if (node.labels.goal && !node.archived) ids.add(node.labels.goal);
  return ids;
}

let watchers = 0;
let timer: ReturnType<typeof setInterval> | null = null;

export function refreshGoals(client: MatrixClient): void {
  if (!FIXTURE) void load(client);
}

export function useGoalsFeed(): void {
  const client = useClient();
  useEffect(() => {
    if (FIXTURE) return undefined;
    watchers += 1;
    if (watchers === 1) {
      void load(client);
      timer = setInterval(() => { if (document.visibilityState !== "hidden") void load(client); }, POLL_MS);
    }
    return () => {
      watchers -= 1;
      if (watchers === 0 && timer) { clearInterval(timer); timer = null; }
    };
  }, [client]);
}

/**
 * Approve and start: one worker per planned agent, placed round-robin on the plan's computers (the
 * Board's own placement), idempotent per goal and index. The gateway has no goal-approve operation
 * yet, so the approval itself is not recorded server-side (gap: `agents.goals.approve`).
 */
export async function approveAndStart(client: MatrixClient, entry: GoalEntry): Promise<void> {
  const detail = entry.detail;
  const plan = detail?.plan;
  if (!detail || !plan || useGoals.getState().starting.includes(detail.goal.id)) return;
  if (FIXTURE) { notify({ tone: "info", title: "Design fixture", body: "Approve runs on a real session." }); return; }
  const goalId = detail.goal.id;
  useGoals.setState((state) => ({ starting: [...state.starting, goalId] }));
  try {
    const computers = useComputersStore.getState().computers;
    const slotOf = (computerId: string) => computers.find((computer) => computer.slot === computerId)?.slot ?? "primary";
    const mix = plan.agentMix.filter((item): item is { harness: MixHarness; count: number } => (item.harness as string) !== "shell");
    const base = { title: detail.goal.title, computerIds: [] as string[], agentMix: [] as Array<{ harness: MixHarness; count: number }>, ...(plan.specPath ? { specPath: plan.specPath } : {}) };
    const placed = placements(goalId, { ...base, computerIds: plan.computerIds.map(slotOf), agentMix: mix });
    const results = await Promise.allSettled(placed.map((placement, index) => client.computer(placement.computer).agents.spawn({
      target: "tab", harness: placement.harness, name: placement.name, labels: placement.labels, task: workerTask(base, index, placed.length),
      background: true, lifetime: "outlive", keep: true, pinSide: false, clientRequestId: `goal_${goalId.replaceAll("-", "").slice(0, 40)}_${index}`,
    })));
    const failed = results.filter((result) => result.status === "rejected").length;
    notify(failed
      ? { tone: "error", title: `${placed.length - failed} of ${placed.length} agents started`, body: "Some computers didn't answer. Approve again to retry the rest." }
      : { tone: "success", title: `${placed.length} agents started`, body: detail.goal.title });
  } finally {
    useGoals.setState((state) => ({ starting: state.starting.filter((id) => id !== goalId) }));
    refreshGoals(client);
  }
}
