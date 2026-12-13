import { randomUUID } from "node:crypto";
import { SlackUserIdSchema } from "./types.js";
import { sql, type Kysely, type Transaction } from "kysely";
import type { SlackDatabase } from "./database.js";
import { claimSlackChannelRevision, type SlackMessagingV2Database } from "./route-settings.js";
import type { SlackChannelBinding, SlackChannelBindingWrite, SlackEmployeeLink, SlackInstallation, SlackReplyDestination } from "./types.js";
import type { SlackWorkspaceSubscriptionRequest } from "@matrix-os/contracts/slack-bridge";

export class SlackRepositoryError extends Error {
  constructor(public readonly code: "conflict" | "expired" | "forbidden" | "capacity") { super("Slack request unavailable"); this.name = "SlackRepositoryError"; }
}
const RECEIPT_RETENTION_MS = 7 * 24 * 60 * 60_000;
const STATE_LIFETIME_MS = 10 * 60_000;
const MAX_INSTALLATIONS_PER_OAUTH_SNAPSHOT = 512;
const MAX_WORKSPACE_SUBSCRIBERS = 8;
export type SlackReceiptKey = { appId: string; teamId: string; eventId: string };
export type SlackReceiptClaim = { outcome: "claimed"; leaseToken: string } | { outcome: "completed" } | { outcome: "busy" } | { outcome: "conflict" };
function installation(row: SlackDatabase["slack_installations"]): SlackInstallation {
  return { appId: row.app_id, teamId: row.team_id, organizationId: row.organization_id, installedBy: row.installed_by,
    botUserId: row.bot_user_id, encryptedBotToken: row.encrypted_bot_token, generation: row.generation, state: row.state };
}
function binding(row: SlackDatabase["slack_channel_bindings"]): SlackChannelBinding {
  return { appId: row.app_id, teamId: row.team_id, channelId: row.channel_id, organizationId: row.organization_id, scopeId: row.scope_id,
    approvedOutput: row.approved_output, configuredBy: row.configured_by };
}

function workspaceSubscriptions(db: Kysely<SlackDatabase>, appId: string, teamId: string) {
  return db.selectFrom("slack_workspace_subscriptions as subscription")
    .innerJoin("slack_installations as install", join => join
      .onRef("install.app_id", "=", "subscription.app_id").onRef("install.team_id", "=", "subscription.team_id")
      .onRef("install.generation", "=", "subscription.installation_generation")
      .onRef("install.organization_id", "=", "subscription.organization_id"))
    .innerJoin("slack_employee_links as link", join => join
      .onRef("link.app_id", "=", "subscription.app_id").onRef("link.team_id", "=", "subscription.team_id")
      .onRef("link.organization_id", "=", "subscription.organization_id").onRef("link.actor_id", "=", "subscription.owner_id")
      .onRef("link.slack_user_id", "=", "subscription.slack_user_id").onRef("link.created_at", "=", "subscription.link_created_at"))
    .selectAll("subscription").where("subscription.app_id", "=", appId)
    .where("subscription.team_id", "=", teamId).where("install.state", "=", "active");
}

function workspaceSubscription(row: SlackDatabase["slack_workspace_subscriptions"]): SlackWorkspaceSubscriptionRequest {
  return {
    sourceId: row.source_id,
    source: { appId: row.app_id, teamId: row.team_id, ownerId: row.owner_id, runtimeId: row.runtime_id,
      organizationId: row.organization_id, installationGeneration: row.installation_generation,
      slackUserId: row.slack_user_id, linkCreatedAt: new Date(row.link_created_at).toISOString() },
  };
}

export type SlackLinkTransaction = <T>(actorId: string, work: (trx: Kysely<SlackDatabase>) => Promise<T>) => Promise<T>;
type OAuthOwnerBinding = { installationGeneration: number; linkCreatedAt: string };

export class SlackRepository {
  private readonly now: () => Date;
  constructor(private readonly db: Kysely<SlackDatabase>, private readonly options: { now?: () => Date; linkTransaction?: SlackLinkTransaction } = {}) { this.now = options.now ?? (() => new Date()); }

  async getInstallation(appId: string, teamId: string): Promise<SlackInstallation | null> {
    const row = await this.db.selectFrom("slack_installations").selectAll().where("app_id", "=", appId).where("team_id", "=", teamId).executeTakeFirst();
    return row ? installation(row) : null;
  }
  async saveInstallation(
    input: Omit<SlackInstallation, "generation" | "state">,
    options: { oauthStateHash?: string; ownerSlackUserId?: never } | { oauthStateHash: string; ownerSlackUserId: string } = {},
  ): Promise<OAuthOwnerBinding | undefined> {
    const { oauthStateHash, ownerSlackUserId } = options;
    const work = async (trx: Kysely<SlackDatabase>) => {
      await sql`SELECT pg_advisory_xact_lock(hashtext(${`slack-install:${input.appId}`}))`.execute(trx);
      if (oauthStateHash !== undefined) {
        // The consumed state remains a durable installation permit until this transaction closes it.
        // The target workspace is only known after Slack responds. Its captured generation
        // fences uninstall without invalidating another workspace's installation.
        const permit = await trx.deleteFrom("slack_oauth_states").where("hash", "=", oauthStateHash)
          .where("app_id", "=", input.appId).where("organization_id", "=", input.organizationId).where("actor_id", "=", input.installedBy)
          .where("consumed_at", "is not", null).where("expires_at", ">", this.now()).returning("installation_generations").executeTakeFirst();
        if (!permit?.installation_generations) throw new SlackRepositoryError("conflict");
        const current = await trx.selectFrom("slack_installations").select(["generation", "organization_id"])
          .where("app_id", "=", input.appId).where("team_id", "=", input.teamId).executeTakeFirst();
        const captured = Object.hasOwn(permit.installation_generations, input.teamId) ? permit.installation_generations[input.teamId] : undefined;
        if (current ? current.organization_id !== input.organizationId || captured !== current.generation : captured !== undefined) {
          throw new SlackRepositoryError("conflict");
        }
      }
      const saved = await trx.insertInto("slack_installations").values({ app_id: input.appId, team_id: input.teamId,
        organization_id: input.organizationId, installed_by: input.installedBy, bot_user_id: input.botUserId,
        encrypted_bot_token: input.encryptedBotToken, generation: 1, state: "active", updated_at: this.now() })
        .onConflict((oc) => oc.columns(["app_id", "team_id"]).doUpdateSet({ bot_user_id: input.botUserId,
          encrypted_bot_token: input.encryptedBotToken, installed_by: input.installedBy, state: "active", updated_at: this.now(),
          generation: sql<number>`slack_installations.generation + 1` }).where("slack_installations.organization_id", "=", input.organizationId))
        .returning("generation").executeTakeFirst();
      if (!saved) throw new SlackRepositoryError("conflict");
      if (ownerSlackUserId === undefined) return undefined;
      const linkCreatedAt = await this.saveEmployeeLink(trx, { appId: input.appId, teamId: input.teamId,
        organizationId: input.organizationId, actorId: input.installedBy, slackUserId: ownerSlackUserId });
      return { installationGeneration: saved.generation, linkCreatedAt };
    };
    if (ownerSlackUserId === undefined) return this.db.transaction().execute(work);
    if (!this.options.linkTransaction || !oauthStateHash || !SlackUserIdSchema.safeParse(ownerSlackUserId).success) {
      throw new SlackRepositoryError("forbidden");
    }
    return this.options.linkTransaction(input.installedBy, work);
  }
  /** `inTransaction` runs inside the revocation's transaction, so dependent cleanup commits (or fails) with it. */
  async revokeInstallation(appId: string, teamId: string, options: { source?: "webhook" | "administrator"; inTransaction?: (trx: Transaction<SlackDatabase>) => Promise<void> } = {}): Promise<void> {
    await this.db.transaction().execute(async (trx) => {
      await sql`SELECT pg_advisory_xact_lock(hashtext(${`slack-install:${appId}`}))`.execute(trx);
      const installed = await trx.selectFrom("slack_installations").select(["organization_id", "state"]).where("app_id", "=", appId).where("team_id", "=", teamId).executeTakeFirst();
      if (!installed) {
        // Without a recorded team/org, cancellation conservatively closes every pending app permit.
        await trx.deleteFrom("slack_oauth_states").where("app_id", "=", appId).execute();
        return;
      }
      // Duplicate provider revocations must not cancel a new reinstall attempt.
      // An explicit authorized administrator removal must cancel it, even after uninstall.
      if (installed.state === "revoked" && options.source !== "administrator") return;
      await trx.updateTable("slack_installations").set({ state: "revoked", encrypted_bot_token: "", generation: sql<number>`generation + 1`, updated_at: this.now() })
        .where("app_id", "=", appId).where("team_id", "=", teamId).execute();
      for (const table of ["slack_employee_links", "slack_channel_bindings", "slack_link_challenges"] as const) {
        await trx.deleteFrom(table).where("app_id", "=", appId).where("team_id", "=", teamId).execute();
      }
      await options.inTransaction?.(trx);
      // Incrementing this workspace's generation fences its in-flight callbacks.
      // Other workspaces' permits remain valid, including a first installation.
    });
  }
  async createOAuthState(input: { hash: string; appId: string; actorId: string; organizationId: string }): Promise<void> {
    await this.db.transaction().execute(async (trx) => {
      await sql`SELECT pg_advisory_xact_lock(hashtext(${`slack-oauth:${input.actorId}`}))`.execute(trx);
      await sql`SELECT pg_advisory_xact_lock(hashtext(${`slack-install:${input.appId}`}))`.execute(trx);
      const count = await trx.selectFrom("slack_oauth_states").select((eb) => eb.fn.countAll<number>().as("count"))
        .where("actor_id", "=", input.actorId).where("expires_at", ">", this.now()).where("consumed_at", "is", null).executeTakeFirstOrThrow();
      if (Number(count.count) >= 20) throw new SlackRepositoryError("capacity");
      const installations = await trx.selectFrom("slack_installations").select(["team_id", "generation"])
        .where("app_id", "=", input.appId).where("organization_id", "=", input.organizationId)
        .limit(MAX_INSTALLATIONS_PER_OAUTH_SNAPSHOT + 1).execute();
      if (installations.length > MAX_INSTALLATIONS_PER_OAUTH_SNAPSHOT) throw new SlackRepositoryError("capacity");
      const generations = Object.fromEntries(installations.map(row => [row.team_id, row.generation]));
      await trx.insertInto("slack_oauth_states").values({ hash: input.hash, app_id: input.appId, actor_id: input.actorId, organization_id: input.organizationId,
        installation_generations: sql`CAST(${JSON.stringify(generations)} AS JSONB)`,
        expires_at: new Date(this.now().getTime() + STATE_LIFETIME_MS), consumed_at: null }).execute();
    });
  }
  async getOAuthState(hash: string): Promise<{ appId: string; actorId: string; organizationId: string } | null> {
    const row = await this.db.selectFrom("slack_oauth_states").selectAll().where("hash", "=", hash)
      .where("app_id", "!=", "").where("installation_generations", "is not", null).where("expires_at", ">", this.now()).where("consumed_at", "is", null).executeTakeFirst();
    return row ? { appId: row.app_id, actorId: row.actor_id, organizationId: row.organization_id } : null;
  }
  async consumeOAuthState(hash: string, actorId: string): Promise<void> {
    const row = await this.db.updateTable("slack_oauth_states").set({ consumed_at: this.now() }).where("hash", "=", hash)
      .where("actor_id", "=", actorId).where("expires_at", ">", this.now()).where("consumed_at", "is", null).returning("hash").executeTakeFirst();
    if (!row) throw new SlackRepositoryError("conflict");
  }
  async createChallenge(input: { hash: string; appId: string; teamId: string; slackUserId: string }): Promise<void> {
    await this.db.transaction().execute(async (trx) => {
      const installed = await trx.selectFrom("slack_installations").selectAll().where("app_id", "=", input.appId).where("team_id", "=", input.teamId).forUpdate().executeTakeFirst();
      if (!installed || installed.state !== "active") throw new SlackRepositoryError("forbidden");
      const existing = await trx.selectFrom("slack_link_challenges").selectAll().where("hash", "=", input.hash).executeTakeFirst();
      if (existing) {
        if (existing.app_id !== input.appId || existing.team_id !== input.teamId || existing.slack_user_id !== input.slackUserId) throw new SlackRepositoryError("conflict");
        if (existing.consumed_at || new Date(existing.expires_at).getTime() <= this.now().getTime()) throw new SlackRepositoryError("expired");
        return;
      }
      const count = await trx.selectFrom("slack_link_challenges").select((eb) => eb.fn.countAll<number>().as("count"))
        .where("app_id", "=", input.appId).where("team_id", "=", input.teamId).where("slack_user_id", "=", input.slackUserId)
        .where("expires_at", ">", this.now()).where("consumed_at", "is", null).executeTakeFirstOrThrow();
      if (Number(count.count) >= 10) throw new SlackRepositoryError("capacity");
      await trx.insertInto("slack_link_challenges").values({ hash: input.hash, app_id: input.appId, team_id: input.teamId,
        slack_user_id: input.slackUserId, expires_at: new Date(this.now().getTime() + STATE_LIFETIME_MS), consumed_at: null }).execute();
    });
  }
  async getChallenge(hash: string): Promise<{ appId: string; teamId: string; slackUserId: string } | null> {
    const row = await this.db.selectFrom("slack_link_challenges").selectAll().where("hash", "=", hash)
      .where("expires_at", ">", this.now()).where("consumed_at", "is", null).executeTakeFirst();
    return row ? { appId: row.app_id, teamId: row.team_id, slackUserId: row.slack_user_id } : null;
  }
  async completeLink(input: { hash: string; actorId: string; organizationId: string }): Promise<void> {
    const work = async (trx: Kysely<SlackDatabase>) => {
      const preview = await trx.selectFrom("slack_link_challenges").selectAll().where("hash", "=", input.hash).executeTakeFirst();
      if (!preview) throw new SlackRepositoryError("conflict");
      // Match installation-first lock ordering in challenge creation and uninstall.
      const installed = await trx.selectFrom("slack_installations").selectAll().where("app_id", "=", preview.app_id).where("team_id", "=", preview.team_id).forUpdate().executeTakeFirst();
      if (!installed || installed.state !== "active" || installed.organization_id !== input.organizationId) throw new SlackRepositoryError("forbidden");
      const challenge = await trx.selectFrom("slack_link_challenges").selectAll().where("hash", "=", input.hash).forUpdate().executeTakeFirst();
      if (!challenge || challenge.consumed_at || new Date(challenge.expires_at).getTime() <= this.now().getTime()) throw new SlackRepositoryError("conflict");
      await this.saveEmployeeLink(trx, { appId: challenge.app_id, teamId: challenge.team_id,
        slackUserId: challenge.slack_user_id, actorId: input.actorId, organizationId: input.organizationId });
      await trx.updateTable("slack_link_challenges").set({ consumed_at: this.now() }).where("hash", "=", input.hash).execute();
    };
    if (this.options.linkTransaction) await this.options.linkTransaction(input.actorId, work);
    else await this.db.transaction().execute(work);
  }
  private async saveEmployeeLink(trx: Kysely<SlackDatabase>, link: SlackEmployeeLink): Promise<string> {
    await trx.insertInto("slack_employee_links").values({ app_id: link.appId, team_id: link.teamId,
      slack_user_id: link.slackUserId, actor_id: link.actorId, organization_id: link.organizationId, created_at: this.now() })
      .onConflict(oc => oc.doNothing()).execute();
    const saved = await trx.selectFrom("slack_employee_links").select("created_at")
      .where("app_id", "=", link.appId).where("team_id", "=", link.teamId).where("slack_user_id", "=", link.slackUserId)
      .where("actor_id", "=", link.actorId).where("organization_id", "=", link.organizationId).executeTakeFirst();
    if (!saved) throw new SlackRepositoryError("conflict");
    return new Date(saved.created_at).toISOString();
  }

  async getLink(appId: string, teamId: string, slackUserId: string): Promise<SlackEmployeeLink | null> {
    const row = await this.db.selectFrom("slack_employee_links").selectAll().where("app_id", "=", appId).where("team_id", "=", teamId).where("slack_user_id", "=", slackUserId).executeTakeFirst();
    return row ? { appId, teamId, slackUserId, actorId: row.actor_id, organizationId: row.organization_id } : null;
  }

  async getOwnerLinkCreation(input: { appId: string; teamId: string; ownerSlackId: string; organizationId: string; ownerId: string }) {
    const row = await this.db.selectFrom("slack_employee_links").select("created_at")
      .where("app_id", "=", input.appId).where("team_id", "=", input.teamId)
      .where("slack_user_id", "=", input.ownerSlackId).where("organization_id", "=", input.organizationId)
      .where("actor_id", "=", input.ownerId).executeTakeFirst();
    return row ? new Date(row.created_at).toISOString() : null;
  }

  async getLinkedOwnerWorkspace(input: { appId: string; ownerId: string; teamId?: string }) {
    let query = this.db.selectFrom("slack_installations as install")
      .innerJoin("slack_employee_links as link", join => join
        .onRef("install.app_id", "=", "link.app_id")
        .onRef("install.team_id", "=", "link.team_id")
        .onRef("install.organization_id", "=", "link.organization_id"))
      .selectAll("install").select(["link.slack_user_id", "link.created_at as link_created_at"])
      .where("install.app_id", "=", input.appId).where("install.state", "=", "active")
      .where("link.actor_id", "=", input.ownerId);
    if (input.teamId) query = query.where("install.team_id", "=", input.teamId);
    const rows = await query.limit(2).execute();
    if (rows.length !== 1) return null;
    const row = rows[0]!;
    return { installation: installation(row), slackUserId: row.slack_user_id, linkCreatedAt: new Date(row.link_created_at).toISOString() };
  }

  async registerWorkspaceSubscription({ source, sourceId }: SlackWorkspaceSubscriptionRequest,
    canReplaceRuntime?: (runtimeId: string) => Promise<boolean>): Promise<boolean> {
    return this.db.transaction().execute(async trx => {
      // Serialize capacity and generation changes on the installation row, then fence the link epoch.
      const installation = await trx.selectFrom("slack_installations").select("app_id")
        .where("app_id", "=", source.appId).where("team_id", "=", source.teamId)
        .where("organization_id", "=", source.organizationId).where("generation", "=", source.installationGeneration)
        .where("state", "=", "active").forUpdate().executeTakeFirst();
      if (!installation) return false;
      const link = await trx.selectFrom("slack_employee_links").select("actor_id")
        .where("app_id", "=", source.appId).where("team_id", "=", source.teamId)
        .where("actor_id", "=", source.ownerId).where("organization_id", "=", source.organizationId)
        .where("slack_user_id", "=", source.slackUserId).where("created_at", "=", new Date(source.linkCreatedAt))
        .forShare().executeTakeFirst();
      if (!link) return false;
      const existing = await workspaceSubscriptions(trx, source.appId, source.teamId).limit(MAX_WORKSPACE_SUBSCRIBERS + 1).execute();
      const current = existing.find(row => row.owner_id === source.ownerId);
      if (current?.runtime_id === source.runtimeId) return current.source_id === sourceId;
      if (current && !await canReplaceRuntime?.(current.runtime_id)) return false;
      if (!current && existing.length >= MAX_WORKSPACE_SUBSCRIBERS) throw new SlackRepositoryError("capacity");
      const pin = { runtime_id: source.runtimeId, organization_id: source.organizationId,
        installation_generation: source.installationGeneration, slack_user_id: source.slackUserId,
        link_created_at: new Date(source.linkCreatedAt), source_id: sourceId };
      await trx.insertInto("slack_workspace_subscriptions")
        .values({ app_id: source.appId, team_id: source.teamId, owner_id: source.ownerId, ...pin })
        .onConflict(oc => oc.columns(["app_id", "team_id", "owner_id"]).doUpdateSet(pin)).execute();
      return true;
    });
  }

  async hasWorkspaceSubscription({ source, sourceId }: SlackWorkspaceSubscriptionRequest): Promise<boolean> {
    const row = await workspaceSubscriptions(this.db, source.appId, source.teamId)
      .where("subscription.owner_id", "=", source.ownerId).where("subscription.runtime_id", "=", source.runtimeId)
      .where("subscription.organization_id", "=", source.organizationId)
      .where("subscription.installation_generation", "=", source.installationGeneration)
      .where("subscription.slack_user_id", "=", source.slackUserId).where("subscription.link_created_at", "=", new Date(source.linkCreatedAt))
      .where("subscription.source_id", "=", sourceId).executeTakeFirst();
    return Boolean(row);
  }

  async listWorkspaceSubscriptions(input: Pick<SlackInstallation, "appId" | "teamId" | "generation" | "organizationId">) {
    const rows = await workspaceSubscriptions(this.db, input.appId, input.teamId)
      .where("subscription.installation_generation", "=", input.generation)
      .where("subscription.organization_id", "=", input.organizationId)
      .orderBy("subscription.owner_id").limit(MAX_WORKSPACE_SUBSCRIBERS + 1).execute();
    if (rows.length > MAX_WORKSPACE_SUBSCRIBERS) throw new SlackRepositoryError("capacity");
    return rows.map(workspaceSubscription);
  }

  async hasThreadContextLink(input: { appId: string; teamId: string; ownerSlackId: string; organizationId: string; ownerId: string; linkCreatedAt: string }): Promise<boolean> {
    const row = await this.db.selectFrom("slack_employee_links").select("created_at")
      .where("app_id", "=", input.appId).where("team_id", "=", input.teamId)
      .where("slack_user_id", "=", input.ownerSlackId).where("organization_id", "=", input.organizationId)
      .where("actor_id", "=", input.ownerId).where("created_at", "=", new Date(input.linkCreatedAt)).executeTakeFirst();
    return Boolean(row);
  }

  async removeLink(appId: string, teamId: string, actorId: string): Promise<void> {
    await this.db.deleteFrom("slack_employee_links").where("app_id", "=", appId).where("team_id", "=", teamId).where("actor_id", "=", actorId).execute();
  }
  /** Claim the shared revision and save the binding under the same installation lock. */
  async saveChannelBinding(input: SlackChannelBinding, options: { expectedInstallationGeneration?: number; baseRevision: number }): Promise<SlackChannelBindingWrite> {
    return this.db.transaction().execute(async (trx) => {
      const installed = await trx.selectFrom("slack_installations").selectAll().where("app_id", "=", input.appId).where("team_id", "=", input.teamId).forUpdate().executeTakeFirst();
      if (!installed || installed.state !== "active" || installed.organization_id !== input.organizationId
        || (options.expectedInstallationGeneration !== undefined && installed.generation !== options.expectedInstallationGeneration)) throw new SlackRepositoryError("forbidden");
      const channels = trx as unknown as Transaction<SlackMessagingV2Database>;
      const revision = await claimSlackChannelRevision(channels, input, options.baseRevision, input.configuredBy, this.now());
      if (revision === null) {
        const route = await channels.selectFrom("slack_channel_routes").select("revision").where("app_id", "=", input.appId).where("team_id", "=", input.teamId).where("channel_id", "=", input.channelId).executeTakeFirst();
        const row = await trx.selectFrom("slack_channel_bindings").selectAll().where("app_id", "=", input.appId).where("team_id", "=", input.teamId).where("channel_id", "=", input.channelId).executeTakeFirst();
        return { status: "conflict", current: { revision: route?.revision ?? 0, binding: row ? binding(row) : null } };
      }
      await trx.insertInto("slack_channel_bindings").values({ app_id: input.appId, team_id: input.teamId, channel_id: input.channelId,
        organization_id: input.organizationId, scope_id: input.scopeId, approved_output: input.approvedOutput, configured_by: input.configuredBy, updated_at: this.now() })
        .onConflict((oc) => oc.columns(["app_id", "team_id", "channel_id"]).doUpdateSet({ scope_id: input.scopeId,
          approved_output: input.approvedOutput, configured_by: input.configuredBy, updated_at: this.now() })).execute();
      return { status: "ok", revision };
    });
  }
  async getChannelBinding(appId: string, teamId: string, channelId: string): Promise<SlackChannelBinding | null> {
    const row = await this.db.selectFrom("slack_channel_bindings").selectAll().where("app_id", "=", appId).where("team_id", "=", teamId).where("channel_id", "=", channelId).executeTakeFirst();
    return row ? binding(row) : null;
  }
  async claimEvent(key: SlackReceiptKey, digest: string, options: { replay?: boolean } = {}): Promise<SlackReceiptClaim> {
    return this.db.transaction().execute(async (trx) => {
      const now = this.now();
      const leaseToken = randomUUID();
      await trx.insertInto("slack_event_receipts").values({ app_id: key.appId, team_id: key.teamId, event_id: key.eventId,
        digest, destination_owner_id: null, destination_runtime_id: null, actor_id: null, slack_user_id: null, organization_id: null, channel_id: null, thread_ts: null, event_ts: null, scope_id: null, installation_generation: null, state: "pending", lease_token: leaseToken, lease_until: now, expires_at: new Date(now.getTime() + RECEIPT_RETENTION_MS) })
        .onConflict((oc) => oc.columns(["app_id", "team_id", "event_id"]).doNothing()).execute();
      const row = await trx.selectFrom("slack_event_receipts").selectAll().where("app_id", "=", key.appId).where("team_id", "=", key.teamId)
        .where("event_id", "=", key.eventId).forUpdate().executeTakeFirstOrThrow();
      if (row.digest !== digest) return { outcome: "conflict" };
      if (row.state === "completed" && !options.replay) return { outcome: "completed" };
      if (new Date(row.lease_until).getTime() > now.getTime()) return { outcome: "busy" };
      await trx.updateTable("slack_event_receipts").set({ state: "pending", lease_token: leaseToken, lease_until: new Date(now.getTime() + 5_000) })
        .where("app_id", "=", key.appId).where("team_id", "=", key.teamId).where("event_id", "=", key.eventId).execute();
      return { outcome: "claimed", leaseToken };
    });
  }
  /** True only when this lease still owned the receipt and settled it. */
  async settleEvent(key: SlackReceiptKey, leaseToken: string, completed: boolean): Promise<boolean> {
    const settled = await this.db.updateTable("slack_event_receipts").set({ state: completed ? "completed" : "pending", lease_until: this.now() })
      .where("app_id", "=", key.appId).where("team_id", "=", key.teamId).where("event_id", "=", key.eventId).where("lease_token", "=", leaseToken)
      .returning("event_id").executeTakeFirst();
    return Boolean(settled);
  }
  async recordDestination(key: SlackReceiptKey, leaseToken: string, destination: Omit<SlackReplyDestination, "appId" | "teamId" | "eventId">): Promise<void> {
    const row = await this.db.updateTable("slack_event_receipts").set({ destination_owner_id: destination.ownerId, destination_runtime_id: destination.runtimeId ?? null,
      actor_id: destination.actorId, slack_user_id: destination.slackUserId, organization_id: destination.organizationId,
      channel_id: destination.channelId, thread_ts: destination.threadTs, event_ts: destination.eventTs ?? null, scope_id: destination.scopeId,
      installation_generation: destination.installationGeneration }).where("app_id", "=", key.appId).where("team_id", "=", key.teamId)
      .where("event_id", "=", key.eventId).where("lease_token", "=", leaseToken).where("state", "=", "pending").where("destination_owner_id", "is", null).returning("event_id").executeTakeFirst();
    if (!row) throw new SlackRepositoryError("conflict");
  }
  async getReplyDestination(key: SlackReceiptKey): Promise<SlackReplyDestination | null> {
    return this.getEventDestination(key, false);
  }
  /** A pinned but unacknowledged delivery may recover after the home has durably committed it. */
  async getPendingReplyDestination(key: SlackReceiptKey): Promise<SlackReplyDestination | null> {
    return this.getEventDestination(key, "pending");
  }
  /** Internal retry routing only; reply endpoints still require a completed receipt. */
  async getEventDestination(key: SlackReceiptKey, includePending: boolean | "pending" = true): Promise<SlackReplyDestination | null> {
    let query = this.db.selectFrom("slack_event_receipts").selectAll().where("app_id", "=", key.appId).where("team_id", "=", key.teamId)
      .where("event_id", "=", key.eventId).where("expires_at", ">", this.now());
    if (includePending !== true) query = query.where("state", "=", includePending === "pending" ? "pending" : "completed");
    const row = await query.executeTakeFirst();
    if (!row?.destination_owner_id || !row.actor_id || !row.slack_user_id || !row.organization_id || !row.channel_id || !row.thread_ts || !row.installation_generation) return null;
    return { ...key, ...(row.destination_runtime_id ? {runtimeId:row.destination_runtime_id}:{}), ownerId: row.destination_owner_id, actorId: row.actor_id, slackUserId: row.slack_user_id, organizationId: row.organization_id,
      channelId: row.channel_id, threadTs: row.thread_ts, ...(row.event_ts ? { eventTs: row.event_ts } : {}), scopeId: row.scope_id, installationGeneration: row.installation_generation };
  }
  async claimReply(key: SlackReceiptKey, digest: string): Promise<"claimed" | "sent" | "conflict" | "unknown"> {
    return this.db.transaction().execute(async (trx) => {
      const receipt = await trx.selectFrom("slack_event_receipts").selectAll().where("app_id", "=", key.appId).where("team_id", "=", key.teamId)
        .where("event_id", "=", key.eventId).forUpdate().executeTakeFirst();
      if (!receipt || receipt.state !== "completed" || new Date(receipt.expires_at).getTime() <= this.now().getTime()) throw new SlackRepositoryError("forbidden");
      const inserted = await trx.insertInto("slack_reply_intents").values({ app_id: key.appId, team_id: key.teamId, event_id: key.eventId,
        digest, state: "prepared", delivery_ts: null, expires_at: new Date(this.now().getTime() + RECEIPT_RETENTION_MS) })
        .onConflict((oc) => oc.columns(["app_id", "team_id", "event_id"]).doNothing()).returning("event_id").executeTakeFirst();
      if (inserted) return "claimed";
      const existing = await trx.selectFrom("slack_reply_intents").selectAll().where("app_id", "=", key.appId).where("team_id", "=", key.teamId).where("event_id", "=", key.eventId).executeTakeFirstOrThrow();
      if (existing.digest !== digest) return "conflict";
      return existing.state === "sent" ? "sent" : "unknown";
    });
  }
  async getSentReply(key: SlackReceiptKey): Promise<string | null> {
    const row = await this.db.selectFrom("slack_reply_intents").select("delivery_ts").where("app_id", "=", key.appId)
      .where("team_id", "=", key.teamId).where("event_id", "=", key.eventId).where("state", "=", "sent").executeTakeFirst();
    return row?.delivery_ts ?? null;
  }
  /** Only a confirmed no-send response may release this exact prepared publication. */
  async releaseRateLimitedReply(key: SlackReceiptKey, digest: string): Promise<void> {
    await this.db.deleteFrom("slack_reply_intents").where("app_id", "=", key.appId).where("team_id", "=", key.teamId)
      .where("event_id", "=", key.eventId).where("digest", "=", digest).where("state", "=", "prepared").execute();
  }
  async settleReply(key: SlackReceiptKey, ts: string | null): Promise<void> {
    await this.db.updateTable("slack_reply_intents").set({ state: ts ? "sent" : "unknown", delivery_ts: ts })
      .where("app_id", "=", key.appId).where("team_id", "=", key.teamId).where("event_id", "=", key.eventId).where("state", "=", "prepared").execute();
  }
  /** The fixed bot/channel/event-ts/eyes identity is idempotent upstream, so prepared/unknown may retry under fresh authority. */
  async prepareReaction(key: SlackReceiptKey): Promise<"prepared" | "sent"> {
    const row = await this.db.insertInto("slack_reaction_intents").values({ app_id: key.appId, team_id: key.teamId, event_id: key.eventId, state: "prepared" })
      .onConflict((oc) => oc.columns(["app_id", "team_id", "event_id"]).doUpdateSet({ state: "prepared" }).where("slack_reaction_intents.state", "!=", "sent"))
      .returning("state").executeTakeFirst();
    return row ? "prepared" : "sent";
  }
  async settleReaction(key: SlackReceiptKey, sent: boolean): Promise<void> {
    await this.db.updateTable("slack_reaction_intents").set({ state: sent ? "sent" : "unknown" }).where("app_id", "=", key.appId)
      .where("team_id", "=", key.teamId).where("event_id", "=", key.eventId).where("state", "!=", "sent").execute();
  }
  /** Bounded recurring sweep: never buffer deleted records/content in memory. */
  async cleanup(appId?: string): Promise<void> {
    for (const table of ["slack_oauth_states", "slack_link_challenges", "slack_event_receipts"] as const) {
      const app = appId ? sql`AND app_id = ${appId}` : sql``;
      await sql`DELETE FROM ${sql.table(table)} WHERE ctid IN (
        SELECT ctid FROM ${sql.table(table)} WHERE expires_at < ${this.now()} ${app} LIMIT 1000
      )`.execute(this.db);
    }
  }
}
