import { sql, type Kysely, type Transaction } from "kysely";
import { DEFAULT_SLACK_ROUTE_SWITCHES, type SlackRoute, type SlackRouteSettingsUpdate } from "@matrix-os/contracts";

/** Spec 2795 tables (migrations/messaging-v2.ts) plus the Slack tables this module reads. */
export interface SlackMessagingV2Database {
  slack_route_settings: { app_id: string; team_id: string; route_dm: boolean; route_bound: boolean; route_unbound: boolean; route_rabbit: boolean;
    connect_dm: boolean; revision: number; updated_by: string; updated_at: Date | string };
  slack_route_notices: { app_id: string; team_id: string; notice_key: string; sent_at: Date | string };
  slack_pending_replays: { event_id: string; app_id: string; team_id: string; slack_user_id: string; channel_id: string; ts: string; thread_ts: string | null;
    kind: "mention" | "direct_message"; text_cipher: string; key_id: string; reason: "unlinked" | "at_cap"; expires_at: Date | string; created_at: Date | string };
  slack_installations: { app_id: string; team_id: string; organization_id: string; installed_by: string; state: "active" | "revoked"; updated_at: Date | string };
  slack_employee_links: { app_id: string; team_id: string; slack_user_id: string; actor_id: string; organization_id: string; created_at: Date | string };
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

  async update(appId: string, teamId: string, input: SlackRouteSettingsUpdate, actorId: string):
    Promise<{ status: "ok"; settings: SlackRouteState } | { status: "conflict"; settings: SlackRouteState }> {
    const values = { route_dm: input.routes.dm, route_bound: input.routes.bound, route_unbound: input.routes.unbound, route_rabbit: input.routes.rabbit,
      connect_dm: input.connectDm, updated_by: actorId, updated_at: this.now() };
    const written = input.baseRevision === 0
      ? await this.db.insertInto("slack_route_settings").values({ app_id: appId, team_id: teamId, ...values, revision: 1 })
        .onConflict((oc) => oc.columns(["app_id", "team_id"]).doNothing()).returningAll().executeTakeFirst()
      : await this.db.updateTable("slack_route_settings").set({ ...values, revision: sql<number>`revision + 1` })
        .where("app_id", "=", appId).where("team_id", "=", teamId).where("revision", "=", input.baseRevision).returningAll().executeTakeFirst();
    if (written) return { status: "ok", settings: state(written) };
    return { status: "conflict", settings: await this.get(appId, teamId) };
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

  /** One workspace, looked up directly (never cut off by a global page). */
  async activeInstallation(appId: string, teamId: string) {
    return await this.db.selectFrom("slack_installations").select(["team_id", "organization_id", "installed_by", "state", "updated_at"])
      .where("app_id", "=", appId).where("team_id", "=", teamId).where("state", "=", "active").executeTakeFirst() ?? null;
  }

  async linkedPeople(appId: string, teamId: string): Promise<number> {
    const row = await this.db.selectFrom("slack_employee_links").select(sql<string>`count(*)::text`.as("count"))
      .where("app_id", "=", appId).where("team_id", "=", teamId).executeTakeFirstOrThrow();
    return Number(row.count);
  }

  /** Uninstall or account deletion: drop settings, notices and held messages for the workspace. */
  /** Pass `inTransaction` to purge inside the revocation's own transaction (one atomic removal). */
  async purgeWorkspace(appId: string, teamId: string, inTransaction?: Transaction<SlackMessagingV2Database>): Promise<void> {
    const purge = async (trx: Transaction<SlackMessagingV2Database>) => {
      await trx.deleteFrom("slack_pending_replays").where("app_id", "=", appId).where("team_id", "=", teamId).execute();
      await trx.deleteFrom("slack_route_notices").where("app_id", "=", appId).where("team_id", "=", teamId).execute();
      await trx.deleteFrom("slack_route_settings").where("app_id", "=", appId).where("team_id", "=", teamId).execute();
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
}
