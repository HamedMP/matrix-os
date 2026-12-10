import { randomUUID } from "node:crypto";
import { sql, type Kysely, type Selectable } from "kysely";
import {
  HARD_DENY_KINDS, type CommandKind, type PermissionRule, type PermissionRuleCreateRequest, type PermissionRulesResponse,
} from "@matrix-os/contracts/agents-mission";
import { AgentsError } from "../errors.js";
import type { ApprovalDecisionPort } from "../approvals/decision-port.js";
import { classifyCommand, classifySummary, prefixMatches } from "./command-kind.js";
import type { MissionDatabase, MissionRulesTable } from "./database.js";

/** MC-5.7 caps and expiry. */
export const RULES_PER_LINEAGE = 64;
export const RULES_PER_OWNER = 256;
export const RULE_IDLE_DAYS = 30;
const DAY_MS = 86_400_000;
const AUDIT_LIMIT = 100;

function toRule(row: Selectable<MissionRulesTable>): PermissionRule {
  return {
    id: row.id, scope: row.scope as PermissionRule["scope"], scopeLabel: row.scope_label, originLabel: row.origin_label,
    commandKind: row.command_kind as CommandKind, matchPrefix: row.match_prefix as string[], createdVia: row.created_via as PermissionRule["createdVia"],
    useCount: row.use_count, lastUsedAt: row.last_used_at ? new Date(row.last_used_at).toISOString() : null,
    createdAt: new Date(row.created_at).toISOString(), expiresAt: new Date(row.expires_at).toISOString(), revision: row.revision,
  };
}

export interface RulesService {
  list(ownerId: string): Promise<PermissionRulesResponse>;
  /** Always allow…: makes the rule, then approves the prompt once through the decision port (the one human path). */
  create(ownerId: string, input: PermissionRuleCreateRequest, via: "studio" | "mobile_action"): Promise<PermissionRule>;
  revoke(ownerId: string, input: { ruleId: string; baseRevision: number }): Promise<PermissionRulesResponse>;
  /**
   * MC-5.4 for WS-4's approval register: the active rule that covers this command for this agent or project,
   * marked used in the caller's transaction. Hard-deny and unknown commands never match.
   */
  match(trx: Kysely<MissionDatabase>, ownerId: string, input: { lineageId: string; projectKey: string; command: string }): Promise<PermissionRule | null>;
  /** Hourly: rules unused for 30 days become revoked with reason `expired`. */
  expire(ownerId: string): Promise<number>;
}

export function createRulesService(deps: { db: Kysely<MissionDatabase>; decisions: ApprovalDecisionPort; now?: () => Date }): RulesService {
  const { db } = deps;
  const now = deps.now ?? (() => new Date());

  async function list(ownerId: string): Promise<PermissionRulesResponse> {
    const [rules, audit] = await Promise.all([
      db.selectFrom("mission_rules").selectAll().where("owner_id", "=", ownerId).where("revoked_at", "is", null).where("expires_at", ">", now()).orderBy("created_at", "asc").limit(RULES_PER_OWNER).execute(),
      db.selectFrom("mission_rule_events").selectAll().where("owner_id", "=", ownerId).orderBy("at", "desc").limit(AUDIT_LIMIT).execute(),
    ]);
    return {
      rules: rules.map(toRule), hardDeny: [...HARD_DENY_KINDS],
      audit: audit.map((event) => ({ id: event.id, ruleId: event.rule_id, kind: event.kind as "created", commandKind: event.command_kind as CommandKind, at: new Date(event.at).toISOString() })),
    };
  }

  return {
    list,
    async create(ownerId, input, via) {
      const approval = await db.selectFrom("agent_approvals").innerJoin("agent_nodes", (join) => join.onRef("agent_nodes.id", "=", "agent_approvals.node_id").onRef("agent_nodes.owner_id", "=", "agent_approvals.owner_id"))
        .select(["agent_approvals.id", "agent_approvals.state", "agent_approvals.action_summary", "agent_approvals.action_digest", "agent_approvals.session_generation", "agent_approvals.revision", "agent_approvals.workspace_id", "agent_nodes.id as node_id", "agent_nodes.name"])
        .where("agent_approvals.owner_id", "=", ownerId).where("agent_approvals.id", "=", input.approvalId).executeTakeFirst();
      if (!approval) throw new AgentsError("not_found");
      if (approval.state !== "pending") throw new AgentsError("stale_approval");
      const classified = classifySummary(approval.action_summary);
      // Fault guarded: a hard-deny or unclassified command becoming a standing rule.
      if (classified.hardDeny || classified.kind === null || !classified.ruleable) throw new AgentsError("invalid_request");
      const kind = classified.kind;
      const prefix = (input.matchPrefix ?? classified.argv.slice(0, 3)).slice(0, 16);
      if (prefix.length === 0 || !prefixMatches(prefix, classified.argv)) throw new AgentsError("invalid_request");
      const scopeKey = input.scope === "agent" ? approval.node_id : approval.workspace_id;
      const at = now();
      const rule = await db.transaction().execute(async (trx) => {
        await sql`SELECT pg_advisory_xact_lock(hashtext(${`mission_rules:${ownerId}`}))`.execute(trx);
        const counts = await trx.selectFrom("mission_rules").select([
          sql<number>`count(*)::int`.as("all"),
          sql<number>`count(*) FILTER (WHERE scope = 'agent' AND scope_key = ${approval.node_id})::int`.as("lineage"),
        ]).where("owner_id", "=", ownerId).where("revoked_at", "is", null).where("expires_at", ">", at).executeTakeFirstOrThrow();
        if (counts.all >= RULES_PER_OWNER || counts.lineage >= RULES_PER_LINEAGE) throw new AgentsError("conflict");
        const row = await trx.insertInto("mission_rules").values({
          id: `rule-${randomUUID()}`, owner_id: ownerId, scope: input.scope, scope_key: scopeKey, scope_label: input.scope === "agent" ? approval.name : approval.workspace_id,
          origin_label: approval.name, command_kind: kind, match_prefix: JSON.stringify(prefix), created_via: via, use_count: 1, last_used_at: at,
          created_at: at, expires_at: new Date(at.getTime() + RULE_IDLE_DAYS * DAY_MS), revision: 0,
        }).returningAll().executeTakeFirstOrThrow();
        await trx.insertInto("mission_rule_events").values({ id: randomUUID(), owner_id: ownerId, rule_id: row.id, kind: "created", command_kind: kind, at }).execute();
        return row;
      });
      try {
        await deps.decisions.decide({
          approvalId: approval.id, revision: approval.revision, decision: "allow_once", actionDigest: approval.action_digest,
          sessionGeneration: approval.session_generation, clientRequestId: randomUUID(), actor: { kind: "human", via },
        });
      } catch (error: unknown) {
        // Acceptable orphan avoided: a rule whose prompt was not approved is removed again, so nothing runs unasked.
        await db.updateTable("mission_rules").set({ revoked_at: now(), revoke_reason: "approval_failed", revision: sql`revision + 1` })
          .where("owner_id", "=", ownerId).where("id", "=", rule.id).execute();
        throw error;
      }
      return toRule(rule);
    },
    async revoke(ownerId, { ruleId, baseRevision }) {
      await db.transaction().execute(async (trx) => {
        // Optimistic concurrency in the write itself (CLAUDE.md): a stale tab cannot revoke a newer rule revision.
        const row = await trx.updateTable("mission_rules").set({ revoked_at: now(), revoke_reason: "owner", revision: sql`revision + 1` })
          .where("owner_id", "=", ownerId).where("id", "=", ruleId).where("revision", "=", baseRevision).where("revoked_at", "is", null)
          .returning(["id", "command_kind"]).executeTakeFirst();
        if (!row) {
          const exists = await trx.selectFrom("mission_rules").select("id").where("owner_id", "=", ownerId).where("id", "=", ruleId).where("revoked_at", "is", null).executeTakeFirst();
          throw new AgentsError(exists ? "stale_revision" : "not_found");
        }
        await trx.insertInto("mission_rule_events").values({ id: randomUUID(), owner_id: ownerId, rule_id: row.id, kind: "revoked", command_kind: row.command_kind, at: now() }).execute();
      });
      return list(ownerId);
    },
    async match(trx, ownerId, input) {
      const classified = classifyCommand(input.command);
      if (classified.hardDeny || classified.kind === null || classified.kind === "unknown") return null;
      const at = now();
      const candidates = await trx.selectFrom("mission_rules").selectAll().where("owner_id", "=", ownerId).where("revoked_at", "is", null)
        .where("expires_at", ">", at).where("command_kind", "=", classified.kind)
        .where((eb) => eb.or([eb.and([eb("scope", "=", "agent"), eb("scope_key", "=", input.lineageId)]), eb.and([eb("scope", "=", "project"), eb("scope_key", "=", input.projectKey)])]))
        .forShare().execute();
      const hit = candidates.find((rule) => prefixMatches(rule.match_prefix as string[], classified.argv));
      if (!hit) return null;
      const used = await trx.updateTable("mission_rules").set({ use_count: sql`use_count + 1`, last_used_at: at, expires_at: new Date(at.getTime() + RULE_IDLE_DAYS * DAY_MS) })
        .where("owner_id", "=", ownerId).where("id", "=", hit.id).where("revoked_at", "is", null).returningAll().executeTakeFirst();
      if (!used) return null;
      await trx.insertInto("mission_rule_events").values({ id: randomUUID(), owner_id: ownerId, rule_id: hit.id, kind: "used", command_kind: hit.command_kind, at }).execute();
      return toRule(used);
    },
    async expire(ownerId) {
      return db.transaction().execute(async (trx) => {
        const rows = await trx.updateTable("mission_rules").set({ revoked_at: now(), revoke_reason: "expired", revision: sql`revision + 1` })
          .where("owner_id", "=", ownerId).where("revoked_at", "is", null).where("expires_at", "<=", now()).returning(["id", "command_kind"]).execute();
        if (rows.length > 0) {
          await trx.insertInto("mission_rule_events").values(rows.map((row) => ({ id: randomUUID(), owner_id: ownerId, rule_id: row.id, kind: "expired", command_kind: row.command_kind, at: now() }))).execute();
        }
        return rows.length;
      });
    },
  };
}
