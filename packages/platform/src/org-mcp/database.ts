/**
 * Organization governance of Matrix Core MCP servers (spec 2691, layer 5).
 *
 * Two tables, bootstrapped under their own migration scope after the
 * organization projection tables they reference:
 * - `org_mcp_server_definitions`: allow / block / recommend plus a default
 *   tool policy, keyed by catalog id or normalized hostname.
 * - `org_mcp_member_blocks`: one member's use of a server in org context.
 *
 * Neither table references a credential. Admin reads join member connection
 * metadata (`custom_mcp_servers`, never `encrypted_credentials`) and the
 * content-free usage tables.
 */
import { ACTIVE_MEMBERSHIP_STATE, ACTIVE_ORGANIZATION_LIFECYCLE } from "../organizations/database.js";
import { sql, type ColumnType, type Kysely, type Transaction } from "kysely";
import {
  ORG_MCP_CONNECTIONS_PAGE_LIMIT, ORG_MCP_MAX_MEMBER_BLOCKS, ORG_MCP_MAX_POLICY_CHARS, orgMcpServerDefinitionChars,
  type OrgMcpServerMode, type OrgMcpToolPolicy,
} from "@matrix-os/contracts";
import { runPlatformMigration } from "../migration-runner.js";
import { MCP_USAGE_ROLLUP_SCOPE, type McpUsageDatabase } from "../mcp-usage/database.js";
import { ORGANIZATION_POSITIVE_EVIDENCE_MAX_AGE_MS } from "../organizations/projection.js";
import type { OrganizationPlatformDatabase } from "../organizations/database.js";

type Timestamp = ColumnType<Date, Date | string | undefined, Date | string>;

export interface OrgMcpServerDefinitionsTable {
  organization_id: string;
  server_def_id: string;
  mode: OrgMcpServerMode;
  default_tool_policy: OrgMcpToolPolicy;
  tool_overrides: ColumnType<Record<string, OrgMcpToolPolicy>, string, string>;
  updated_by: string;
  updated_at: Timestamp;
}

export interface OrgMcpMemberBlocksTable {
  organization_id: string;
  actor_id: string;
  server_def_id: string;
  created_by: string;
  created_at: Timestamp;
}

/** The read-only slice of the gateway-owned connection tables this module may touch. */
interface ConnectionUsersTable { id: string; clerk_id: string }
interface ConnectionServersTable {
  id: string; user_id: string; name: string; url: string; status: string; enabled: boolean; created_at: Date;
}

export interface OrgMcpDatabase extends OrganizationPlatformDatabase, McpUsageDatabase {
  org_mcp_server_definitions: OrgMcpServerDefinitionsTable;
  org_mcp_member_blocks: OrgMcpMemberBlocksTable;
  users: ConnectionUsersTable;
  custom_mcp_servers: ConnectionServersTable;
}

export const ORG_MCP_SCHEMA_REVISION = { generation: 1, fingerprint: "org-mcp-definitions-blocks-v1" } as const;
/** Above this many memberships the policy cannot be read safely in one bounded query; callers deny. */
export const ORG_MCP_MAX_MEMBERSHIPS = 1_000;
const MAX_SERVER_DEFINITIONS = 500;
const MAX_CONNECTION_ROWS = 5_000;
// Same freshness window as the membership projection. Keep stale context for
// policy enforcement while withholding usage attribution and reporting.
const hasCurrentEvidence = sql<boolean>`o.verified_at >= now() - ${ORGANIZATION_POSITIVE_EVIDENCE_MAX_AGE_MS} * interval '1 millisecond'`;

async function createOrgMcpTables(db: Transaction<OrgMcpDatabase>): Promise<void> {
  await sql`
    CREATE TABLE IF NOT EXISTS org_mcp_server_definitions (
      organization_id TEXT NOT NULL REFERENCES organizations(organization_id) ON DELETE CASCADE,
      server_def_id TEXT NOT NULL CHECK (char_length(server_def_id) BETWEEN 2 AND 253),
      mode TEXT NOT NULL CHECK (mode IN ('allow', 'block', 'recommend')),
      default_tool_policy TEXT NOT NULL CHECK (default_tool_policy IN ('allow', 'blocked')),
      tool_overrides JSONB NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(tool_overrides) = 'object'),
      updated_by TEXT NOT NULL CHECK (char_length(updated_by) BETWEEN 1 AND 128),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      PRIMARY KEY (organization_id, server_def_id)
    )
  `.execute(db);
  await sql`
    CREATE TABLE IF NOT EXISTS org_mcp_member_blocks (
      organization_id TEXT NOT NULL REFERENCES organizations(organization_id) ON DELETE CASCADE,
      actor_id TEXT NOT NULL CHECK (char_length(actor_id) BETWEEN 1 AND 128),
      server_def_id TEXT NOT NULL CHECK (char_length(server_def_id) BETWEEN 2 AND 253),
      created_by TEXT NOT NULL CHECK (char_length(created_by) BETWEEN 1 AND 128),
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      PRIMARY KEY (organization_id, actor_id, server_def_id)
    )
  `.execute(db);
  await sql`CREATE INDEX IF NOT EXISTS org_mcp_member_blocks_actor ON org_mcp_member_blocks(actor_id)`.execute(db);
}

export async function bootstrapOrgMcpDatabase(db: Kysely<OrgMcpDatabase>): Promise<void> {
  await runPlatformMigration(db, createOrgMcpTables, { scope: "org-mcp", revision: ORG_MCP_SCHEMA_REVISION });
}

export interface OrgMcpPolicyRow {
  organizationId: string;
  definitions: Array<{ serverDefId: string; mode: OrgMcpServerMode; defaultToolPolicy: OrgMcpToolPolicy; toolOverrides: Record<string, OrgMcpToolPolicy> }>;
  memberBlocked: boolean;
  currentlyVerified: boolean;
}

export interface OrgMcpPolicyRows { rows: OrgMcpPolicyRow[]; truncated: boolean }
export type OrgMcpPutResult = "saved" | "cap_reached" | "policy_too_large" | "mode_required" | "organization_missing";

export interface OrgMcpConnectionRow {
  actorId: string; connectionId: string; name: string; url: string; status: string; enabled: boolean; connectedAt: Date;
}

export interface OrgMcpUsageAggregate {
  day: string; actorId: string; serverKey: string; toolName: string; calls: number; failures: number;
}

function definitionFromRow(row: { server_def_id: string; mode: OrgMcpServerMode; default_tool_policy: OrgMcpToolPolicy; tool_overrides: unknown; updated_at?: Date | string }) {
  const overrides = row.tool_overrides && typeof row.tool_overrides === "object" && !Array.isArray(row.tool_overrides)
    ? row.tool_overrides as Record<string, OrgMcpToolPolicy>
    : {};
  return { serverDefId: row.server_def_id, mode: row.mode, defaultToolPolicy: row.default_tool_policy, toolOverrides: overrides };
}

export function createOrgMcpRepository(db: Kysely<OrgMcpDatabase>) {
  return {
    /**
     * Every active organization the actor belongs to, with the definitions and
     * member blocks that match `serverDefIds`. One statement, so a policy write
     * committed before the call starts is always visible to it.
     */
    async policyRowsForActor(actorId: string, serverDefIds: readonly string[]): Promise<OrgMcpPolicyRows> {
      // An unmatched sentinel keeps the membership rows (usage attribution) when nothing is governable.
      const ids = sql.join((serverDefIds.length > 0 ? serverDefIds : [""]).map(id => sql`${id}`));
      const result = await sql<{ organization_id: string; definitions: unknown; member_blocked: boolean; currently_verified: boolean | null }>`
        SELECT m.organization_id, ${hasCurrentEvidence} AS currently_verified,
          COALESCE((
            SELECT json_agg(json_build_object('server_def_id', d.server_def_id, 'mode', d.mode,
              'default_tool_policy', d.default_tool_policy, 'tool_overrides', d.tool_overrides))
            FROM org_mcp_server_definitions d
            WHERE d.organization_id = m.organization_id AND d.server_def_id IN (${ids})
          ), '[]'::json) AS definitions,
          EXISTS (
            SELECT 1 FROM org_mcp_member_blocks b
            WHERE b.organization_id = m.organization_id AND b.actor_id = m.actor_id AND b.server_def_id IN (${ids})
          ) AS member_blocked
        FROM organization_memberships m
        JOIN organizations o ON o.organization_id = m.organization_id AND o.lifecycle = ${ACTIVE_ORGANIZATION_LIFECYCLE}
        WHERE m.actor_id = ${actorId} AND m.state = ${ACTIVE_MEMBERSHIP_STATE}
        ORDER BY m.organization_id
        LIMIT ${ORG_MCP_MAX_MEMBERSHIPS + 1}
      `.execute(db);
      // Every membership is read; one past the cap marks the result incomplete so the caller denies.
      return {
        truncated: result.rows.length > ORG_MCP_MAX_MEMBERSHIPS,
        rows: result.rows.slice(0, ORG_MCP_MAX_MEMBERSHIPS).map(row => ({
          organizationId: row.organization_id,
          definitions: (Array.isArray(row.definitions) ? row.definitions : []).map(definitionFromRow),
          memberBlocked: row.member_blocked === true,
          currentlyVerified: row.currently_verified === true,
        })),
      };
    },

    /**
     * Membership-free fallback: the first org (by id) that defines this server
     * or blocks this actor on it. Used only when membership data is unavailable,
     * so the caller can refuse governed servers instead of allowing them.
     */
    async governingOrgWithoutMembership(actorId: string, serverDefIds: readonly string[]): Promise<string | null> {
      if (serverDefIds.length === 0) return null;
      const ids = sql.join(serverDefIds.map(id => sql`${id}`));
      const result = await sql<{ organization_id: string }>`
        SELECT organization_id FROM (
          SELECT organization_id FROM org_mcp_server_definitions WHERE server_def_id IN (${ids})
          UNION
          SELECT organization_id FROM org_mcp_member_blocks WHERE actor_id = ${actorId} AND server_def_id IN (${ids})
        ) governing ORDER BY organization_id LIMIT 1
      `.execute(db);
      return result.rows[0]?.organization_id ?? null;
    },

    async listServerDefinitions(organizationId: string) {
      const rows = await db.selectFrom("org_mcp_server_definitions").selectAll()
        .where("organization_id", "=", organizationId).orderBy("server_def_id").limit(MAX_SERVER_DEFINITIONS).execute();
      return rows.map(row => ({ ...definitionFromRow(row), updatedAt: new Date(row.updated_at) }));
    },

    /**
     * Partial upsert. The organization row is locked first, so concurrent
     * writes in one org serialize and neither the 500-definition cap nor the
     * serialized policy budget can be overshot; an existing definition keeps
     * every field the input omits. A write that would grow the saved policies
     * past `ORG_MCP_MAX_POLICY_CHARS` is refused, so every saved state still
     * fits the connections response; a write that does not grow them always applies.
     */
    async putServerDefinition(input: {
      organizationId: string; serverDefId: string; mode?: OrgMcpServerMode; defaultToolPolicy?: OrgMcpToolPolicy;
      toolOverrides?: Record<string, OrgMcpToolPolicy>; updatedBy: string;
    }): Promise<OrgMcpPutResult> {
      return db.transaction().execute(async (trx) => {
        const organization = await trx.selectFrom("organizations").select("organization_id")
          .where("organization_id", "=", input.organizationId).forUpdate().executeTakeFirst();
        if (!organization) return "organization_missing";
        // Bounded by the definition cap and, for writes through this path, by the policy budget.
        const rows = await trx.selectFrom("org_mcp_server_definitions")
          .select(["server_def_id", "mode", "default_tool_policy", "tool_overrides"])
          .where("organization_id", "=", input.organizationId).execute();
        let otherChars = 0;
        let existing: ReturnType<typeof definitionFromRow> | undefined;
        for (const row of rows) {
          const definition = definitionFromRow(row);
          if (definition.serverDefId === input.serverDefId) existing = definition;
          else otherChars += orgMcpServerDefinitionChars(definition);
        }
        if (!existing && !input.mode) return "mode_required";
        if (!existing && rows.length >= MAX_SERVER_DEFINITIONS) return "cap_reached";
        const next = {
          serverDefId: input.serverDefId,
          mode: input.mode ?? existing!.mode,
          defaultToolPolicy: input.defaultToolPolicy ?? existing?.defaultToolPolicy ?? "allow",
          toolOverrides: input.toolOverrides ?? existing?.toolOverrides ?? {},
        };
        const nextChars = otherChars + orgMcpServerDefinitionChars(next);
        const currentChars = otherChars + (existing ? orgMcpServerDefinitionChars(existing) : 0);
        if (nextChars > ORG_MCP_MAX_POLICY_CHARS && nextChars > currentChars) return "policy_too_large";
        if (existing) {
          await trx.updateTable("org_mcp_server_definitions").set({
            ...(input.mode ? { mode: input.mode } : {}),
            ...(input.defaultToolPolicy ? { default_tool_policy: input.defaultToolPolicy } : {}),
            ...(input.toolOverrides ? { tool_overrides: JSON.stringify(input.toolOverrides) } : {}),
            updated_by: input.updatedBy, updated_at: new Date(),
          }).where("organization_id", "=", input.organizationId).where("server_def_id", "=", input.serverDefId).execute();
          return "saved";
        }
        await trx.insertInto("org_mcp_server_definitions").values({
          organization_id: input.organizationId, server_def_id: input.serverDefId, mode: next.mode,
          default_tool_policy: next.defaultToolPolicy, tool_overrides: JSON.stringify(next.toolOverrides), updated_by: input.updatedBy,
        }).execute();
        return "saved";
      });
    },

    async deleteServerDefinition(organizationId: string, serverDefId: string): Promise<void> {
      await db.deleteFrom("org_mcp_server_definitions")
        .where("organization_id", "=", organizationId).where("server_def_id", "=", serverDefId).execute();
    },

    /**
     * Idempotent. Serialized on the organization row like definitions, so the
     * per-member cap (shared with the connections response) cannot be overshot.
     */
    async blockMember(input: { organizationId: string; actorId: string; serverDefId: string; createdBy: string }): Promise<"saved" | "cap_reached" | "organization_missing"> {
      return db.transaction().execute(async (trx) => {
        const organization = await trx.selectFrom("organizations").select("organization_id")
          .where("organization_id", "=", input.organizationId).forUpdate().executeTakeFirst();
        if (!organization) return "organization_missing";
        const existing = await trx.selectFrom("org_mcp_member_blocks").select("server_def_id")
          .where("organization_id", "=", input.organizationId).where("actor_id", "=", input.actorId)
          .where("server_def_id", "=", input.serverDefId).executeTakeFirst();
        if (existing) return "saved";
        const count = await trx.selectFrom("org_mcp_member_blocks").select(eb => eb.fn.countAll<number>().as("count"))
          .where("organization_id", "=", input.organizationId).where("actor_id", "=", input.actorId).executeTakeFirstOrThrow();
        if (Number(count.count) >= ORG_MCP_MAX_MEMBER_BLOCKS) return "cap_reached";
        await trx.insertInto("org_mcp_member_blocks").values({
          organization_id: input.organizationId, actor_id: input.actorId, server_def_id: input.serverDefId, created_by: input.createdBy,
        }).onConflict(conflict => conflict.columns(["organization_id", "actor_id", "server_def_id"]).doNothing()).execute();
        return "saved";
      });
    },

    async unblockMember(input: { organizationId: string; actorId: string; serverDefId: string }): Promise<void> {
      await db.deleteFrom("org_mcp_member_blocks").where("organization_id", "=", input.organizationId)
        .where("actor_id", "=", input.actorId).where("server_def_id", "=", input.serverDefId).execute();
    },

    /**
     * Every block for one bounded member page. Blocks are capped per member when
     * written, so members × that cap covers the page exactly: a row cap shared by
     * the page would hide later members' blocks while they are still enforced.
     */
    async listMemberBlocks(organizationId: string, actorIds: readonly string[]): Promise<Map<string, string[]>> {
      const blocks = new Map<string, string[]>();
      if (actorIds.length === 0) return blocks;
      if (actorIds.length > ORG_MCP_CONNECTIONS_PAGE_LIMIT) throw new RangeError("member page too large");
      const rows = await db.selectFrom("org_mcp_member_blocks").select(["actor_id", "server_def_id"])
        .where("organization_id", "=", organizationId).where("actor_id", "in", [...actorIds])
        .orderBy("actor_id").orderBy("server_def_id").limit(actorIds.length * ORG_MCP_MAX_MEMBER_BLOCKS).execute();
      for (const row of rows) blocks.set(row.actor_id, [...(blocks.get(row.actor_id) ?? []), row.server_def_id]);
      return blocks;
    },

    /** Connection metadata only: the credential column is never selected. */
    async listConnections(actorIds: readonly string[]): Promise<OrgMcpConnectionRow[]> {
      if (actorIds.length === 0) return [];
      const rows = await db.selectFrom("custom_mcp_servers as s").innerJoin("users as u", "u.id", "s.user_id")
        .select(["u.clerk_id", "s.id", "s.name", "s.url", "s.status", "s.enabled", "s.created_at"])
        .where("u.clerk_id", "in", [...actorIds])
        .orderBy("u.clerk_id").orderBy("s.created_at").orderBy("s.id").limit(MAX_CONNECTION_ROWS).execute();
      return rows.map(row => ({ actorId: row.clerk_id, connectionId: row.id, name: row.name, url: row.url,
        status: row.status, enabled: row.enabled, connectedAt: new Date(row.created_at) }));
    },

    /** Last use attributed to this organization only; personal use elsewhere stays invisible. */
    async lastUsedByConnection(organizationId: string, connectionIds: readonly string[]): Promise<Map<string, Date>> {
      const lastUsed = new Map<string, Date>();
      if (connectionIds.length === 0) return lastUsed;
      const ids = sql.join(connectionIds.map(id => sql`${id}`));
      const result = await sql<{ connection_id: string; last_used: Date | string }>`
        SELECT connection_id, max(last_used) AS last_used FROM (
          SELECT connection_id, max(occurred_at) AS last_used FROM mcp_usage_events
          WHERE org_id = ${organizationId} AND connection_id IN (${ids}) GROUP BY connection_id
          UNION ALL
          SELECT connection_id, (max(day)::timestamp AT TIME ZONE 'UTC') AS last_used FROM mcp_usage_daily
          WHERE org_id = ${organizationId} AND connection_id IN (${ids}) GROUP BY connection_id
        ) usage GROUP BY connection_id
      `.execute(db);
      for (const row of result.rows) lastUsed.set(row.connection_id, new Date(row.last_used));
      return lastUsed;
    },

    /**
     * Daily totals for current members only, newest first, capped at `limit` rows.
     * Days before the rollup marker come from `mcp_usage_daily`; days at or after
     * it (still recomputed by the rollup) come from raw `mcp_usage_events`, so a
     * recent call shows up at once and is never counted twice. Without a marker
     * nothing is rolled up yet and every row comes from raw events.
     */
    async usageAggregates(input: { organizationId: string; from: string; to: string; actorId?: string; limit: number }): Promise<OrgMcpUsageAggregate[]> {
      const result = await sql<{ day: string | Date; actor_id: string; server_key: string; tool_name: string; calls: string | number; failures: string | number }>`
        WITH marker AS (
          SELECT COALESCE((SELECT next_day FROM mcp_usage_rollup_state WHERE scope = ${MCP_USAGE_ROLLUP_SCOPE}), '-infinity'::date) AS next_day
        ), combined AS (
          SELECT d.day, d.actor_id, d.server_key, d.tool_name, d.outcome, d.call_count
          FROM mcp_usage_daily d, marker
          WHERE d.org_id = ${input.organizationId} AND d.day BETWEEN ${input.from}::date AND ${input.to}::date AND d.day < marker.next_day
          UNION ALL
          SELECT (e.occurred_at AT TIME ZONE 'UTC')::date, e.actor_id, e.server_key, e.tool_name, e.outcome, 1
          FROM mcp_usage_events e, marker
          WHERE e.org_id = ${input.organizationId}
            AND e.occurred_at >= (${input.from}::date - 1)::timestamp AT TIME ZONE 'UTC'
            AND (e.occurred_at AT TIME ZONE 'UTC')::date BETWEEN ${input.from}::date AND ${input.to}::date
            AND (e.occurred_at AT TIME ZONE 'UTC')::date >= marker.next_day
        )
        SELECT u.day, u.actor_id, u.server_key, u.tool_name,
          sum(u.call_count)::bigint AS calls,
          COALESCE(sum(u.call_count) FILTER (WHERE u.outcome <> 'ok'), 0)::bigint AS failures
        FROM combined u
        JOIN organization_memberships m ON m.organization_id = ${input.organizationId} AND m.actor_id = u.actor_id AND m.state = ${ACTIVE_MEMBERSHIP_STATE}
        JOIN organizations o ON o.organization_id = m.organization_id AND o.lifecycle = ${ACTIVE_ORGANIZATION_LIFECYCLE}
        WHERE ${hasCurrentEvidence}
          ${input.actorId ? sql`AND u.actor_id = ${input.actorId}` : sql``}
        GROUP BY u.day, u.actor_id, u.server_key, u.tool_name
        ORDER BY u.day DESC, u.actor_id, u.server_key, u.tool_name
        LIMIT ${input.limit}
      `.execute(db);
      return result.rows.map(row => ({
        day: typeof row.day === "string" ? row.day.slice(0, 10) : row.day.toISOString().slice(0, 10),
        actorId: row.actor_id, serverKey: row.server_key, toolName: row.tool_name,
        calls: Number(row.calls), failures: Number(row.failures),
      }));
    },
  };
}

export type OrgMcpRepository = ReturnType<typeof createOrgMcpRepository>;
