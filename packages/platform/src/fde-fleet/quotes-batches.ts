/**
 * Quote and provisioning batch (spec 2789 R-43, R-44, §11; layer D3).
 *
 * - A quote is computed on the server from the billing catalog and the template's AI
 *   budget, stored with a SHA-256 digest of every priced input, and expires after 10 min.
 * - A batch needs a live quote with the same digest and an unchanged template revision; a
 *   changed price or template invalidates it ("Price changed · Review"). The idempotency key
 *   is unique per org, so a retried Provision creates one batch.
 * - Batch and items are written in one transaction. Creating machines is the provisioning
 *   worker's job (`FleetProvisioner`); without one the batch stays `queued` and says so.
 */
import { createHash, randomUUID } from "node:crypto";
import {
  FLEET_QUOTE_TTL_MS,
  MATRIX_HOSTED_BILLING_PLANS,
  MATRIX_HOSTED_BILLING_REGIONS,
  type FleetBatch,
  type FleetQuote,
  type FleetQuoteInput,
} from "@matrix-os/contracts";
import { sql, type Kysely } from "kysely";
import { TeamOrgError } from "../team/http.js";
import type { FdeFleetDatabase } from "./database.js";
import type { FleetTemplates } from "./templates.js";

/** swarm-stub: provisioning worker over `customer-vps-provisioning-jobs` (D3 worker, not wired tonight). */
export interface FleetProvisioner {
  readonly available: boolean;
}

export const MAX_ACTIVE_BATCHES_PER_ORG = 3;

/** About 10 computers in flight per batch, ~2.5 minutes per wave (24 computers ≈ 6 minutes). */
export function provisioningEtaMinutes(count: number): number {
  return Math.max(2, Math.round(count / 4));
}

function digestOf(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

export class FleetQuotesAndBatches {
  private readonly now: () => Date;
  constructor(private readonly deps: {
    db: Kysely<FdeFleetDatabase>;
    templates: FleetTemplates;
    provisioner?: FleetProvisioner;
    /**
     * WS-15 review R4: where money is committed, the paying org's billing account must be active now,
     * whatever the quote or an earlier payer check said. Throws fixed copy ("Add a card for <org> first").
     */
    requirePayerReady?(organizationId: string): Promise<void>;
    now?: () => Date;
  }) {
    this.now = deps.now ?? (() => new Date());
  }

  async quote(input: FleetQuoteInput & { organizationId: string; organizationName: string; actorId: string }): Promise<FleetQuote> {
    const template = await this.deps.templates.get(input.templateId);
    if (!template) throw new TeamOrgError("invalid", "Template not found");
    const plan = MATRIX_HOSTED_BILLING_PLANS.find((entry) => entry.slug === input.plan);
    const region = MATRIX_HOSTED_BILLING_REGIONS.find((entry) => entry.slug === input.region);
    if (!plan || !region) throw new TeamOrgError("invalid", "Invalid request");
    // A quote for zero computers cannot exist: the schema floor is 3.
    const computeMonthlyUsd = plan.monthlyUsd * input.count;
    const aiEstimateMonthlyUsd = template.body.policies.aiBudgetPerPersonUsd * input.count;
    const lines = { computeMonthlyUsd, aiEstimateMonthlyUsd, setupUsd: 0, totalMonthlyUsd: computeMonthlyUsd + aiEstimateMonthlyUsd };
    const payerLabel = `Paid by ${input.organizationName}`;
    const priced = {
      organizationId: input.organizationId, templateId: template.templateId, templateRevision: template.revision,
      count: input.count, plan: plan.slug, region: region.slug, assignees: input.assignees, lines, payerLabel,
    };
    const digest = digestOf(priced);
    const quoteId = randomUUID();
    const expiresAt = new Date(this.now().getTime() + FLEET_QUOTE_TTL_MS);
    await this.deps.db.insertInto("fleet_quotes").values({
      quote_id: quoteId, organization_id: input.organizationId, digest, body: JSON.stringify(priced), created_by: input.actorId, expires_at: expiresAt,
    }).execute();
    return {
      quoteId, digest, expiresAt: expiresAt.toISOString(), count: input.count, plan: plan.slug, planLabel: plan.label,
      region: region.slug, regionLabel: region.label, lines, payerLabel, etaMinutes: provisioningEtaMinutes(input.count),
    };
  }

  async createBatch(input: { organizationId: string; quoteId: string; digest: string; idempotencyKey: string; actorId: string }): Promise<FleetBatch> {
    const existing = await this.batchByKey(input.organizationId, input.idempotencyKey);
    if (existing) return existing;
    const quote = await this.deps.db.selectFrom("fleet_quotes").selectAll()
      .where("quote_id", "=", input.quoteId).where("organization_id", "=", input.organizationId).executeTakeFirst();
    if (!quote || quote.digest !== input.digest || quote.expires_at.getTime() <= this.now().getTime()) {
      throw new TeamOrgError("conflict", "Price changed · Review");
    }
    const priced = (typeof quote.body === "string" ? JSON.parse(quote.body) : quote.body) as {
      templateId: string; templateRevision: number; count: number; assignees: Array<{ actorId?: string; email?: string }>;
    };
    const template = await this.deps.templates.get(priced.templateId);
    if (!template || template.revision !== priced.templateRevision) throw new TeamOrgError("conflict", "Price changed · Review");
    if (this.deps.requirePayerReady) await this.deps.requirePayerReady(input.organizationId);
    await this.deps.db.transaction().execute(async (trx) => {
      await sql`SELECT pg_advisory_xact_lock(hashtext(${`fleet-batches:${input.organizationId}`}))`.execute(trx);
      const active = await trx.selectFrom("fleet_batches").select((eb) => eb.fn.countAll<string>().as("count"))
        .where("organization_id", "=", input.organizationId).where("state", "in", ["queued", "running"]).executeTakeFirstOrThrow();
      const batchId = randomUUID();
      const inserted = await trx.insertInto("fleet_batches").values({
        batch_id: batchId, organization_id: input.organizationId, template_id: priced.templateId, template_revision: priced.templateRevision,
        quote_digest: quote.digest, state: "queued", total: priced.count, idempotency_key: input.idempotencyKey, created_by: input.actorId, created_at: this.now(),
      }).onConflict((conflict) => conflict.columns(["organization_id", "idempotency_key"]).doNothing()).returning("batch_id").executeTakeFirst();
      if (!inserted) return;
      if (Number(active.count) >= MAX_ACTIVE_BATCHES_PER_ORG) throw new TeamOrgError("limit", "Three batches are already running");
      await trx.insertInto("fleet_batch_items").values(Array.from({ length: priced.count }, (_, ordinal) => ({
        batch_id: batchId, ordinal,
        assigned_actor_id: priced.assignees[ordinal]?.actorId ?? null,
        assigned_email: priced.assignees[ordinal]?.email ?? null,
        machine_id: null, state: "queued" as const, updated_at: this.now(),
      }))).execute();
      // The quote is spent: a second Provision with a new key needs a new quote.
      await trx.deleteFrom("fleet_quotes").where("quote_id", "=", input.quoteId).execute();
    });
    const batch = await this.batchByKey(input.organizationId, input.idempotencyKey);
    if (!batch) throw new TeamOrgError("unavailable", "Provisioning unavailable");
    return batch;
  }

  async batch(organizationId: string, batchId: string): Promise<FleetBatch | null> {
    const row = await this.deps.db.selectFrom("fleet_batches").selectAll()
      .where("organization_id", "=", organizationId).where("batch_id", "=", batchId).executeTakeFirst();
    return row ? this.toBatch(row) : null;
  }

  async expireQuotes(): Promise<number> {
    return (await this.deps.db.deleteFrom("fleet_quotes").where("expires_at", "<=", this.now()).returning("quote_id").execute()).length;
  }

  private async batchByKey(organizationId: string, key: string) {
    const row = await this.deps.db.selectFrom("fleet_batches").selectAll()
      .where("organization_id", "=", organizationId).where("idempotency_key", "=", key).executeTakeFirst();
    return row ? this.toBatch(row) : null;
  }

  private toBatch(row: { batch_id: string; state: FleetBatch["state"]; total: number; created_count: number; failed_count: number; created_at: Date }): FleetBatch {
    return {
      batchId: row.batch_id, state: row.state, total: Number(row.total), created: Number(row.created_count), failed: Number(row.failed_count),
      createdAt: row.created_at.toISOString(), provisioningAvailable: this.deps.provisioner?.available ?? false,
    };
  }
}
