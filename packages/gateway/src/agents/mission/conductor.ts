import { createHash } from "node:crypto";
import { sql, type Kysely, type Transaction } from "kysely";
import { z } from "zod/v4";
import { FundedAiIdentitySchema, type FundedAiIdentity } from "@matrix-os/contracts";
import type { PiInferenceIdentity } from "../../bots/runtime-registry.js";
import type { ReadOrchestratorDriver } from "../../funded-ai/orchestrator-turn.js";
import { AgentsError } from "../errors.js";
import type { MissionDatabase } from "./database.js";

type Tx = Transaction<MissionDatabase>;
const LEASE_MS = 60_000;
const bounded = z.number().int().min(0).max(1_000_000_000);
const reference = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,159}$/);
const Driver = FundedAiIdentitySchema.extend({
  chatId: reference, runId: reference, runtimeHandle: reference, executionGeneration: z.string().regex(/^(0|[1-9][0-9]{0,19})$/),
});
const Action = z.strictObject({
  kind: z.enum(["spawn", "send", "wake", "nudge", "notify"]), target: reference, text: z.string().max(8000).optional(),
  tokens: bounded, costMinor: bounded, parentDepth: z.number().int().nonnegative().optional(),
});
type DriverAction = z.input<typeof Action>;

const ownerLock = (trx: Tx, owner: string) => sql`SELECT pg_advisory_xact_lock(hashtextextended(${"mission:conductor:" + owner},0))`.execute(trx);

function binding(identity: FundedAiIdentity, run: PiInferenceIdentity) {
  if (identity.ownerId !== run.ownerId) throw new AgentsError("forbidden");
  return Driver.parse({ ...identity, chatId: run.chatId, runId: run.runId, runtimeHandle: run.runtimeHandle, executionGeneration: run.executionGeneration });
}

export function createConductor(db: Kysely<MissionDatabase>, now: () => Date = () => new Date()) {
  function active(trx: Kysely<MissionDatabase>, owner: string) {
    return trx.selectFrom("mission_conductor as c").innerJoin("mission_goals as g", join => join.onRef("c.goal_id", "=", "g.id").onRef("c.owner_id", "=", "g.owner_id"))
      .selectAll("c").where("c.owner_id", "=", owner).where("c.paused", "=", false).where("g.archived_at", "is", null)
      .where(eb => eb.or([eb("c.deadline", "is", null), eb("c.deadline", ">", now())]))
      .whereRef("g.revision", "=", "c.plan_revision").where(eb => eb.not(eb.exists(eb.selectFrom("mission_pause_all")
        .select("owner_id").where("owner_id", "=", owner).where("paused", "=", true))));
  }
  const readDriver: ReadOrchestratorDriver = async (identity, run) => {
    const driver = binding(identity, run);
    const row = await active(db, identity.ownerId).where(sql<boolean>`c.driver = ${JSON.stringify(driver)}::jsonb`)
      .where("c.lease_until", ">", now()).executeTakeFirst();
    return row ? { ...driver, goalId: row.goal_id, driverEpoch: row.epoch } : null;
  };
  return {
    readDriver,
    async status(owner: string, goal: string, revision: number) {
      const flags = await sql<{ all_paused: boolean; approved: boolean; paused: boolean; expired: boolean }>`
        SELECT EXISTS(SELECT 1 FROM mission_pause_all WHERE owner_id=${owner} AND paused) AS all_paused,
          c.plan_revision = ${revision} AS approved, c.paused, c.deadline <= ${now()} AS expired
        FROM (SELECT 1) anchor LEFT JOIN mission_conductor c ON c.owner_id=${owner} AND c.goal_id=${goal}
      `.execute(db);
      const flag = flags.rows[0]!;
      const state = !flag.approved ? "awaiting_approval" : flag.paused ? "paused" : flag.expired ? "expired" : "approved";
      return { state, allPaused: flag.all_paused } as const;
    },
    async approve(owner: string, goal: string, revision: number, tokens: number, costMinor: number) {
      if (!bounded.safeParse(tokens).success || !bounded.safeParse(costMinor).success) throw new AgentsError("invalid_request");
      return db.transaction().execute(async trx => {
        await ownerLock(trx, owner);
        const plan = await trx.selectFrom("mission_goals").select(["create_plan", "revision"]).where("owner_id", "=", owner)
          .where("id", "=", goal).where("archived_at", "is", null).forUpdate().executeTakeFirst();
        if (!plan) throw new AgentsError("not_found");
        if (plan.revision !== revision) throw new AgentsError("stale_revision");
        const budget = z.object({ stopAt: z.object({ budgetMinor: bounded.nullable(), maxHours: z.number().int().min(1).max(8).nullable().optional() }) }).safeParse(plan.create_plan);
        if (!budget.success || (budget.data.stopAt.budgetMinor !== null && costMinor > budget.data.stopAt.budgetMinor)) throw new AgentsError("invalid_request");
        const hours = budget.data.stopAt.maxHours;
        const deadline = hours ? new Date(+now() + hours * 3_600_000) : null;
        await sql`INSERT INTO mission_conductor(owner_id,goal_id,plan_revision,token_cap,cost_cap,deadline) VALUES(${owner},${goal},${revision},${tokens},${costMinor},${deadline})
          ON CONFLICT(owner_id,goal_id) DO UPDATE SET plan_revision=excluded.plan_revision,token_cap=excluded.token_cap,cost_cap=excluded.cost_cap,
          deadline=excluded.deadline,paused=false,driver=NULL,lease_until=NULL,epoch=mission_conductor.epoch+1
          WHERE mission_conductor.paused OR (mission_conductor.plan_revision,mission_conductor.token_cap,mission_conductor.cost_cap)
            IS DISTINCT FROM (excluded.plan_revision,excluded.token_cap,excluded.cost_cap)`.execute(trx);
        return { approved: true as const, revision };
      });
    },
    /** Internal trusted launch path. Never expose driver identity or epoch acquisition as an RPC accepting model input. */
    async elect(goal: string, identity: FundedAiIdentity, run: PiInferenceIdentity) {
      const driver = binding(identity, run), owner = identity.ownerId;
      return db.transaction().execute(async trx => {
        await ownerLock(trx, owner);
        const at = now();
        const row = await active(trx, owner).where("goal_id", "=", goal).executeTakeFirst();
        if (!row) throw new AgentsError("conflict");
        const live = row.lease_until !== null && new Date(row.lease_until) > at;
        const same = Driver.safeParse(row.driver);
        if (live && (!same.success || Object.entries(driver).some(([k,v]) => same.data[k as keyof typeof driver] !== v))) return { elected: false, epoch: row.epoch };
        const epoch = live ? row.epoch : row.epoch + 1;
        await trx.updateTable("mission_conductor").set({ driver: JSON.stringify(driver), epoch, lease_until: new Date(at.getTime() + LEASE_MS) })
          .where("owner_id", "=", owner).where("goal_id", "=", goal).where("epoch", "=", row.epoch).executeTakeFirstOrThrow();
        return { elected: true, epoch };
      });
    },
    async pauseAll(owner: string, paused = true) {
      return db.transaction().execute(async trx => {
        await ownerLock(trx, owner);
        await trx.insertInto("mission_pause_all").values({ owner_id: owner, paused })
          .onConflict(c => c.column("owner_id").doUpdateSet({ paused })).execute();
        if (paused) await trx.updateTable("mission_conductor").set({ paused: true, driver: null, lease_until: null, epoch: sql`epoch+1` })
          .where("owner_id", "=", owner).where("paused", "=", false).execute();
        return { paused };
      });
    },
    /** The caller supplies upper bounds from the execution adapter before dispatch. */
    async reserve(goal: string, identity: FundedAiIdentity, run: PiInferenceIdentity, epoch: number, eventId: string, input: DriverAction) {
      const action = Action.parse(input), driver = binding(identity, run), owner = identity.ownerId;
      reference.parse(eventId);
      const digest = createHash("sha256").update(JSON.stringify([action.kind, action.target, action.text ?? ""])).digest("hex");
      return db.transaction().execute(async trx => {
        await ownerLock(trx, owner);
        const at = now();
        const row = await active(trx, owner).where("goal_id", "=", goal).where("epoch", "=", epoch).where("lease_until", ">", at)
          .where(sql<boolean>`driver = ${JSON.stringify(driver)}::jsonb`).executeTakeFirst();
        if (!row) throw new AgentsError("conflict");
        const ledger = trx.selectFrom("mission_driver_actions").where("owner_id", "=", owner).where("goal_id", "=", goal);
        const prior = await ledger.select("digest").where("event_id", "=", eventId).executeTakeFirst();
        if (prior) {
          if (prior.digest !== digest) throw new AgentsError("conflict");
          return "duplicate" as const;
        }
        const { rows: [counts] } = await sql<{ spawns: number; active: number; repeated: number; nudges: number }>`
          SELECT count(*) FILTER(WHERE kind='spawn' AND created_at > ${new Date(+at-60000)})::int AS spawns,
            count(*) FILTER(WHERE kind='spawn' AND finished_at IS NULL)::int AS active,
            count(*) FILTER(WHERE digest=${digest} AND created_at > ${new Date(+at-1800000)})::int AS repeated,
            count(*) FILTER(WHERE kind='nudge' AND target=${action.target} AND created_at > ${new Date(+at-86400000)})::int AS nudges
          FROM mission_driver_actions WHERE owner_id=${owner} AND goal_id=${goal}`.execute(trx);
        const over = action.tokens > row.token_cap-row.tokens_reserved || action.costMinor > row.cost_cap-row.cost_reserved ||
          (action.kind === "spawn" && (action.parentDepth === undefined || action.parentDepth >= 4 || counts!.active >= 12 || counts!.spawns >= 6)) ||
          (action.kind === "send" && counts!.repeated >= 2) || (action.kind === "nudge" && counts!.nudges >= 3);
        if (over) {
          await trx.updateTable("mission_conductor").set({ paused: true, driver: null, lease_until: null, epoch: epoch+1 })
            .where("owner_id", "=", owner).where("goal_id", "=", goal).execute();
          return "paused" as const;
        }
        await trx.insertInto("mission_driver_actions").values({ owner_id: owner, goal_id: goal, event_id: eventId,
          kind: action.kind, target: action.target, digest, created_at: at, finished_at: null }).execute();
        await trx.updateTable("mission_conductor").set({ tokens_reserved: sql`tokens_reserved+${action.tokens}`, cost_reserved: sql`cost_reserved+${action.costMinor}` })
          .where("owner_id", "=", owner).where("goal_id", "=", goal).where("epoch", "=", epoch).executeTakeFirstOrThrow();
        return "admitted" as const;
      });
    },
  };
}

export async function migrateConductor(trx: Tx) {
  await sql`CREATE TABLE mission_conductor (
    owner_id text NOT NULL, goal_id text NOT NULL, plan_revision integer NOT NULL, epoch integer NOT NULL DEFAULT 0,
    paused boolean NOT NULL DEFAULT false, driver jsonb, lease_until timestamptz, token_cap integer NOT NULL, cost_cap integer NOT NULL,
    tokens_reserved integer NOT NULL DEFAULT 0, cost_reserved integer NOT NULL DEFAULT 0, PRIMARY KEY(owner_id,goal_id),
    FOREIGN KEY(owner_id,goal_id) REFERENCES mission_goals(owner_id,id))`.execute(trx);
  await sql`CREATE UNIQUE INDEX mission_one_goal_per_driver ON mission_conductor(owner_id,driver) WHERE driver IS NOT NULL`.execute(trx);
  await sql`CREATE TABLE mission_pause_all(owner_id text PRIMARY KEY, paused boolean NOT NULL)`.execute(trx);
  await sql`CREATE TABLE mission_driver_actions(owner_id text NOT NULL,goal_id text NOT NULL,event_id text NOT NULL,
    kind text NOT NULL,target text NOT NULL,digest text NOT NULL,created_at timestamptz NOT NULL,finished_at timestamptz,
    PRIMARY KEY(owner_id,goal_id,event_id), FOREIGN KEY(owner_id,goal_id) REFERENCES mission_conductor(owner_id,goal_id))`.execute(trx);
}
