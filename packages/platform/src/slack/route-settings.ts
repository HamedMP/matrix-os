import { sql, type Kysely, type QueryExecutorProvider, type Transaction } from "kysely";
import { DEFAULT_SLACK_ROUTE_SWITCHES, type SlackRoute, type SlackRouteSettingsUpdate } from "@matrix-os/contracts";

/** Spec 2795 tables (migrations/messaging-v2.ts) plus the Slack tables this module reads. */
export interface SlackMessagingV2Database {
  slack_route_settings: { app_id: string; team_id: string; route_dm: boolean; route_bound: boolean; route_unbound: boolean; route_rabbit: boolean;
    connect_dm: boolean; revision: number; updated_by: string; updated_at: Date | string };
  slack_route_notices: { app_id: string; team_id: string; notice_key: string; sent_at: Date | string };
  slack_pending_replays: { event_id: string; app_id: string; team_id: string; slack_user_id: string; channel_id: string; ts: string; thread_ts: string | null;
    kind: "mention" | "direct_message"; text_cipher: string; key_id: string; reason: "unlinked" | "at_cap"; expires_at: Date | string; created_at: Date | string };
  slack_installations: { app_id: string; team_id: string; organization_id: string; installed_by: string; generation: number; state: "active" | "revoked"; updated_at: Date | string };
  slack_employee_links: { app_id: string; team_id: string; slack_user_id: string; actor_id: string; organization_id: string; created_at: Date | string };
  slack_channel_routes: { app_id: string; team_id: string; channel_id: string; route: "org_agent" | "disabled" | "unbound"; who_can_ask: "members" | "group"; group_id: string | null;
    revision: number; updated_by: string; updated_at: Date | string };
  slack_channel_grants: { app_id: string; team_id: string; channel_id: string; grant_id: string; access: "read" | "write"; granted_by: string; created_at: Date | string };
  slack_channel_bindings: { app_id: string; team_id: string; channel_id: string; scope_id: string; approved_output: boolean };
}
export const SLACK_GRANTS_PER_CHANNEL = 20;

/** Hold the active generation through the dependent write. Uninstall updates this same row before purging. */
export async function lockSlackInstallationGeneration(trx: QueryExecutorProvider & { readonly isTransaction: true },
  appId: string, teamId: string, generation: number): Promise<boolean> {
  const found = await sql`SELECT 1 FROM slack_installations WHERE app_id = ${appId} AND team_id = ${teamId}
    AND state = 'active' AND generation = ${generation} FOR SHARE`.execute(trx);
  return found.rows.length > 0;
}

/** What a channel write is checked against: the channel revision the admin holds and the installation generation they were authorized under. */
export type SlackChannelFence = { baseRevision: number; generation: number };
export type SlackChannelState = { route: "org_agent" | "disabled" | "unbound"; revision: number; grants: Array<{ grantId: string; access: "read" | "write" }> };
export type SlackGrantWrite = { status: "ok"; revision: number } | { status: "conflict"; current: SlackChannelState } | { status: "capacity" } | { status: "forbidden" };
class GrantCapacityReached extends Error {}

/**
 * R-X2: one revision per channel covers its route, its grants and its project binding. Claims the next
 * revision in a single statement (`baseRevision` 0 = no row yet) and returns it, or null when the caller's
 * view is stale. The claimed row stays locked until the caller's transaction ends, so the write that
 * depends on it commits with it.
 */
export async function claimSlackChannelRevision(trx: Transaction<SlackMessagingV2Database>, channel: { appId: string; teamId: string; channelId: string },
  baseRevision: number, actorId: string, at: Date): Promise<number | null> {
  const claimed = baseRevision === 0
    ? await trx.insertInto("slack_channel_routes").values({ app_id: channel.appId, team_id: channel.teamId, channel_id: channel.channelId, route: "unbound", who_can_ask: "members",
      group_id: null, revision: 1, updated_by: actorId, updated_at: at }).onConflict((oc) => oc.columns(["app_id", "team_id", "channel_id"]).doNothing()).returning("revision").executeTakeFirst()
    : await trx.updateTable("slack_channel_routes").set({ updated_by: actorId, updated_at: at, revision: sql<number>`revision + 1` })
      .where("app_id", "=", channel.appId).where("team_id", "=", channel.teamId).where("channel_id", "=", channel.channelId).where("revision", "=", baseRevision).returning("revision").executeTakeFirst();
  return claimed?.revision ?? null;
}

export interface SlackRouteState {
  routes: Record<SlackRoute, boolean>;
  connectDm: boolean;
  revision: number;
  updatedAt: string | null;
}

export const SLACK_NOTICE_WINDOW_MS = 24 * 3_600_000;

function iso(value: Date | string): string { return new Date(value).toISOString(); }
type Row = SlackMessagingV2Database["slack_route_settings"];
function state(row: Row | undefined): SlackRouteState {
  if (!row) return { routes: { ...DEFAULT_SLACK_ROUTE_SWITCHES }, connectDm: true, revision: 0, updatedAt: null };
  return { routes: { dm: row.route_dm, bound: row.route_bound, unbound: row.route_unbound, rabbit: row.route_rabbit },
    connectDm: row.connect_dm, revision: row.revision, updatedAt: iso(row.updated_at) };
}

/** R-S1, R-X2: one writer per workspace's route settings, revision-checked in the write itself. */
export class SlackRouteSettingsRepository {
  private readonly now: () => Date;
  constructor(private readonly db: Kysely<SlackMessagingV2Database>, options: { now?: () => Date } = {}) {
    this.now = options.now ?? (() => new Date());
  }

  async get(appId: string, teamId: string): Promise<SlackRouteState> {
    return state(await this.db.selectFrom("slack_route_settings").selectAll().where("app_id", "=", appId).where("team_id", "=", teamId).executeTakeFirst());
  }

  async getForInstallation(appId: string, teamId: string, generation: number): Promise<SlackRouteState | null> {
    return this.db.transaction().execute(async (trx) => {
      if (!await lockSlackInstallationGeneration(trx, appId, teamId, generation)) return null;
      return state(await trx.selectFrom("slack_route_settings").selectAll()
        .where("app_id", "=", appId).where("team_id", "=", teamId).executeTakeFirst());
    });
  }

  async update(appId: string, teamId: string, input: Omit<SlackRouteSettingsUpdate, "generation">, actorId: string, generation: number):
    Promise<{ status: "ok" | "conflict"; settings: SlackRouteState } | { status: "forbidden" }> {
    const values = { route_dm: input.routes.dm, route_bound: input.routes.bound, route_unbound: input.routes.unbound, route_rabbit: input.routes.rabbit,
      connect_dm: input.connectDm, updated_by: actorId, updated_at: this.now() };
    return this.db.transaction().execute(async (trx) => {
      if (!await lockSlackInstallationGeneration(trx, appId, teamId, generation)) return { status: "forbidden" };
      const written = input.baseRevision === 0
        ? await trx.insertInto("slack_route_settings").values({ app_id: appId, team_id: teamId, ...values, revision: 1 })
          .onConflict((oc) => oc.columns(["app_id", "team_id"]).doNothing()).returningAll().executeTakeFirst()
        : await trx.updateTable("slack_route_settings").set({ ...values, revision: sql<number>`revision + 1` })
          .where("app_id", "=", appId).where("team_id", "=", teamId).where("revision", "=", input.baseRevision).returningAll().executeTakeFirst();
      if (written) return { status: "ok", settings: state(written) };
      const current = await trx.selectFrom("slack_route_settings").selectAll().where("app_id", "=", appId).where("team_id", "=", teamId).executeTakeFirst();
      return { status: "conflict", settings: state(current) };
    });
  }

  /** True once per key per 24 h: the caller may send its fixed notice now. */
  /** Undo a claim whose send Slack refused or never confirmed, so the next message can try again. */
  async releaseNotice(appId: string, teamId: string, key: string): Promise<void> {
    await this.db.deleteFrom("slack_route_notices").where("app_id", "=", appId).where("team_id", "=", teamId).where("notice_key", "=", key.slice(0, 200)).execute();
  }

  async claimNotice(appId: string, teamId: string, key: string): Promise<boolean> {
    const now = this.now();
    const claimed = await this.db.insertInto("slack_route_notices").values({ app_id: appId, team_id: teamId, notice_key: key.slice(0, 200), sent_at: now })
      .onConflict((oc) => oc.columns(["app_id", "team_id", "notice_key"]).doUpdateSet({ sent_at: now })
        .where("slack_route_notices.sent_at", "<=", new Date(now.getTime() - SLACK_NOTICE_WINDOW_MS)))
      .returning("notice_key").executeTakeFirst();
    return Boolean(claimed);
  }

  /** One page of active workspaces after `afterTeamId`; callers page on until they have what they need. */
  async activeInstallations(appId: string, afterTeamId?: string, limit = 200) {
    return this.db.selectFrom("slack_installations").select(["team_id", "organization_id", "installed_by", "state", "updated_at"])
      .where("app_id", "=", appId).where("state", "=", "active").$if(afterTeamId !== undefined, (query) => query.where("team_id", ">", afterTeamId!))
      .orderBy("team_id").limit(Math.min(Math.max(limit, 1), 200)).execute();
  }

  async linkedPeople(appId: string, teamId: string): Promise<number> {
    const row = await this.db.selectFrom("slack_employee_links").select(sql<string>`count(*)::text`.as("count"))
      .where("app_id", "=", appId).where("team_id", "=", teamId).executeTakeFirstOrThrow();
    return Number(row.count);
  }

  async channelRoutes(appId: string, teamId: string, channelIds: string[]) {
    if (!channelIds.length) return { routes: new Map<string, SlackMessagingV2Database["slack_channel_routes"]>(), grants: new Map<string, Array<{ grantId: string; access: "read" | "write" }>>(), bound: new Set<string>() };
    const [routes, grants, bindings] = await Promise.all([
      this.db.selectFrom("slack_channel_routes").selectAll().where("app_id", "=", appId).where("team_id", "=", teamId).where("channel_id", "in", channelIds).execute(),
      this.db.selectFrom("slack_channel_grants").select(["channel_id", "grant_id", "access"]).where("app_id", "=", appId).where("team_id", "=", teamId)
        .where("channel_id", "in", channelIds).orderBy("grant_id").execute(),
      this.db.selectFrom("slack_channel_bindings").select("channel_id").where("app_id", "=", appId).where("team_id", "=", teamId)
        .where("channel_id", "in", channelIds).where("approved_output", "=", true).execute(),
    ]);
    const grantMap = new Map<string, Array<{ grantId: string; access: "read" | "write" }>>();
    for (const row of grants) grantMap.set(row.channel_id, [...(grantMap.get(row.channel_id) ?? []), { grantId: row.grant_id, access: row.access }]);
    return { routes: new Map(routes.map((row) => [row.channel_id, row])), grants: grantMap, bound: new Set(bindings.map((row) => row.channel_id)) };
  }

  async channelRoute(appId: string, teamId: string, channelId: string) {
    return this.db.selectFrom("slack_channel_routes").selectAll().where("app_id", "=", appId).where("team_id", "=", teamId).where("channel_id", "=", channelId).executeTakeFirst() ?? null;
  }

  /**
   * R-X2: revision-checked in the write. Every state, "unbound" included, is a row, so revisions never restart.
   * With `generation`, the write is also refused once the workspace was removed or reinstalled.
   */
  async setChannelRoute(appId: string, teamId: string, channelId: string, input: { route: "org_agent" | "disabled" | "unbound"; baseRevision: number }, actorId: string, generation?: number):
    Promise<"ok" | "conflict" | "forbidden"> {
    const at = this.now();
    return this.db.transaction().execute(async (trx) => {
      if (generation !== undefined && !await lockSlackInstallationGeneration(trx, appId, teamId, generation)) return "forbidden";
      const written = input.baseRevision === 0
        ? await trx.insertInto("slack_channel_routes").values({ app_id: appId, team_id: teamId, channel_id: channelId, route: input.route, who_can_ask: "members",
          group_id: null, revision: 1, updated_by: actorId, updated_at: at }).onConflict((oc) => oc.columns(["app_id", "team_id", "channel_id"]).doNothing()).returning("revision").executeTakeFirst()
        : await trx.updateTable("slack_channel_routes").set({ route: input.route, updated_by: actorId, updated_at: at, revision: sql<number>`revision + 1` })
          .where("app_id", "=", appId).where("team_id", "=", teamId).where("channel_id", "=", channelId).where("revision", "=", input.baseRevision).returning("revision").executeTakeFirst();
      return written ? "ok" : "conflict";
    });
  }

  /** The channel's route, revision and grants: what a writer with a stale view is handed back. */
  async channelState(appId: string, teamId: string, channelId: string, db: Kysely<SlackMessagingV2Database> = this.db): Promise<SlackChannelState> {
    const route = await db.selectFrom("slack_channel_routes").select(["route", "revision"]).where("app_id", "=", appId).where("team_id", "=", teamId).where("channel_id", "=", channelId).executeTakeFirst();
    const grants = await db.selectFrom("slack_channel_grants").select(["grant_id", "access"]).where("app_id", "=", appId).where("team_id", "=", teamId)
      .where("channel_id", "=", channelId).orderBy("grant_id").limit(SLACK_GRANTS_PER_CHANNEL).execute();
    return { route: route?.route ?? "unbound", revision: route?.revision ?? 0, grants: grants.map((row) => ({ grantId: row.grant_id, access: row.access })) };
  }

  /** R-X2: add or change one grant from the channel revision the admin holds. */
  async setGrant(appId: string, teamId: string, channelId: string, grantId: string, access: "read" | "write", actorId: string, fence: SlackChannelFence): Promise<SlackGrantWrite> {
    return this.writeGrants(appId, teamId, channelId, actorId, fence, async (trx) => {
      const count = await trx.selectFrom("slack_channel_grants").select(sql<string>`count(*)::text`.as("count")).where("app_id", "=", appId).where("team_id", "=", teamId)
        .where("channel_id", "=", channelId).where("grant_id", "!=", grantId).executeTakeFirstOrThrow();
      if (Number(count.count) >= SLACK_GRANTS_PER_CHANNEL) return false;
      await trx.insertInto("slack_channel_grants").values({ app_id: appId, team_id: teamId, channel_id: channelId, grant_id: grantId, access, granted_by: actorId, created_at: this.now() })
        .onConflict((oc) => oc.columns(["app_id", "team_id", "channel_id", "grant_id"]).doUpdateSet({ access, granted_by: actorId })).execute();
      return true;
    });
  }

  /** R-X2: remove one grant from the channel revision the admin holds. */
  async removeGrant(appId: string, teamId: string, channelId: string, grantId: string, actorId: string, fence: SlackChannelFence): Promise<SlackGrantWrite> {
    return this.writeGrants(appId, teamId, channelId, actorId, fence, async (trx) => {
      await trx.deleteFrom("slack_channel_grants").where("app_id", "=", appId).where("team_id", "=", teamId).where("channel_id", "=", channelId).where("grant_id", "=", grantId).execute();
      return true;
    });
  }

  /**
   * One transaction: the installation fence, the channel revision claim, then the grant write. The claimed
   * channel row stays locked to the end, so two writers at the same revision cannot both change grants.
   */
  private async writeGrants(appId: string, teamId: string, channelId: string, actorId: string, fence: SlackChannelFence,
    write: (trx: Transaction<SlackMessagingV2Database>) => Promise<boolean>): Promise<SlackGrantWrite> {
    try {
      return await this.db.transaction().execute(async (trx): Promise<SlackGrantWrite> => {
        if (!await lockSlackInstallationGeneration(trx, appId, teamId, fence.generation)) return { status: "forbidden" };
        const revision = await claimSlackChannelRevision(trx, { appId, teamId, channelId }, fence.baseRevision, actorId, this.now());
        if (revision === null) return { status: "conflict", current: await this.channelState(appId, teamId, channelId, trx) };
        // At the grant cap nothing changed, so the claimed revision is rolled back with the transaction.
        if (!await write(trx)) throw new GrantCapacityReached();
        return { status: "ok", revision };
      });
    } catch (error: unknown) {
      if (error instanceof GrantCapacityReached) return { status: "capacity" };
      throw error;
    }
  }

  /** Uninstall or account deletion: drop settings, notices and held messages for the workspace. */
  /** Pass `inTransaction` to purge inside the revocation's own transaction (one atomic removal). */
  async purgeWorkspace(appId: string, teamId: string, inTransaction?: Transaction<SlackMessagingV2Database>): Promise<void> {
    const purge = async (trx: Transaction<SlackMessagingV2Database>) => {
      await trx.deleteFrom("slack_pending_replays").where("app_id", "=", appId).where("team_id", "=", teamId).execute();
      await trx.deleteFrom("slack_route_notices").where("app_id", "=", appId).where("team_id", "=", teamId).execute();
      await trx.deleteFrom("slack_route_settings").where("app_id", "=", appId).where("team_id", "=", teamId).execute();
      await trx.deleteFrom("slack_channel_routes").where("app_id", "=", appId).where("team_id", "=", teamId).execute();
      await trx.deleteFrom("slack_channel_grants").where("app_id", "=", appId).where("team_id", "=", teamId).execute();
      await sql`DELETE FROM slack_progress_messages WHERE app_id = ${appId} AND team_id = ${teamId}`.execute(trx);
      await sql`DELETE FROM slack_interaction_prompts WHERE app_id = ${appId} AND team_id = ${teamId}`.execute(trx);
    };
    if (inTransaction) await purge(inTransaction);
    else await this.db.transaction().execute(purge);
  }

  async sweepNotices(): Promise<void> {
    const at = this.now();
    await this.db.deleteFrom("slack_route_notices").where("sent_at", "<=", new Date(at.getTime() - SLACK_NOTICE_WINDOW_MS)).execute();
    // Checklists and prompts are kept for 7 days (prompt clicks stop at 24 h), then removed.
    const cutoff = new Date(at.getTime() - 7 * 86_400_000);
    await sql`DELETE FROM slack_progress_messages WHERE created_at < ${cutoff}`.execute(this.db);
    await sql`DELETE FROM slack_interaction_prompts WHERE created_at < ${cutoff}`.execute(this.db);
  }

  /** One workspace, looked up directly (never cut off by a global page). */
  async activeInstallation(appId: string, teamId: string) {
    return await this.db.selectFrom("slack_installations").select(["team_id", "organization_id", "installed_by", "state", "updated_at", "generation"])
      .where("app_id", "=", appId).where("team_id", "=", teamId).where("state", "=", "active").executeTakeFirst() ?? null;
  }
}
