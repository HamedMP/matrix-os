import { sql, type Kysely } from "kysely";
import { SLACK_DEFAULT_CAP_MICROUSD, SLACK_REQUEST_CEILING_MICROUSD, type SlackSpendRow } from "@matrix-os/contracts";

/** Spec 2795 B6 tables (migrations/messaging-v2.ts). Amounts are micro-USD. */
export interface SlackSpendDatabase {
  slack_spend_policy: { org_id: string; default_cap_microusd: number | string; request_ceiling_microusd: number | string; at_cap_action: "refuse" | "ask_admin";
    revision: number; updated_by: string; updated_at: Date | string };
  slack_requester_spend: { org_id: string; actor_id: string; month: string; requests: number; spend_microusd: number | string; reserved_microusd: number | string; revision: number };
  slack_spend_caps: { org_id: string; actor_id: string; cap_microusd: number | string | null; revision: number; updated_by: string };
  slack_spend_events: { app_id: string; team_id: string; event_id: string; org_id: string; actor_id: string; month: string; reserved_microusd: number | string;
    microusd: number | string | null; state: "reserved" | "settled" | "released" | "refused"; created_at: Date | string; settled_at: Date | string | null };
}
export const SPEND_RESERVATION_TTL_MS = 24 * 3_600_000;
const n = (value: number | string | null | undefined) => Number(value ?? 0);

export function spendMonth(at: Date): string { return at.toISOString().slice(0, 7); }
/** The current month and the 12 before it (13-month retention). */
export function spendMonths(at: Date): string[] {
  return Array.from({ length: 13 }, (_, back) => { const d = new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth() - back, 1)); return spendMonth(d); });
}

export type ReserveOutcome = { status: "reserved" | "at_cap"; capMicrousd: number };
type Key = { appId: string; teamId: string; eventId: string };

const lockPolicyForAdmission = (db: Kysely<SlackSpendDatabase>, orgId: string) =>
  sql`SELECT pg_advisory_xact_lock_shared(hashtext('slack-spend-policy'), hashtext(${orgId}))`.execute(db);

const lockRequester = (db: Kysely<SlackSpendDatabase>, orgId: string, actorId: string) =>
  sql`SELECT pg_advisory_xact_lock(hashtext('slack-spend-requester'), hashtext(${JSON.stringify([orgId, actorId])}))`.execute(db);

async function lockReceipt(db: Kysely<SlackSpendDatabase>, key: Key, leaseToken: string) {
  const found = await sql<{ dispatch_started: boolean }>`SELECT dispatch_started FROM slack_event_receipts
    WHERE app_id = ${key.appId} AND team_id = ${key.teamId} AND event_id = ${key.eventId}
      AND state = 'pending' AND lease_token = ${leaseToken}::uuid FOR UPDATE`.execute(db);
  return found.rows[0];
}

/**
 * R-S11: every routed request is attributed to its requester. Admission reserves a per-request ceiling in
 * one conditional UPDATE (admitted only when spend + reserved + ceiling fits the cap read in the same
 * transaction), so two racing requests cannot both pass the last dollars. Settlement is idempotent by event, and a crash's reservation is
 * released after 24 h. Reserve and settle change the event and the month row in one transaction.
 */
export class SlackSpendRepository {
  private readonly now: () => Date;
  constructor(private readonly db: Kysely<SlackSpendDatabase>, options: { now?: () => Date } = {}) { this.now = options.now ?? (() => new Date()); }

  async policy(orgId: string) {
    const row = await this.db.selectFrom("slack_spend_policy").selectAll().where("org_id", "=", orgId).executeTakeFirst();
    return { defaultCapMicrousd: row ? n(row.default_cap_microusd) : SLACK_DEFAULT_CAP_MICROUSD,
      requestCeilingMicrousd: row ? n(row.request_ceiling_microusd) : SLACK_REQUEST_CEILING_MICROUSD, atCapAction: "refuse" as const, revision: row?.revision ?? 0 };
  }

  async updatePolicy(orgId: string, input: { defaultCapMicrousd: number; baseRevision: number }, actorId: string): Promise<"ok" | "conflict"> {
    const at = this.now();
    return this.db.transaction().execute(async (trx) => {
      await sql`SELECT pg_advisory_xact_lock(hashtext('slack-spend-policy'), hashtext(${orgId}))`.execute(trx);
      const written = input.baseRevision === 0
        ? await trx.insertInto("slack_spend_policy").values({ org_id: orgId, default_cap_microusd: input.defaultCapMicrousd, request_ceiling_microusd: SLACK_REQUEST_CEILING_MICROUSD,
          at_cap_action: "refuse", revision: 1, updated_by: actorId, updated_at: at }).onConflict((oc) => oc.column("org_id").doNothing()).returning("org_id").executeTakeFirst()
        : await trx.updateTable("slack_spend_policy").set({ default_cap_microusd: input.defaultCapMicrousd, updated_by: actorId, updated_at: at, revision: sql<number>`revision + 1` })
          .where("org_id", "=", orgId).where("revision", "=", input.baseRevision).returning("org_id").executeTakeFirst();
      return written ? "ok" : "conflict";
    });
  }

  async capFor(orgId: string, actorId: string): Promise<number> {
    const custom = await this.db.selectFrom("slack_spend_caps").select("cap_microusd").where("org_id", "=", orgId).where("actor_id", "=", actorId).executeTakeFirst();
    return custom && custom.cap_microusd !== null ? n(custom.cap_microusd) : (await this.policy(orgId)).defaultCapMicrousd;
  }

  /** Revision-checked. "Default" keeps the row (cap null), so a stale page can never match a recreated cap. */
  async setCap(orgId: string, actorId: string, input: { capMicrousd: number | null; baseRevision: number }, by: string): Promise<"ok" | "conflict"> {
    return this.db.transaction().execute(async (trx) => {
      await lockPolicyForAdmission(trx, orgId);
      await lockRequester(trx, orgId, actorId);
      const written = input.baseRevision === 0
        ? await trx.insertInto("slack_spend_caps").values({ org_id: orgId, actor_id: actorId, cap_microusd: input.capMicrousd, revision: 1, updated_by: by })
          .onConflict((oc) => oc.columns(["org_id", "actor_id"]).doNothing()).returning("actor_id").executeTakeFirst()
        : await trx.updateTable("slack_spend_caps").set({ cap_microusd: input.capMicrousd, updated_by: by, revision: sql<number>`revision + 1` })
          .where("org_id", "=", orgId).where("actor_id", "=", actorId).where("revision", "=", input.baseRevision).returning("actor_id").executeTakeFirst();
      return written ? "ok" : "conflict";
    });
  }

  async reserve(key: Key & { orgId: string; actorId: string }): Promise<ReserveOutcome>;
  async reserve(key: Key & { orgId: string; actorId: string }, options: { onlyWithSavedControls: boolean; leaseToken?: string }): Promise<ReserveOutcome | { status: "not_configured" }>;
  async reserve(key: Key & { orgId: string; actorId: string }, options?: { onlyWithSavedControls: boolean; leaseToken?: string }): Promise<ReserveOutcome | { status: "not_configured" }> {
    const at = this.now();
    const month = spendMonth(at);
    return this.db.transaction().execute(async (trx) => {
      if (options?.leaseToken && !await lockReceipt(trx, key, options.leaseToken)) throw new Error("Slack receipt lease unavailable");
      // Protect missing policy and cap rows too. Different actors share the org policy lock.
      await lockPolicyForAdmission(trx, key.orgId);
      await lockRequester(trx, key.orgId, key.actorId);
      const policyRow = await trx.selectFrom("slack_spend_policy").select(["default_cap_microusd", "request_ceiling_microusd"])
        .where("org_id", "=", key.orgId).forShare().executeTakeFirst();
      const capRow = await trx.selectFrom("slack_spend_caps").select("cap_microusd").where("org_id", "=", key.orgId).where("actor_id", "=", key.actorId)
        .forShare().executeTakeFirst();
      if (options?.onlyWithSavedControls && !policyRow && capRow?.cap_microusd == null) return { status: "not_configured" };
      const ceiling = policyRow ? n(policyRow.request_ceiling_microusd) : SLACK_REQUEST_CEILING_MICROUSD;
      const cap = capRow && capRow.cap_microusd !== null ? n(capRow.cap_microusd) : policyRow ? n(policyRow.default_cap_microusd) : SLACK_DEFAULT_CAP_MICROUSD;
      const existing = await trx.selectFrom("slack_spend_events").select("state").where("app_id", "=", key.appId).where("team_id", "=", key.teamId)
        .where("event_id", "=", key.eventId).executeTakeFirst();
      // A redelivered event keeps its first outcome.
      if (existing) return { status: existing.state === "refused" ? "at_cap" : "reserved", capMicrousd: cap };
      await trx.insertInto("slack_requester_spend").values({ org_id: key.orgId, actor_id: key.actorId, month, requests: 0, spend_microusd: 0, reserved_microusd: 0, revision: 0 })
        .onConflict((oc) => oc.columns(["org_id", "actor_id", "month"]).doNothing()).execute();
      // Admitted only when the whole ceiling still fits: spent + reserved + ceiling <= cap.
      const admitted = await trx.updateTable("slack_requester_spend").set({ requests: sql<number>`requests + 1`,
        reserved_microusd: sql<number>`reserved_microusd + ${ceiling}`, revision: sql<number>`revision + 1` })
        .where("org_id", "=", key.orgId).where("actor_id", "=", key.actorId).where("month", "=", month)
        .where(sql<boolean>`spend_microusd + reserved_microusd + ${ceiling} <= ${cap}`).returning("actor_id").executeTakeFirst();
      await trx.insertInto("slack_spend_events").values({ app_id: key.appId, team_id: key.teamId, event_id: key.eventId, org_id: key.orgId, actor_id: key.actorId, month,
        reserved_microusd: admitted ? ceiling : 0, microusd: null, state: admitted ? "reserved" : "refused", created_at: at, settled_at: null }).execute();
      return { status: admitted ? "reserved" : "at_cap", capMicrousd: cap };
    });
  }

  /** Refund only under the current receipt claim, before any home call could have reached its destination. */
  async releaseUnadmitted(key: Key, leaseToken: string): Promise<void> {
    await this.db.transaction().execute(async (trx) => {
      const receipt = await lockReceipt(trx, key, leaseToken);
      if (!receipt || receipt.dispatch_started) return;
      const event = await trx.deleteFrom("slack_spend_events")
        .where("app_id", "=", key.appId).where("team_id", "=", key.teamId).where("event_id", "=", key.eventId)
        .where("state", "=", "reserved").returningAll().executeTakeFirst();
      if (!event) return;
      // Remove the per-event reservation so a held message can reserve again on a later admissible replay.
      await trx.updateTable("slack_requester_spend").set({ requests: sql<number>`requests - 1`,
        reserved_microusd: sql<number>`reserved_microusd - ${n(event.reserved_microusd)}`, revision: sql<number>`revision + 1` })
        .where("org_id", "=", event.org_id).where("actor_id", "=", event.actor_id).where("month", "=", event.month).execute();
    });
  }

  /** Idempotent: a duplicate settle returns the first result and changes nothing. */
  async settle(key: Key, microusd: number | null): Promise<{ status: "settled" | "not_billed"; microusd: number | null; capMicrousd: number | null }> {
    // Unknown cost is not settlement (R-S11 "billing…"): the reservation keeps counting against the cap
    // instead of settling as $0, until the 24 h leak sweep releases it.
    if (microusd === null) {
      const event = await this.db.selectFrom("slack_spend_events").selectAll().where("app_id", "=", key.appId).where("team_id", "=", key.teamId)
        .where("event_id", "=", key.eventId).executeTakeFirst();
      if (!event || event.state === "refused") return { status: "not_billed", microusd: null, capMicrousd: null };
      return { status: "settled", microusd: event.state === "settled" && event.microusd !== null ? n(event.microusd) : null, capMicrousd: await this.capFor(event.org_id, event.actor_id) };
    }
    const result = await this.db.transaction().execute(async (trx) => {
      const event = await trx.updateTable("slack_spend_events").set({ state: "settled", microusd, settled_at: this.now() })
        .where("app_id", "=", key.appId).where("team_id", "=", key.teamId).where("event_id", "=", key.eventId).where("state", "=", "reserved").returningAll().executeTakeFirst();
      if (event) {
        await trx.updateTable("slack_requester_spend").set({ reserved_microusd: sql<number>`greatest(reserved_microusd - ${n(event.reserved_microusd)}, 0)`,
          spend_microusd: sql<number>`spend_microusd + ${microusd ?? 0}`, revision: sql<number>`revision + 1` })
          .where("org_id", "=", event.org_id).where("actor_id", "=", event.actor_id).where("month", "=", event.month).execute();
        return event;
      }
      return trx.selectFrom("slack_spend_events").selectAll().where("app_id", "=", key.appId).where("team_id", "=", key.teamId).where("event_id", "=", key.eventId).executeTakeFirst();
    });
    if (!result || result.state === "refused") return { status: "not_billed", microusd: null, capMicrousd: null };
    return { status: "settled", microusd: result.microusd === null ? null : n(result.microusd), capMicrousd: await this.capFor(result.org_id, result.actor_id) };
  }

  /** A crash can leak a reservation; release anything still reserved after 24 h. Drop events after 90 days and months after 13. */
  async sweep(): Promise<void> {
    const at = this.now();
    const stale = await this.db.selectFrom("slack_spend_events").select(["app_id", "team_id", "event_id"]).where("state", "=", "reserved")
      .where("created_at", "<", new Date(at.getTime() - SPEND_RESERVATION_TTL_MS)).limit(500).execute();
    for (const row of stale) {
      await this.db.transaction().execute(async (trx) => {
        const event = await trx.updateTable("slack_spend_events").set({ state: "released", settled_at: at }).where("app_id", "=", row.app_id).where("team_id", "=", row.team_id)
          .where("event_id", "=", row.event_id).where("state", "=", "reserved").returningAll().executeTakeFirst();
        if (event) await trx.updateTable("slack_requester_spend").set({ reserved_microusd: sql<number>`greatest(reserved_microusd - ${n(event.reserved_microusd)}, 0)` })
          .where("org_id", "=", event.org_id).where("actor_id", "=", event.actor_id).where("month", "=", event.month).execute();
      });
    }
    await this.db.deleteFrom("slack_spend_events").where("created_at", "<", new Date(at.getTime() - 90 * 86_400_000)).execute();
    await this.db.deleteFrom("slack_requester_spend").where("month", "<", spendMonths(at).at(-1)!).execute();
  }

  /** `onlyActorId`: a member sees their own row, filtered in the query before the page limit. */
  async list(orgId: string, month: string, cursor: string | undefined, limit = 50, onlyActorId?: string): Promise<{ rows: SlackSpendRow[]; nextCursor: string | null }> {
    const defaultCap = (await this.policy(orgId)).defaultCapMicrousd;
    const rows = await this.db.selectFrom("slack_requester_spend as s").leftJoin("slack_spend_caps as c", (join) => join.onRef("c.org_id", "=", "s.org_id").onRef("c.actor_id", "=", "s.actor_id"))
      .select(["s.actor_id", "s.requests", "s.spend_microusd", "s.reserved_microusd", "s.revision", "c.cap_microusd", "c.revision as cap_revision"])
      .where("s.org_id", "=", orgId).where("s.month", "=", month).$if(cursor !== undefined, (query) => query.where("s.actor_id", ">", cursor!))
      .$if(onlyActorId !== undefined, (query) => query.where("s.actor_id", "=", onlyActorId!))
      .orderBy("s.actor_id").limit(limit + 1).execute();
    const names = await this.names(orgId, rows.slice(0, limit).map((row) => row.actor_id));
    return {
      rows: rows.slice(0, limit).map((row) => ({ actorId: row.actor_id, name: names.get(row.actor_id) ?? null, requests: row.requests, spendMicrousd: n(row.spend_microusd),
        reservedMicrousd: n(row.reserved_microusd), capMicrousd: row.cap_microusd === null ? defaultCap : n(row.cap_microusd), customCap: row.cap_microusd !== null,
        revision: row.cap_revision ?? 0 })),
      nextCursor: rows.length > limit ? rows[limit - 1]!.actor_id : null,
    };
  }

  /** Display names come from the org membership projection when it exists. */
  private async names(orgId: string, actorIds: string[]): Promise<Map<string, string>> {
    if (!actorIds.length) return new Map();
    const present = await sql<{ present: boolean }>`SELECT to_regclass('organization_memberships') IS NOT NULL AS present`.execute(this.db);
    if (!present.rows[0]?.present) return new Map();
    const rows = await sql<{ actor_id: string; display_name: string | null }>`SELECT actor_id, display_name FROM organization_memberships
      WHERE organization_id = ${orgId} AND actor_id IN (${sql.join(actorIds)})`.execute(this.db);
    return new Map(rows.rows.flatMap((row) => row.display_name ? [[row.actor_id, row.display_name] as const] : []));
  }
}
