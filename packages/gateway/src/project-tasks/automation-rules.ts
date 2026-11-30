/**
 * Registered card automation (spec 2699 principle 1: only explicit automation
 * rules move a card; spec 2730 amendment: the software factory's moves are
 * registered here). A rule names the statuses it moves from, the status it
 * moves to and the actor kinds that may apply it. A move checks the card's
 * status and writes it in one transaction with its activity row, so automation
 * never overrides a person's later move. The activity summary is marked
 * `Automation · …` so the board shows the move as automation.
 */
import { sql, type Selectable } from "kysely";
import { rankBetween, type ActorRef, type TaskStatus } from "@matrix-os/contracts/project-tasks";
import type { ProjectTaskDatabase, ProjectTaskDb } from "./database.js";
import { TASK_STATUS_LABEL, type TaskScope } from "./repository.js";

type TaskRow = Selectable<ProjectTaskDatabase["project_tasks"]>;
type ActorKind = ActorRef extends `${infer Kind}:${string}` ? Kind : never;

export interface TaskAutomationRule {
  /** `<source>.<name>`, for example `factory.start`. */
  readonly id: string;
  readonly label: string;
  readonly actorKinds: readonly ActorKind[];
  readonly from: readonly TaskStatus[];
  readonly to: TaskStatus;
}

const RULE_ID = /^[a-z][a-z0-9_]{0,31}\.[a-z][a-z0-9_]{0,31}$/;
const MAX_RULES = 64;

export class TaskAutomationRules {
  private readonly rules = new Map<string, TaskAutomationRule>();

  register(rule: TaskAutomationRule): TaskAutomationRule {
    if (!RULE_ID.test(rule.id) || rule.from.length === 0 || rule.from.includes(rule.to) || rule.actorKinds.length === 0) {
      throw new Error(`Invalid automation rule ${JSON.stringify(rule.id)}`);
    }
    if (this.rules.has(rule.id)) throw new Error(`Automation rule ${rule.id} is already registered`);
    if (this.rules.size >= MAX_RULES) throw new Error("Too many automation rules");
    this.rules.set(rule.id, rule);
    return rule;
  }

  get(id: string): TaskAutomationRule | undefined {
    return this.rules.get(id);
  }

  list(): TaskAutomationRule[] {
    return [...this.rules.values()];
  }
}

/**
 * Apply `rule` to a card: moves it to the top of `rule.to` when it is in one of
 * `rule.from`, else leaves it (`moved: false`). Null when the card is gone.
 */
export async function applyAutomationMove(
  db: ProjectTaskDb, scope: TaskScope, taskId: string, rule: TaskAutomationRule, actor: ActorRef, now: () => Date = () => new Date(),
): Promise<{ row: TaskRow; moved: boolean } | null> {
  const kind = actor.slice(0, actor.indexOf(":")) as ActorKind;
  if (!rule.actorKinds.includes(kind)) throw new Error(`Automation rule ${rule.id} does not accept this actor`);
  return db.transaction().execute(async (trx) => {
    // Rank choice is serialized per board, the same as person moves.
    await trx.selectFrom("project_board_settings").select("project_id")
      .where("owner_id", "=", scope.ownerId).where("project_id", "=", scope.projectId).forUpdate().executeTakeFirst();
    const current = await trx.selectFrom("project_tasks").selectAll()
      .where("owner_id", "=", scope.ownerId).where("project_id", "=", scope.projectId)
      .where("id", "=", taskId).where("deleted_at", "is", null).forUpdate().executeTakeFirst();
    if (!current) return null;
    const from = current.status as TaskStatus;
    if (!rule.from.includes(from)) return { row: current, moved: false };
    const top = await trx.selectFrom("project_tasks").select("rank")
      .where("owner_id", "=", scope.ownerId).where("project_id", "=", scope.projectId)
      .where("status", "=", rule.to).where("deleted_at", "is", null).where("id", "<>", taskId)
      .orderBy("rank", "asc").limit(1).executeTakeFirst();
    const at = now();
    const row = await trx.updateTable("project_tasks")
      .set({ status: rule.to, rank: rankBetween(null, top?.rank ?? null), updated_at: at, revision: sql<number>`revision + 1` })
      .where("owner_id", "=", scope.ownerId).where("id", "=", taskId).returningAll().executeTakeFirstOrThrow();
    await trx.insertInto("project_task_activity").values({
      owner_id: scope.ownerId, project_id: scope.projectId, task_id: taskId, actor, kind: "moved",
      summary: `Automation · ${TASK_STATUS_LABEL[from]} → ${TASK_STATUS_LABEL[rule.to]}`, created_at: at,
    }).execute();
    return { row, moved: true };
  });
}
