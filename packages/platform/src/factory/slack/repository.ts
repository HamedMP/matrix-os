/**
 * Factory channel bindings and publish intents. A publish intent is claimed
 * once per (owner, clientMessageId) for 24 hours: a repeat with the same
 * content returns the first result, a repeat with other content conflicts, and
 * an attempt whose outcome is unknown is never replayed automatically.
 */
import type { Kysely } from "kysely";
import type { FactorySlackDatabase } from "./database.js";

export interface FactorySlackChannel {
  appId: string; teamId: string; channelId: string; organizationId: string;
  ownerId: string; factoryId: string; enabled: boolean; configuredBy: string;
}

export type FactorySlackPostClaim =
  | { outcome: "claimed" }
  | { outcome: "sent"; ts: string }
  | { outcome: "conflict" }
  | { outcome: "in_flight" }
  | { outcome: "unknown" };

const POST_TTL_MS = 24 * 60 * 60 * 1000;
/** A prepared intent older than this crashed mid-send; its outcome is unknown. */
const PREPARED_LEASE_MS = 60 * 1000;
const MAX_CHANNELS_PER_ORG = 50;

type ChannelRow = FactorySlackDatabase["slack_factory_channels"];

function toChannel(row: ChannelRow): FactorySlackChannel {
  return {
    appId: row.app_id, teamId: row.team_id, channelId: row.channel_id, organizationId: row.organization_id,
    ownerId: row.owner_id, factoryId: row.factory_id, enabled: row.enabled, configuredBy: row.configured_by,
  };
}

export class FactorySlackCapacityError extends Error {
  constructor() { super("Factory channel limit reached"); this.name = "FactorySlackCapacityError"; }
}

export class FactorySlackRepository {
  private readonly now: () => Date;

  constructor(private readonly db: Kysely<FactorySlackDatabase>, options: { now?: () => Date } = {}) {
    this.now = options.now ?? (() => new Date());
  }

  /**
   * Bindings that still hold authority: enabled and approved under the workspace's current, active installation.
   * Revoking or reinstalling the app bumps the generation, so earlier approvals never come back on their own.
   */
  private liveChannels() {
    return this.db.selectFrom("slack_factory_channels as c")
      .innerJoin("slack_installations as i", (join) => join.onRef("i.app_id", "=", "c.app_id").onRef("i.team_id", "=", "c.team_id")
        .onRef("i.generation", "=", "c.installation_generation").onRef("i.organization_id", "=", "c.organization_id"))
      .selectAll("c").where("i.state", "=", "active").where("c.enabled", "=", true);
  }

  /** The enabled factory channel for an inbound event, or null (today's Slack handling applies). */
  async findEnabledChannel(appId: string, teamId: string, channelId: string): Promise<FactorySlackChannel | null> {
    const row = await this.liveChannels()
      .where("c.app_id", "=", appId).where("c.team_id", "=", teamId).where("c.channel_id", "=", channelId)
      .executeTakeFirst();
    return row ? toChannel(row) : null;
  }

  /** The owner's enabled factory channel by id (publish and react authority). */
  async findOwnerChannel(appId: string, ownerId: string, channelId: string): Promise<FactorySlackChannel | null> {
    const rows = await this.liveChannels()
      .where("c.app_id", "=", appId).where("c.owner_id", "=", ownerId).where("c.channel_id", "=", channelId)
      .limit(2).execute();
    // Channel ids are unique per workspace; two workspaces with one id is ambiguous, so refuse.
    return rows.length === 1 ? toChannel(rows[0]!) : null;
  }

  /** Every binding of the organization; one approved under an earlier installation shows as disabled. */
  async listOrganizationChannels(appId: string, organizationId: string): Promise<FactorySlackChannel[]> {
    const rows = await this.db.selectFrom("slack_factory_channels as c")
      .leftJoin("slack_installations as i", (join) => join.onRef("i.app_id", "=", "c.app_id").onRef("i.team_id", "=", "c.team_id"))
      .selectAll("c").select(["i.generation as current_generation", "i.state as installation_state"])
      .where("c.app_id", "=", appId).where("c.organization_id", "=", organizationId)
      .orderBy("c.channel_id").limit(MAX_CHANNELS_PER_ORG).execute();
    return rows.map((row) => ({
      ...toChannel(row),
      enabled: row.enabled && row.installation_state === "active" && row.current_generation === row.installation_generation,
    }));
  }

  /** The organization's active installation of this app, when exactly one exists. */
  async findActiveInstallationForOrganization(appId: string, organizationId: string): Promise<{ teamId: string; generation: number } | null> {
    const rows = await this.db.selectFrom("slack_installations").select(["team_id", "generation"])
      .where("app_id", "=", appId).where("organization_id", "=", organizationId).where("state", "=", "active")
      .limit(2).execute();
    return rows.length === 1 ? { teamId: rows[0]!.team_id, generation: rows[0]!.generation } : null;
  }

  /** Upsert one binding; the per-organization cap is checked in the same transaction. */
  async saveChannel(input: FactorySlackChannel, options: { expectedInstallationGeneration: number }): Promise<boolean> {
    return this.db.transaction().execute(async (trx) => {
      const installation = await trx.selectFrom("slack_installations").select(["generation", "state", "organization_id"])
        .where("app_id", "=", input.appId).where("team_id", "=", input.teamId).forUpdate().executeTakeFirst();
      if (!installation || installation.state !== "active" || installation.organization_id !== input.organizationId
        || installation.generation !== options.expectedInstallationGeneration) return false;
      const count = await trx.selectFrom("slack_factory_channels").select((eb) => eb.fn.countAll<string>().as("count"))
        .where("app_id", "=", input.appId).where("organization_id", "=", input.organizationId)
        .where("channel_id", "!=", input.channelId).executeTakeFirst();
      if (Number(count?.count ?? 0) >= MAX_CHANNELS_PER_ORG) throw new FactorySlackCapacityError();
      const at = this.now();
      await trx.insertInto("slack_factory_channels").values({
        app_id: input.appId, team_id: input.teamId, channel_id: input.channelId, organization_id: input.organizationId,
        owner_id: input.ownerId, factory_id: input.factoryId, enabled: input.enabled, configured_by: input.configuredBy, updated_at: at,
        installation_generation: installation.generation,
      }).onConflict((conflict) => conflict.columns(["app_id", "team_id", "channel_id"]).doUpdateSet({
        organization_id: input.organizationId, owner_id: input.ownerId, factory_id: input.factoryId, enabled: input.enabled,
        configured_by: input.configuredBy, updated_at: at, installation_generation: installation.generation,
      })).execute();
      return true;
    });
  }

  async claimPost(input: { ownerId: string; clientMessageId: string; digest: string; channelId: string }): Promise<FactorySlackPostClaim> {
    return this.db.transaction().execute(async (trx) => {
      const at = this.now();
      const inserted = await trx.insertInto("slack_factory_posts").values({
        owner_id: input.ownerId, client_message_id: input.clientMessageId, digest: input.digest, channel_id: input.channelId,
        state: "prepared", message_ts: null, updated_at: at, expires_at: new Date(at.getTime() + POST_TTL_MS),
      }).onConflict((conflict) => conflict.columns(["owner_id", "client_message_id"]).doNothing()).returning("state").executeTakeFirst();
      if (inserted) return { outcome: "claimed" };
      const row = await trx.selectFrom("slack_factory_posts").selectAll()
        .where("owner_id", "=", input.ownerId).where("client_message_id", "=", input.clientMessageId).forUpdate().executeTakeFirst();
      if (!row) return { outcome: "in_flight" };
      if (row.digest !== input.digest) return { outcome: "conflict" };
      if (row.state === "sent" && row.message_ts) return { outcome: "sent", ts: row.message_ts };
      if (row.state === "prepared" && at.getTime() - new Date(row.updated_at).getTime() < PREPARED_LEASE_MS) return { outcome: "in_flight" };
      if (row.state === "prepared") {
        await trx.updateTable("slack_factory_posts").set({ state: "unknown", updated_at: at })
          .where("owner_id", "=", input.ownerId).where("client_message_id", "=", input.clientMessageId).execute();
      }
      return { outcome: "unknown" };
    });
  }

  /** `ts` null records an unknown outcome (the post may or may not exist in Slack). */
  async settlePost(ownerId: string, clientMessageId: string, ts: string | null): Promise<void> {
    await this.db.updateTable("slack_factory_posts").set({ state: ts ? "sent" : "unknown", message_ts: ts, updated_at: this.now() })
      .where("owner_id", "=", ownerId).where("client_message_id", "=", clientMessageId).where("state", "=", "prepared").execute();
  }

  /** Slack refused before publishing (429 or a failure before the send started): the caller may retry. */
  async releasePost(ownerId: string, clientMessageId: string): Promise<void> {
    await this.db.deleteFrom("slack_factory_posts")
      .where("owner_id", "=", ownerId).where("client_message_id", "=", clientMessageId).where("state", "=", "prepared").execute();
  }

  async cleanup(): Promise<number> {
    const rows = await this.db.deleteFrom("slack_factory_posts").where("expires_at", "<", this.now()).returning("client_message_id").execute();
    return rows.length;
  }
}
