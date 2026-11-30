/**
 * Claims (spec 2730 "Always listening"): only the coordinator claims; a claim
 * is one transaction guarded by the card's revision, and the one-active-run
 * index makes the same card (board, Linear delegation and sync arriving at
 * once) start exactly one run. Eligible cards are assigned to the factory or
 * one of its employees, in `backlog` or `todo`, ordered by priority then age,
 * while `maxActiveRuns` and free employees allow.
 */
import {
  FactoryError, parseFactoryAssignee,
  type FactoryDefinition, type RunSource,
} from "@matrix-os/contracts/factory";
import type { RunRow } from "../store/repository.js";
import type { CoordinatorContext } from "./context.js";
import type { FactoryEngine } from "./engine.js";
import type { FactoryCard, FactoryClaimResult } from "./types.js";

const PRIORITY_ORDER: Record<string, number> = { urgent: 0, high: 1, normal: 2, low: 3, none: 4 };
const CLAIMABLE = new Set(["backlog", "todo"]);

export function orderCards(cards: readonly FactoryCard[]): FactoryCard[] {
  return [...cards].sort((a, b) => (PRIORITY_ORDER[a.priority] ?? 5) - (PRIORITY_ORDER[b.priority] ?? 5)
    || a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id));
}

/** Role ids a factory's stages use (stage roles, fix roles). */
export function factoryRoles(def: FactoryDefinition): Set<string> {
  const roles = new Set<string>();
  for (const stage of def.stages) {
    if (stage.role) roles.add(stage.role);
    if (stage.fixRole) roles.add(stage.fixRole);
  }
  return roles;
}

/** Employees (ids) whose roles a factory uses: their actors on the board count as the factory. */
export async function factoryEmployeeIds(ctx: Pick<CoordinatorContext, "store">, def: FactoryDefinition): Promise<string[]> {
  const roles = factoryRoles(def);
  const employees = await ctx.store.listEmployees();
  const pins = await ctx.store.listEmployeeRoles(employees.map((employee) => employee.id));
  return employees.filter((employee) => pins.some((pin) => pin.employee_id === employee.id && roles.has(pin.role_id))).map((employee) => employee.id);
}

/** Whether one employee holds a role the factory uses (a direct check: the employee list is capped). */
export async function isFactoryEmployee(ctx: Pick<CoordinatorContext, "store">, def: FactoryDefinition, employeeId: string): Promise<boolean> {
  const employee = await ctx.store.getEmployee(employeeId);
  if (!employee || employee.retired_at) return false;
  const roles = factoryRoles(def);
  return (await ctx.store.listEmployeeRoles([employeeId])).some((pin) => roles.has(pin.role_id));
}

export interface ServedFactoryRef {
  id: string;
  version: number;
  definition: FactoryDefinition;
}

export function createFactoryClaims(ctx: CoordinatorContext, engine: FactoryEngine) {
  async function servedFactories(): Promise<ServedFactoryRef[]> {
    const out: ServedFactoryRef[] = [];
    for (const summary of await ctx.registry.listFactories()) {
      if (summary.version === null) continue;
      const served = await ctx.registry.getFactory(summary.id);
      if (served) out.push({ id: served.id, version: served.version, definition: served.definition });
    }
    return out;
  }

  const employeeIdsFor = (def: FactoryDefinition) => factoryEmployeeIds(ctx, def);

  /** Free employees able to take the factory's first stage. */
  async function freeFirstStageEmployees(def: FactoryDefinition): Promise<number> {
    const first = def.stages[0];
    const roleId = first?.role;
    if (!roleId) return Number.POSITIVE_INFINITY;
    let free = 0;
    for (const employee of await ctx.store.employeesWithRole(roleId)) {
      if (employee.status !== "ready" && employee.status !== "busy") continue;
      if (!(await ctx.store.activeStageRunForEmployee(employee.id))) free += 1;
    }
    return free;
  }

  /** Which served factory a card belongs to, and the employee it pins (if assigned to one). */
  async function factoryForCard(card: FactoryCard, factories: readonly ServedFactoryRef[]): Promise<{ factory: ServedFactoryRef; pinned: string | null } | null> {
    const assignee = parseFactoryAssignee(card.assignee);
    if (!assignee) return null;
    for (const factory of factories) {
      const project = await ctx.board.resolveProject(factory.definition.project);
      if (!project || project.projectId !== card.projectId) continue;
      if (assignee.kind === "factory" && assignee.factoryId === factory.id) return { factory, pinned: null };
      if (assignee.kind === "employee" && (await isFactoryEmployee(ctx, factory.definition, assignee.employeeId))) {
        return { factory, pinned: assignee.employeeId };
      }
    }
    return null;
  }

  async function claimOne(card: FactoryCard, factory: ServedFactoryRef, pinned: string | null, source: RunSource): Promise<FactoryClaimResult> {
    let run: RunRow;
    try {
      run = await ctx.store.claimRun({
        ownerId: ctx.ownerId, taskId: card.id, cardRevision: card.revision, runId: ctx.newId("run"), projectId: card.projectId,
        taskKey: card.key, title: card.title, factoryId: factory.id, factoryVersion: factory.version, source, pinnedEmployeeId: pinned,
      });
    } catch (error) {
      if (error instanceof FactoryError) {
        if (error.code === "run_already_active") {
          const active = await ctx.store.findActiveRunForTask(card.id);
          if (active) return { ok: false, code: "run_already_active", run: active };
        }
        if (error.code === "revision_conflict" || error.code === "card_not_eligible" || error.code === "not_found") return { ok: false, code: error.code };
      }
      throw error;
    }
    try {
      await ctx.threads.openRunThread(run, card);
    } catch (error) {
      ctx.log("run thread not opened", error);
    }
    await engine.startRun(run);
    return { ok: true, run: (await ctx.store.getRun(run.id)) ?? run };
  }

  // Claims are serialized in this process; the database guards make concurrent processes safe too.
  let chain: Promise<unknown> = Promise.resolve();
  function serialized<T>(fn: () => Promise<T>): Promise<T> {
    const next = chain.then(fn, fn);
    chain = next.then(() => undefined, () => undefined);
    return next;
  }

  /**
   * Claim one card now (intake: Linear delegation, Slack mention, Control
   * Tower, a board event). A card that already has an active run returns it.
   */
  function claimCard(taskId: string, source: RunSource): Promise<FactoryClaimResult> {
    return serialized(async () => {
      const active = await ctx.store.findActiveRunForTask(taskId);
      if (active) return { ok: false, code: "run_already_active", run: active };
      const card = await ctx.board.getCard(taskId);
      if (!card) return { ok: false, code: "not_found" };
      if (card.archived || !CLAIMABLE.has(card.status)) return { ok: false, code: "card_not_eligible" };
      const target = await factoryForCard(card, await servedFactories());
      if (!target) return { ok: false, code: "card_not_eligible" };
      if (await ctx.store.countActiveRuns(target.factory.id) >= target.factory.definition.concurrency.maxActiveRuns) {
        return { ok: false, code: "max_active_runs" };
      }
      return claimOne(card, target.factory, target.pinned, source);
    });
  }

  /** The reconcile tick's claim pass over every factory with a board, Linear or Slack trigger. */
  function claimEligible(): Promise<RunRow[]> {
    return serialized(async () => {
      const started: RunRow[] = [];
      for (const factory of await servedFactories()) {
        const def = factory.definition;
        // A Linear-only or Slack-only factory still claims its assigned cards here: intake refused at capacity starts once a run ends.
        const source = (["board", "linear", "slack"] as const).find((kind) => def.triggers.some((trigger) => trigger.kind === kind));
        if (!source) continue;
        const project = await ctx.board.resolveProject(def.project);
        if (!project) continue;
        const employeeIds = await employeeIdsFor(def);
        const assignees = [`factory:${factory.id}`, ...employeeIds.map((id) => `employee:${id}`)];
        const cards = (await ctx.board.listAssignedCards(project.projectId, assignees))
          .filter((card) => !card.archived && CLAIMABLE.has(card.status));
        if (cards.length === 0) continue;
        let capacity = def.concurrency.maxActiveRuns - await ctx.store.countActiveRuns(factory.id);
        const queuedRuns = (await ctx.store.listActiveRuns(factory.id)).filter((run) => run.status === "queued").length;
        capacity = Math.min(capacity, (await freeFirstStageEmployees(def)) - queuedRuns);
        for (const card of orderCards(cards)) {
          if (capacity <= 0) break;
          if (await ctx.store.findActiveRunForTask(card.id)) continue;
          const pinned = parseFactoryAssignee(card.assignee);
          const result = await claimOne(card, factory, pinned?.kind === "employee" ? pinned.employeeId : null, source);
          if (result.ok) {
            started.push(result.run);
            capacity -= 1;
          }
        }
      }
      return started;
    });
  }

  return { claimCard, claimEligible, servedFactories };
}

export type FactoryClaims = ReturnType<typeof createFactoryClaims>;
