import { bootstrapMemberLimits } from "./member-limit.js";
import { migrateClaudePoolBindings } from "./claude-pool-binding-schema.js";
import { randomUUID } from "node:crypto";
import { sql, type Kysely, type QueryExecutorProvider } from "kysely";
import {
  MAX_POOL_MEMBERS,
  isAutoSwitchTarget,
  type AccountPool,
  type AccountPoolUpdate,
  type PoolAccountKind,
  type PoolHarness,
  type PoolLimitPolicy,
} from "@matrix-os/contracts/ai-accounts";

/**
 * Account pool storage in the owner's Postgres (spec 2792 data model). One
 * policy row per harness carries the revision; a write is accepted only when
 * `baseRevision` still matches, checked in the UPDATE itself. Uses the
 * caller's owner database; never closes it.
 */
export class PoolRevisionConflict extends Error {
  constructor() { super("revision_conflict"); this.name = "PoolRevisionConflict"; }
}
export class PoolFull extends Error {
  constructor() { super("pool_full"); this.name = "PoolFull"; }
}

// The owner database's membership limit spans every harness policy row.
export async function lockAccountPoolMembership(db: QueryExecutorProvider): Promise<void> {
  await sql`SELECT pg_advisory_xact_lock(hashtextextended('matrix:ai-account-pool-membership', 0))`.execute(db);
}

export async function compactAccountPoolPositions(db: QueryExecutorProvider, harness: PoolHarness): Promise<void> {
  await sql`UPDATE ai_account_pool_members m SET position = r.rn - 1
    FROM (SELECT id, row_number() OVER (ORDER BY position, id) AS rn FROM ai_account_pool_members WHERE harness = ${harness}) r
    WHERE m.id = r.id AND m.position <> r.rn - 1`.execute(db);
}

interface MemberRow {
  id: string; harness: string; account_ref: string; label: string; provider: string;
  observation_id: string | null; observed_at: Date | null; cooldown_until: Date | null;
  kind: string; position: number; enabled: boolean;
}

export class AccountPoolRepository {
  constructor(readonly db: Kysely<any>) {}

  async bootstrap(): Promise<void> {
    await this.db.transaction().execute(async (tx) => {
      await sql`
        CREATE TABLE IF NOT EXISTS ai_account_pool_policy (
          harness TEXT PRIMARY KEY,
          on_limit TEXT NOT NULL CHECK (on_limit IN ('ask', 'switch', 'handoff')),
          auto_continue BOOLEAN NOT NULL DEFAULT false,
          revision INTEGER NOT NULL CHECK (revision >= 1)
        )`.execute(tx);
      await sql`ALTER TABLE ai_account_pool_policy
        ADD COLUMN IF NOT EXISTS offer_resume BOOLEAN NOT NULL DEFAULT true,
        ADD COLUMN IF NOT EXISTS ask_before_payg BOOLEAN NOT NULL DEFAULT true,
        ADD COLUMN IF NOT EXISTS mid_task_auto_switch BOOLEAN NOT NULL DEFAULT false`.execute(tx);
      await sql`
        CREATE TABLE IF NOT EXISTS ai_account_pool_members (
          id UUID PRIMARY KEY,
          harness TEXT NOT NULL REFERENCES ai_account_pool_policy(harness) ON DELETE CASCADE,
          account_ref TEXT NOT NULL,
          label TEXT NOT NULL,
          provider TEXT NOT NULL,
          kind TEXT NOT NULL CHECK (kind IN ('personal_subscription', 'team_seat', 'api_key', 'matrix_credit')),
          position INTEGER NOT NULL CHECK (position >= 0 AND position < 8),
          enabled BOOLEAN NOT NULL DEFAULT true,
          UNIQUE (harness, account_ref)
        )`.execute(tx);
      await bootstrapMemberLimits(tx);
      await migrateClaudePoolBindings(tx);
      await sql`CREATE INDEX IF NOT EXISTS ai_account_pool_members_harness ON ai_account_pool_members (harness, position)`.execute(tx);
    });
  }

  async listMembers(harness?: PoolHarness, at = new Date()): Promise<AccountPool["members"]> {
    let query = this.db.selectFrom("ai_account_pool_members").selectAll();
    if (harness) query = query.where("harness", "=", harness);
    const rows = await query.orderBy("harness").orderBy("position").execute() as MemberRow[];
    return rows.map(row => ({
      id: row.id, harness: row.harness as PoolHarness, accountRef: row.account_ref, label: row.label, provider: row.provider,
      kind: row.kind as PoolAccountKind, position: row.position, enabled: row.enabled,
      ...(row.observation_id && row.observed_at && (!row.cooldown_until || new Date(row.cooldown_until) > at) ? {
        observedLimit: { id: row.observation_id, observedAt: new Date(row.observed_at).toISOString(),
          cooldownUntil: row.cooldown_until ? new Date(row.cooldown_until).toISOString() : null },
      } : {}),
      autoSwitchTarget: isAutoSwitchTarget(row.kind as PoolAccountKind),
    }));
  }

  async get(harness: PoolHarness, at = new Date()): Promise<AccountPool> {
    const policy = await this.db.selectFrom("ai_account_pool_policy").selectAll().where("harness", "=", harness).executeTakeFirst();
    return {
      harness,
      members: await this.listMembers(harness, at),
      onLimit: (policy?.on_limit as PoolLimitPolicy | undefined) ?? "ask",
      autoContinue: policy?.auto_continue ?? false,
      offerResumeOnAnotherAccount: policy?.offer_resume ?? true,
      askBeforePayAsYouGo: policy?.ask_before_payg ?? true,
      midTaskAutoSwitch: policy?.mid_task_auto_switch ?? false,
      revision: policy?.revision ?? 0,
    };
  }

  /** Replaces the harness's list and policy in one transaction, if `baseRevision` still matches. */
  async update(input: AccountPoolUpdate): Promise<AccountPool> {
    const midTask = input.onLimit === "ask" ? false : input.midTaskAutoSwitch;
    await this.db.transaction().execute(async (tx) => {
      await lockAccountPoolMembership(tx);
      // The revision check is in the write: a first write inserts revision 1 only if no row exists.
      if (input.baseRevision === 0) {
        const inserted = await sql`
          INSERT INTO ai_account_pool_policy (harness, on_limit, auto_continue, offer_resume, ask_before_payg, mid_task_auto_switch, revision)
          VALUES (${input.harness}, ${input.onLimit}, ${input.autoContinue},
                  ${input.offerResumeOnAnotherAccount ?? true}, ${input.askBeforePayAsYouGo ?? true}, ${midTask ?? false}, 1)
          ON CONFLICT (harness) DO NOTHING RETURNING harness`.execute(tx);
        if (inserted.rows.length === 0) throw new PoolRevisionConflict();
      } else {
        const updated = await tx.updateTable("ai_account_pool_policy")
          .set({ on_limit: input.onLimit, auto_continue: input.autoContinue,
            offer_resume: input.offerResumeOnAnotherAccount, ask_before_payg: input.askBeforePayAsYouGo,
            mid_task_auto_switch: midTask ?? sql`CASE WHEN on_limit = ${input.onLimit} THEN mid_task_auto_switch ELSE false END`,
            revision: sql`revision + 1` })
          .where("harness", "=", input.harness).where("revision", "=", input.baseRevision)
          .returning("harness").executeTakeFirst();
        if (!updated) throw new PoolRevisionConflict();
      }
      const refs = input.members.map((member) => member.accountRef);
      let removal = tx.deleteFrom("ai_account_pool_members").where("harness", "=", input.harness);
      if (refs.length) removal = removal.where("account_ref", "not in", refs);
      await removal.execute();
      for (const [position, member] of input.members.entries()) {
        await sql`
          INSERT INTO ai_account_pool_members (id, harness, account_ref, label, provider, kind, position, enabled)
          VALUES (${randomUUID()}, ${input.harness}, ${member.accountRef}, ${member.label}, ${member.provider}, ${member.kind}, ${position}, ${member.enabled})
          ON CONFLICT (harness, account_ref) DO UPDATE SET
            label = EXCLUDED.label, provider = EXCLUDED.provider, kind = EXCLUDED.kind,
            position = EXCLUDED.position, enabled = EXCLUDED.enabled`.execute(tx);
      }
      if (input.harness === "claude") {
        await sql`UPDATE ai_claude_pool_bindings b SET revoked = true, generation = generation + 1
          FROM ai_account_pool_members m
          WHERE m.id = b.member_id AND m.harness = 'claude' AND NOT b.revoked
            AND (NOT m.enabled OR m.provider <> 'anthropic' OR m.account_ref <> b.account_ref OR m.kind <> b.kind)`.execute(tx);
      }
      const total = await tx.selectFrom("ai_account_pool_members").select(sql<number>`count(*)::int`.as("n")).executeTakeFirstOrThrow();
      if (total.n > MAX_POOL_MEMBERS) throw new PoolFull();
    });
    return this.get(input.harness);
  }

  /** Removes one member and bumps its harness revision, in one transaction. */
  async remove(memberId: string): Promise<boolean> {
    return this.db.transaction().execute(async (tx) => {
      await lockAccountPoolMembership(tx);
      const removed = await tx.deleteFrom("ai_account_pool_members").where("id", "=", memberId)
        .returning("harness").executeTakeFirst() as { harness: PoolHarness } | undefined;
      if (!removed) return false;
      // Renumber the rest and bump the revision so open editors see the change.
      await compactAccountPoolPositions(tx, removed.harness);
      await tx.updateTable("ai_account_pool_policy").set({ revision: sql`revision + 1` }).where("harness", "=", removed.harness).execute();
      return true;
    });
  }
}
