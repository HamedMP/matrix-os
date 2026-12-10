import { GoalDetailSchema, type FleetAccount, type GoalSummary, type ProgramSummary } from "@matrix-os/contracts/agents-mission";
import { z } from "zod/v4";
import { isMatrixClientError } from "@matrix-os/client";
import { useCallback, useEffect, useState } from "react";
import { currentBearer, useClient } from "@/platform/client";
import { useComputers } from "@/platform/use-computers";
import { agentsFixture } from "./data";
import { FIXTURE_ACCOUNTS, FIXTURE_FLEET, FIXTURE_GOALS, FIXTURE_PROGRAM } from "./board-fixtures";
import type { MixHarness } from "./board-model";
import { jsonOrNull } from "@/platform/json";

const POLL_MS = 20_000;
const TIMEOUT_MS = 10_000;

/** One computer tile in the Board's fleet strip (85.1): health from that computer's own fleet report. */
export interface FleetTile {
  slot: string;
  /** The computer's own id in mission control (its handle); null when it never answered. */
  computerId: string | null;
  name: string;
  state: "ok" | "busy" | "saturated" | "offline";
  line: string;
  queued: number;
}

/**
 * The id a goal plan names a computer by: its mission-control id, or its runtime slot when several computers
 * report the same id (one owner's computers can share a handle). Null when the computer never answered.
 */
export function planIdOf(tile: FleetTile, fleet: readonly FleetTile[]): string | null {
  if (!tile.computerId) return null;
  const shared = fleet.filter((other) => other.computerId === tile.computerId);
  return shared.length > 1 && shared[0]!.slot !== tile.slot ? tile.slot : tile.computerId;
}

export interface BoardData {
  status: "loading" | "ready" | "error";
  programs: ProgramSummary[];
  program: ProgramSummary | null;
  goals: GoalSummary[];
  fleet: FleetTile[];
  accounts: FleetAccount[];
  observedAt: string | null;
  reload(): Promise<void>;
}

const pct = (value: number | null) => (value === null ? "—" : `${Math.round(value)}%`);

/** The Board: goals from the host computer, and every owned computer's health read from itself. */
export function useBoard(programId: string | null): BoardData {
  const client = useClient();
  const { computers } = useComputers();
  const fixture = agentsFixture() === "figma";
  const [state, setState] = useState<Omit<BoardData, "reload">>(() => (fixture
    ? { status: "ready", programs: [FIXTURE_PROGRAM], program: FIXTURE_PROGRAM, goals: FIXTURE_GOALS, fleet: FIXTURE_FLEET, accounts: FIXTURE_ACCOUNTS, observedAt: new Date(Date.now() - 120_000).toISOString() }
    : { status: "loading", programs: [], program: null, goals: [], fleet: [], accounts: [], observedAt: null }));
  const slots = computers.map((computer) => computer.slot).join(",");

  const reload = useCallback(async () => {
    if (fixture) return;
    const targets = computers.length ? computers : [{ slot: "primary", label: "Main computer" }];
    const [goals, fleets] = await Promise.all([
      client.agents.goals.list({ ...(programId ? { programId } : {}), limit: 50 }, { signal: AbortSignal.timeout(TIMEOUT_MS) }).catch((error: unknown) => {
        console.warn("[agents] board goals unavailable", error instanceof Error ? error.name : "UnknownError");
        return null;
      }),
      Promise.all(targets.map(async (computer) => {
        try {
          const snapshot = await client.computer(computer.slot).agents.fleet.get({}, { signal: AbortSignal.timeout(TIMEOUT_MS) });
          const self = snapshot.computers[0];
          const tile: FleetTile = self
            ? { slot: computer.slot, computerId: self.computerId, name: computer.label, state: self.state, line: self.state === "offline" ? "Offline" : `CPU ${pct(self.cpuPct)} · RAM ${pct(self.ramPct)}`, queued: self.queuedCount }
            : { slot: computer.slot, computerId: null, name: computer.label, state: "ok", line: "Load unknown", queued: 0 };
          return { tile, snapshot };
        } catch (error: unknown) {
          console.warn("[agents] fleet unavailable on a computer", error instanceof Error ? error.name : "UnknownError");
          return { tile: { slot: computer.slot, computerId: null, name: computer.label, state: "offline" as const, line: "Unreachable", queued: 0 }, snapshot: null };
        }
      })),
    ]);
    const primary = fleets.find((entry) => entry.tile.slot === "primary")?.snapshot ?? fleets.find((entry) => entry.snapshot)?.snapshot ?? null;
    setState({
      status: goals ? "ready" : "error",
      programs: goals?.programs ?? [],
      program: goals?.program ?? null,
      goals: goals?.goals ?? [],
      fleet: fleets.map((entry) => entry.tile),
      accounts: primary?.accounts ?? [],
      observedAt: primary?.observedAt ?? null,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `slots` stands for the computer list.
  }, [client, fixture, programId, slots]);

  useEffect(() => {
    void reload();
    if (fixture) return;
    const timer = setInterval(() => void reload(), POLL_MS);
    return () => clearInterval(timer);
  }, [reload, fixture]);

  return { ...state, reload };
}

export interface GoalCreateInput {
  title: string;
  programId?: string;
  specPath?: string;
  specComputerId?: string;
  repo?: string;
  computerIds: string[];
  agentMix: Array<{ harness: MixHarness; count: number }>;
  needsYouRouting: "inbox" | "inbox_phone" | "parent";
  stopAt: { budgetMinor: number | null; maxHours: number | null };
}

export class GoalCreateError extends Error {
  constructor(readonly code: string) { super(code); }
}

/**
 * `agents.goals.create` (gateway operation; not yet in this branch's contracts, so it is called by
 * name over `POST /api/v1/<operation>`). Idempotent on clientRequestId.
 */
export async function createGoal(input: GoalCreateInput, clientRequestId: string): Promise<GoalSummary> {
  const response = await fetch("/api/v1/agents.goals.create", {
    method: "POST",
    headers: { authorization: `Bearer ${await currentBearer()}`, "content-type": "application/json" },
    body: JSON.stringify({ ...input, clientRequestId }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const body = (await jsonOrNull(response, "agents")) as { ok?: boolean; result?: GoalSummary; error?: { code?: string } } | null;
  if (!response.ok || !body?.ok || !body.result) throw new GoalCreateError(body?.error?.code ?? (response.status === 404 ? "not_found" : "unavailable"));
  return body.result;
}

/** The create plan a goal was filed with (gateway `BoardGoalPlanSchema`), read leniently: only what the plan card shows. */
const GoalPlanSchema = z.object({
  computerIds: z.array(z.string().max(128)).max(16),
  agentMix: z.array(z.object({ harness: z.string().max(32), count: z.number().int().min(1).max(16) })).max(6),
  needsYouRouting: z.enum(["inbox", "inbox_phone", "parent"]),
  stopAt: z.object({ budgetMinor: z.number().int().nullable(), maxHours: z.number().int().nullable() }),
  specPath: z.string().max(512).optional(),
});
export type GoalPlanView = z.infer<typeof GoalPlanSchema>;
const GoalDetailWithPlanSchema = GoalDetailSchema.extend({
  plan: GoalPlanSchema.optional().catch(undefined),
  orchestration: z.object({ state: z.enum(["awaiting_approval", "approved", "paused", "expired"]), allPaused: z.boolean() }).optional().catch(undefined),
});
export type GoalDetailView = z.infer<typeof GoalDetailWithPlanSchema>;

/** `agents.goals.get` with the create plan (newer gateways add `plan`, which this branch's strict schema refuses). */
export async function getGoal(goalId: string, signal?: AbortSignal): Promise<GoalDetailView> {
  const response = await fetch("/api/v1/agents.goals.get", {
    method: "POST",
    headers: { authorization: `Bearer ${await currentBearer()}`, "content-type": "application/json" },
    body: JSON.stringify({ goalId }),
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]) : AbortSignal.timeout(TIMEOUT_MS),
  });
  const body = (await jsonOrNull(response, "agents")) as { ok?: boolean; result?: unknown; error?: { code?: string } } | null;
  if (!response.ok || !body?.ok) throw new GoalCreateError(body?.error?.code ?? "unavailable");
  const parsed = GoalDetailWithPlanSchema.safeParse(body.result);
  if (!parsed.success) throw new GoalCreateError("unavailable");
  return parsed.data;
}

export function goalCreateMessage(error: unknown): string {
  const code = error instanceof GoalCreateError ? error.code : isMatrixClientError(error) ? error.code : "unavailable";
  if (code === "not_found") return "This computer can't create goals yet. Update it and try again.";
  if (code === "invalid_request") return "Check the goal's fields and try again.";
  if (code === "conflict") return "A different goal was already created from this form.";
  return "Couldn't create the goal. Try again.";
}
