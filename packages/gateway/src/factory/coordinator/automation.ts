/**
 * Card status automation (spec 2730 "Card status and the run"). The rules are
 * evaluated against the card as it is now, so they are restart-safe:
 *
 * | Card                                                  | Run action                         |
 * | ----------------------------------------------------- | ---------------------------------- |
 * | deleted, archived, `canceled`, or factory unassigned   | cancel the active stage; keep PR   |
 * | `done` without a merge                                 | end `closed_by_person`             |
 * | back to `in_progress` while the run waits at the gate  | rework with the newest comments    |
 *
 * The factory's own moves (start → In progress, gate → In review, rework →
 * In progress, merge → Done) are made by the engine and the ship poller with
 * the `factory:<id>` actor, as 2699 automation rules registered below.
 */
import { parseFactoryAssignee } from "@matrix-os/contracts/factory";
import type { TaskAutomationRule, TaskAutomationRules } from "../../project-tasks/automation-rules.js";
import type { RunRow } from "../store/repository.js";
import type { CoordinatorContext } from "./context.js";
import type { FactoryEngine } from "./engine.js";
import { isFactoryEmployee } from "./claims.js";
import { cancelActiveStage, finishRun, isActiveRun, loadDefinition, moveCard } from "./run-ops.js";
import type { FactoryCard, FactoryMoveRule } from "./types.js";

/** The factory's card moves; none moves a card out of `done` or `canceled` (a person's move wins). */
export const FACTORY_AUTOMATION_RULES: Readonly<Record<FactoryMoveRule, TaskAutomationRule>> = {
  start: { id: "factory.start", label: "Factory started work", actorKinds: ["factory"], from: ["backlog", "todo"], to: "in_progress" },
  ship_gate: { id: "factory.ship_gate", label: "Factory is ready to merge", actorKinds: ["factory"], from: ["backlog", "todo", "in_progress"], to: "in_review" },
  rework: { id: "factory.rework", label: "Factory is reworking", actorKinds: ["factory"], from: ["in_review"], to: "in_progress" },
  merged: { id: "factory.merged", label: "Factory change merged", actorKinds: ["factory"], from: ["backlog", "todo", "in_progress", "in_review"], to: "done" },
};

/** Register the factory's moves with the board's automation rules (idempotent). */
export function registerFactoryAutomationRules(rules: TaskAutomationRules): TaskAutomationRules {
  for (const rule of Object.values(FACTORY_AUTOMATION_RULES)) if (!rules.get(rule.id)) rules.register(rule);
  return rules;
}

export type CardDecision =
  | { action: "none" }
  | { action: "cancel"; reason: "card_removed" | "card_canceled" | "unassigned" }
  | { action: "closed_by_person" }
  | { action: "rework" };

/**
 * What a card's current state means for its active run (pure; `atShipGate` from the engine).
 * `factoryEmployees` are the employees holding a role the run's factory uses (as in claims);
 * an employee assignee outside that set means the card was handed to someone else.
 */
export function decideCardChange(
  run: Pick<RunRow, "factory_id" | "status">, card: FactoryCard | null, atShipGate: boolean, factoryEmployees?: ReadonlySet<string>,
): CardDecision {
  if (!card || card.archived) return { action: "cancel", reason: "card_removed" };
  if (card.status === "canceled") return { action: "cancel", reason: "card_canceled" };
  const assignee = parseFactoryAssignee(card.assignee);
  const ours = (assignee?.kind === "employee" && (!factoryEmployees || factoryEmployees.has(assignee.employeeId)))
    || (assignee?.kind === "factory" && assignee.factoryId === run.factory_id);
  if (!ours) return { action: "cancel", reason: "unassigned" };
  if (card.status === "done") return { action: "closed_by_person" };
  if (card.status === "in_progress" && atShipGate) return { action: "rework" };
  return { action: "none" };
}

export function createCardAutomation(ctx: CoordinatorContext, engine: FactoryEngine, ship?: { pollRun(run: RunRow): Promise<boolean> }) {
  /** The employee assignee when it holds a factory role (checked directly); unknown when the definition is unavailable. */
  async function employeesOf(run: RunRow, card: FactoryCard | null): Promise<ReadonlySet<string> | undefined> {
    const assignee = parseFactoryAssignee(card?.assignee);
    if (assignee?.kind !== "employee") return undefined;
    const def = await loadDefinition(ctx, run);
    if (!def) return undefined;
    return new Set((await isFactoryEmployee(ctx, def, assignee.employeeId)) ? [assignee.employeeId] : []);
  }

  /** Apply the rules to one active run; returns the decision taken. */
  async function reconcileRun(run: RunRow): Promise<CardDecision> {
    if (!isActiveRun(run)) return { action: "none" };
    const card = await ctx.board.getCard(run.task_id);
    const decision = decideCardChange(run, card, await engine.atShipGate(run), await employeesOf(run, card));
    switch (decision.action) {
      case "cancel":
        await cancelActiveStage(ctx, run, "cancelled");
        await finishRun(ctx, run.id, {
          status: "cancelled", outcome: "cancelled", failureCode: null,
          message: decision.reason === "unassigned" ? "The card was unassigned from the factory; the run stopped. The branch and PR are kept."
            : "The card was cancelled or removed; the run stopped. The branch and PR are kept.",
        });
        break;
      case "closed_by_person": {
        // Our merge move or board PR automation may mark the card Done before the run ends: check the PR first (retry if unread).
        if (run.pr_number && ship) {
          if (!(await ship.pollRun(run))) return { action: "none" };
          const current = await ctx.store.getRun(run.id);
          if (!current || !isActiveRun(current)) return { action: "none" };
        }
        await cancelActiveStage(ctx, run, "cancelled");
        await finishRun(ctx, run.id, { status: "done", outcome: "closed_by_person", message: "The card was closed by a person; the run ended." });
        break;
      }
      case "rework": {
        // The factory's own move to In review failed or was interrupted: retry it instead of reworking finished work.
        if (!(await engine.shipGateCardMoved(run.id))) {
          if (await moveCard(ctx, run, "ship_gate")) await ctx.store.appendRunEvent(run.id, { type: "ship.card_moved", data: {} });
          break;
        }
        const comments = await ctx.board.recentComments(run.task_id, 10);
        await engine.rework(run.id, {
          reason: "card_moved",
          messages: comments.map((comment) => ({ authorName: comment.author, body: comment.body, channel: "board" as const })),
        });
        break;
      }
      default:
        break;
    }
    return decision;
  }

  return { reconcileRun };
}
