import { sql, type Kysely } from "kysely";
import { z } from "zod/v4";
import { claudePoolMemberEvidence, type ClaudeNativeAccountMetadata } from "../ai-providers/claude-native-account-metadata.js";
import { verifyNativeAccountMetadata } from "../ai-providers/native-account-metadata-binding.js";
import { CLAUDE_POOL_INSTANCE_PREFIX, type ClaudePoolBinding } from "./claude-profile-resolver.js";

type Runtime = Readonly<Pick<ClaudePoolBinding, "ownerId" | "machineId" | "runtimeSlot">>;
type BindingResult = { status: "bound"; binding: ClaudePoolBinding }
  | { status: "invalid_proof" | "conflict" | "duplicate_identity" | "identity_changed" };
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

  async bind(input: { memberId: string; baseGeneration: number; metadata: ClaudeNativeAccountMetadata | null }): Promise<BindingResult> {
    if (!MemberId.safeParse(input.memberId).success) return { status: "invalid_proof" };
    const evidence = claudePoolMemberEvidence(await verifyNativeAccountMetadata(input.metadata));
    if (!evidence?.kind || !evidence.matchesMember(input.memberId, this.homePath)) return { status: "invalid_proof" };
    const { kind, principalFingerprint } = evidence;
    const { memberId, baseGeneration } = input;
    const { ownerId, machineId, runtimeSlot } = this.runtime;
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
      const duplicate = await sql`SELECT 1 FROM ai_claude_pool_bindings
        WHERE ${this.#scope} AND principal_fingerprint = ${principalFingerprint}
          AND NOT revoked AND instance_id <> ${instanceId}`.execute(trx);
      if (duplicate.rows.length) return { status: "duplicate_identity" };
      const changed = current
        ? sql<ClaudePoolBinding>`UPDATE ai_claude_pool_bindings SET revoked = false, generation = generation + 1
            WHERE ${this.#scope} AND instance_id = ${instanceId} AND generation = ${baseGeneration} RETURNING ${fields}`
        : sql<ClaudePoolBinding>`INSERT INTO ai_claude_pool_bindings
            (owner_id, machine_id, runtime_slot, member_id, instance_id, account_ref, kind, principal_fingerprint, generation)
            VALUES (${ownerId}, ${machineId}, ${runtimeSlot}, ${memberId}, ${instanceId}, ${member.account_ref}, ${kind}, ${principalFingerprint}, 1)
            ON CONFLICT DO NOTHING RETURNING ${fields}`;
      const { rows: [binding] } = await changed.execute(trx);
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
