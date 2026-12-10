import { sql, type Kysely, type QueryExecutorProvider } from "kysely";
import { z } from "zod/v4";
import { MAX_POOL_MEMBERS, MAX_POOL_MEMBERS_PER_HARNESS, PoolMemberSchema } from "@matrix-os/contracts/ai-accounts";
import { claudePoolMemberEvidence, type ClaudeNativeAccountMetadata } from "../ai-providers/claude-native-account-metadata.js";
import { verifyNativeAccountMetadata } from "../ai-providers/native-account-metadata-binding.js";
import { CLAUDE_POOL_INSTANCE_PREFIX, type ClaudePoolBinding } from "./claude-profile-resolver.js";
import { compactAccountPoolPositions, lockAccountPoolMembership } from "./repository.js";

type Runtime = Readonly<Pick<ClaudePoolBinding, "ownerId" | "machineId" | "runtimeSlot">>;
type BindingResult = { status: "bound"; binding: ClaudePoolBinding }
  | { status: "invalid_proof" | "conflict" | "duplicate_identity" | "identity_changed" | "pool_full" };
const MemberId = z.uuid();
const fields = sql`owner_id AS "ownerId", machine_id AS "machineId", runtime_slot AS "runtimeSlot",
  member_id::text AS "memberId", instance_id AS "instanceId", account_ref AS "accountRef",
  kind, principal_fingerprint AS "principalFingerprint", generation, revoked`;

/** Server-issued instance id. The pool member gives it a stable identity across generations. */
export function claudePoolInstanceId(memberId: string): string {
  return CLAUDE_POOL_INSTANCE_PREFIX + MemberId.parse(memberId).replaceAll("-", "");
}

/** Private owner-computer storage. Never project these rows (in particular the fingerprint) to a host. */
export class ClaudePoolBindingRepository {
  readonly #scope;
  readonly #lockScope;
  constructor(readonly db: Kysely<unknown>, runtime: Runtime, readonly homePath: string) {
    const { ownerId, machineId, runtimeSlot } = runtime;
    this.#scope = sql`owner_id = ${ownerId} AND machine_id = ${machineId} AND runtime_slot = ${runtimeSlot}`;
    this.#lockScope = JSON.stringify(["claude-pool-binding", ownerId, machineId, runtimeSlot]);
    this.runtime = Object.freeze({ ownerId, machineId, runtimeSlot });
  }
  readonly runtime: Runtime;

  async readBinding(instanceId: string): Promise<ClaudePoolBinding | null> {
    const { rows } = await sql<ClaudePoolBinding>`SELECT ${fields} FROM ai_claude_pool_bindings b
      WHERE ${this.#scope} AND instance_id = ${instanceId}
        AND EXISTS (SELECT 1 FROM ai_account_pool_members m WHERE m.id = b.member_id AND m.enabled
          AND m.harness = 'claude' AND m.provider = 'anthropic' AND m.account_ref = b.account_ref AND m.kind = b.kind)`.execute(this.db);
    return rows[0] ?? null;
  }

  /** Complete an owner-authorized Add after the native login, without adopting a label or caller-supplied account id. */
  async addVerifiedProfile(input: {
    memberId: string; label: string; baseRevision: number; metadata: ClaudeNativeAccountMetadata | null;
  }): Promise<BindingResult> {
    const label = PoolMemberSchema.shape.label.safeParse(input.label);
    if (!label.success || !MemberId.safeParse(input.memberId).success) return { status: "invalid_proof" };
    const evidence = claudePoolMemberEvidence(await verifyNativeAccountMetadata(input.metadata));
    if (!evidence?.kind || !evidence.matchesMember(input.memberId, this.homePath)) return { status: "invalid_proof" };
    const { kind, principalFingerprint } = evidence;
    const { memberId, baseRevision } = input;
    const instanceId = claudePoolInstanceId(memberId);
    const accountRef = "claude_native_" + memberId.replaceAll("-", "");
    return this.db.transaction().setIsolationLevel("read committed").execute(async tx => {
      await lockAccountPoolMembership(tx);
      await sql`SELECT pg_advisory_xact_lock(hashtextextended(${this.#lockScope}, 0))`.execute(tx);
      const { rows: [prior] } = await sql<ClaudePoolBinding>`SELECT ${fields} FROM ai_claude_pool_bindings
        WHERE ${this.#scope} AND instance_id = ${instanceId} FOR UPDATE`.execute(tx);
      if (prior) return !prior.revoked && prior.accountRef === accountRef && prior.kind === kind
        && prior.principalFingerprint === principalFingerprint
        ? { status: "bound", binding: prior } : { status: "conflict" };
      if (await this.#hasDuplicatePrincipal(tx, principalFingerprint, instanceId)) return { status: "duplicate_identity" };
      const { rows: [policy] } = await sql<{ revision: number }>`SELECT revision FROM ai_account_pool_policy
        WHERE harness = 'claude' FOR UPDATE`.execute(tx);
      if ((policy?.revision ?? 0) !== baseRevision) return { status: "conflict" };
      const { rows: [room] } = await sql<{ total: number; claude_count: number; position: number; member_exists: boolean }>`SELECT count(*)::int AS total,
        count(*) FILTER (WHERE harness = 'claude')::int AS claude_count,
        coalesce(max(position) FILTER (WHERE harness = 'claude') + 1, 0)::int AS position,
        coalesce(bool_or(id = ${memberId}), false) AS member_exists FROM ai_account_pool_members`.execute(tx);
      if (!room || room.total >= MAX_POOL_MEMBERS || room.claude_count >= MAX_POOL_MEMBERS_PER_HARNESS) return { status: "pool_full" };
      if (room.member_exists) return { status: "conflict" };
      if (room.position !== room.claude_count) await compactAccountPoolPositions(tx, "claude");
      await sql`INSERT INTO ai_account_pool_policy (harness, on_limit, revision) VALUES ('claude', 'ask', 1)
        ON CONFLICT (harness) DO UPDATE SET revision = ai_account_pool_policy.revision + 1`.execute(tx);
      await sql`INSERT INTO ai_account_pool_members (id, harness, account_ref, label, provider, kind, position)
        VALUES (${memberId}, 'claude', ${accountRef}, ${label.data}, 'anthropic', ${kind}, ${room.claude_count})`.execute(tx);
      const binding = await this.#insertBinding(tx, { memberId, instanceId, accountRef, kind, principalFingerprint });
      if (!binding) throw new Error("Claude profile binding changed during account add");
      return { status: "bound", binding };
    });
  }

  async #hasDuplicatePrincipal(db: QueryExecutorProvider, fingerprint: string, instanceId: string): Promise<boolean> {
    const duplicate = await sql`SELECT 1 FROM ai_claude_pool_bindings
      WHERE ${this.#scope} AND principal_fingerprint = ${fingerprint}
        AND NOT revoked AND instance_id <> ${instanceId}`.execute(db);
    return duplicate.rows.length > 0;
  }

  async #insertBinding(db: QueryExecutorProvider,
    fieldsToInsert: Pick<ClaudePoolBinding, "memberId" | "instanceId" | "accountRef" | "kind" | "principalFingerprint">) {
    const { ownerId, machineId, runtimeSlot } = this.runtime;
    const { memberId, instanceId, accountRef, kind, principalFingerprint } = fieldsToInsert;
    const { rows: [binding] } = await sql<ClaudePoolBinding>`INSERT INTO ai_claude_pool_bindings
      (owner_id, machine_id, runtime_slot, member_id, instance_id, account_ref, kind, principal_fingerprint, generation)
      VALUES (${ownerId}, ${machineId}, ${runtimeSlot}, ${memberId}, ${instanceId}, ${accountRef}, ${kind}, ${principalFingerprint}, 1)
      ON CONFLICT DO NOTHING RETURNING ${fields}`.execute(db);
    return binding;
  }

  async bind(input: { memberId: string; baseGeneration: number; metadata: ClaudeNativeAccountMetadata | null }): Promise<BindingResult> {
    if (!MemberId.safeParse(input.memberId).success) return { status: "invalid_proof" };
    const evidence = claudePoolMemberEvidence(await verifyNativeAccountMetadata(input.metadata));
    if (!evidence?.kind || !evidence.matchesMember(input.memberId, this.homePath)) return { status: "invalid_proof" };
    const { kind, principalFingerprint } = evidence;
    const { memberId, baseGeneration } = input;
    const instanceId = claudePoolInstanceId(memberId);
    return this.db.transaction().setIsolationLevel("read committed").execute(async (trx) => {
      await sql`SELECT pg_advisory_xact_lock(hashtextextended(${this.#lockScope}, 0))`.execute(trx);
      const { rows: [member] } = await sql<{ account_ref: string }>`SELECT account_ref FROM ai_account_pool_members
        WHERE id = ${memberId} AND harness = 'claude' AND provider = 'anthropic' AND enabled AND kind = ${kind}
        FOR UPDATE`.execute(trx);
      if (!member) return { status: "invalid_proof" };
      const { rows: [current] } = await sql<ClaudePoolBinding>`SELECT ${fields} FROM ai_claude_pool_bindings
        WHERE ${this.#scope} AND instance_id = ${instanceId} FOR UPDATE`.execute(trx);
      if ((current?.generation ?? 0) !== baseGeneration) return { status: "conflict" };
      if (current && (current.principalFingerprint !== principalFingerprint || current.accountRef !== member.account_ref
        || current.kind !== kind || current.memberId !== memberId)) return { status: "identity_changed" };
      if (await this.#hasDuplicatePrincipal(trx, principalFingerprint, instanceId)) return { status: "duplicate_identity" };
      const binding = current
        ? (await sql<ClaudePoolBinding>`UPDATE ai_claude_pool_bindings SET revoked = false, generation = generation + 1
            WHERE ${this.#scope} AND instance_id = ${instanceId} AND generation = ${baseGeneration} RETURNING ${fields}`.execute(trx)).rows[0]
        : await this.#insertBinding(trx, { memberId, instanceId, accountRef: member.account_ref, kind, principalFingerprint });
      return binding ? { status: "bound", binding } : { status: "conflict" };
    });
  }

  async revoke(instanceId: string, baseGeneration: number): Promise<boolean> {
    const { rows } = await sql`UPDATE ai_claude_pool_bindings SET revoked = true, generation = generation + 1
      WHERE ${this.#scope} AND instance_id = ${instanceId} AND generation = ${baseGeneration} AND NOT revoked
      RETURNING instance_id`.execute(this.db);
    return rows.length === 1;
  }
}
