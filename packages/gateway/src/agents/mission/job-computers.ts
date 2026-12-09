import { randomUUID } from "node:crypto";
import { sql, type Kysely, type Selectable } from "kysely";
import type { GoalArchive, JobComputer, JobComputerQuote } from "@matrix-os/contracts/agents-mission";
import { WorkComputerAllocationSchema, WorkComputerPriceSchema, type WorkComputerProvisioner } from "@matrix-os/contracts/work-computers";
import { workComputerTarget } from "../../work-computers/provider.js";
import { AgentsError } from "../errors.js";
import type { MissionDatabase, MissionJobComputersTable } from "./database.js";
import type { JobComputerPricer } from "./board-service.js";

type Job = Selectable<MissionJobComputersTable>;
const view = (row: Job): JobComputer => ({ id: row.id, goalId: row.goal_id, label: row.label,
  state: row.state as JobComputer["state"], archiveExpiresAt: row.archive_expires_at?.toISOString() ?? null });

export function createJobComputerService(db: Kysely<MissionDatabase>, now: () => Date,
  provider?: WorkComputerProvisioner | null, pricer?: JobComputerPricer | null) {
  async function expire(ownerId: string) {
    // A development VM has no external process. The persisted allocation receipt survives its logical shutdown.
    await db.transaction().execute(async trx => {
      await trx.updateTable("mission_job_computers").set({ state: "destroyed" }).where("owner_id", "=", ownerId)
        .where("state", "=", "running").where("shutdown_at", "<=", now())
        .where(sql<boolean>`allocation ->> 'provider' = 'development'`).execute();
      await trx.updateTable("mission_job_computers").set({ allocation: null }).where("owner_id", "=", ownerId)
        .where("state", "=", "destroyed").where("archive_expires_at", "<=", now())
        .where(sql<boolean>`allocation ->> 'provider' = 'development'`).execute();
    });
  }
  return {
    expire,
    async archive(ownerId: string, goalId: string): Promise<GoalArchive | null> {
      await expire(ownerId);
      const row = await db.selectFrom("mission_job_computers").selectAll().where("owner_id", "=", ownerId)
        .where("goal_id", "=", goalId).where("state", "=", "destroyed")
        .where(sql<boolean>`allocation ->> 'provider' = 'development'`)
        .where(eb => eb.or([eb("archive_expires_at", "is", null), eb("archive_expires_at", ">", now())]))
        .orderBy("created_at", "desc").limit(1).executeTakeFirst();
      if (!row?.shutdown_at || !row.allocation) return null;
      const receipt = WorkComputerAllocationSchema.parse(row.allocation);
      const price = WorkComputerPriceSchema.parse(row.approved_terms);
      return { allocationOnly: true, jobComputerId: row.id, jobLabel: row.label, destroyedAt: row.shutdown_at.toISOString(), costMinor: 0,
        budgetMinor: price.capMinor, outcome: "Development computer expired. Allocation receipt saved.", verified: true,
        keptUntil: row.archive_expires_at?.toISOString() ?? null,
        items: [{ kind: "logs", label: `Allocation receipt · ${receipt.runtimeSlot}`, size: price.size }], resumeComputer: null };
    },
    async quote(ownerId: string, input: { goalId: string; jobLabel: string }) {
      const quoteId = `quote-${randomUUID()}`;
      const expiresAt = new Date(+now() + 15 * 60_000);
      const terms = provider ? await provider.price(workComputerTarget("job", ownerId, quoteId), "owner") : null;
      if (!terms && !pricer) throw new AgentsError("unavailable");
      const quote: JobComputerQuote = { ...(terms ? {
        ...input, size: terms.size, region: terms.region, budgetCapMinor: terms.capMinor,
        autoShutdown: `After ${Math.ceil((terms.durationSeconds ?? 0) / 60)} minutes`, estimateMinor: terms.estimateMinor,
        budgetLeftMinor: terms.capMinor, retention: [{ what: "Allocation receipt", kept: true, where: "Goal archive", howLong: "30 days" }],
        saveYourself: "files outside the job", ...(terms.provider === "development" ? { development: true } : {}),
      } : await pricer!.quote(ownerId, input)), quoteId, expiresAt: expiresAt.toISOString() };
      await db.insertInto("mission_job_quotes").values({ id: quoteId, owner_id: ownerId, goal_id: input.goalId, quote: JSON.stringify(quote),
        terms: terms ? JSON.stringify(terms) : null, expires_at: expiresAt, created_at: now() }).execute();
      return quote;
    },
    async create(ownerId: string, input: { quoteId: string; clientRequestId: string }): Promise<JobComputer> {
      const job = await db.transaction().execute(async trx => {
        const quote = await trx.selectFrom("mission_job_quotes").selectAll().where("owner_id", "=", ownerId)
          .where("id", "=", input.quoteId).forUpdate().executeTakeFirst();
        if (!quote) throw new AgentsError("not_found");
        const prior = await trx.selectFrom("mission_job_computers").selectAll().where("owner_id", "=", ownerId)
          .where("quote_id", "=", quote.id).orderBy("created_at").limit(1).executeTakeFirst();
        if (prior) return prior;
        if (+new Date(quote.expires_at) <= +now()) throw new AgentsError("conflict");
        const priced = quote.quote as JobComputerQuote;
        if (priced.estimateMinor > priced.budgetCapMinor || priced.budgetCapMinor > priced.budgetLeftMinor) throw new AgentsError("conflict");
        const inserted = await trx.insertInto("mission_job_computers").values({
          id: `job-${quote.id.slice(6)}`, owner_id: ownerId, goal_id: quote.goal_id, quote_id: quote.id, client_request_id: input.clientRequestId,
          label: `job · ${priced.jobLabel}`.slice(0,64), state: "requested", archive_expires_at: null,
          approved_terms: quote.terms ? JSON.stringify(quote.terms) : null, resume: "null", created_at: now(),
        }).onConflict(oc => oc.doNothing()).returningAll().executeTakeFirst();
        if (inserted) return inserted;
        const existing = await trx.selectFrom("mission_job_computers").selectAll()
          .where("owner_id", "=", ownerId).where("quote_id", "=", quote.id).executeTakeFirst();
        if (!existing) throw new AgentsError("conflict");
        return existing;
      });
      if (!job.approved_terms || job.state !== "requested") return view(job);
      if (!provider) throw new AgentsError("unavailable");
      return db.transaction().execute(async trx => {
        const row = await trx.selectFrom("mission_job_computers").selectAll().where("owner_id", "=", ownerId).where("id", "=", job.id).forUpdate().executeTakeFirstOrThrow();
        if (row.state !== "requested") return view(row);
        const price = WorkComputerPriceSchema.parse(row.approved_terms);
        if (!price.durationSeconds || price.period !== "job") throw new AgentsError("conflict");
        const result = await provider.allocate(workComputerTarget("job", ownerId, row.quote_id), price);
        const shutdownAt = new Date(+now() + price.durationSeconds * 1000);
        const updated = await trx.updateTable("mission_job_computers").set({ state: result.status, allocation: JSON.stringify(result),
          shutdown_at: shutdownAt, archive_expires_at: new Date(+shutdownAt + 30 * 86_400_000) })
          .where("owner_id", "=", ownerId).where("id", "=", job.id).returningAll().executeTakeFirstOrThrow();
        return view(updated);
      });
    },
  };
}
