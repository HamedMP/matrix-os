/**
 * Linear agent installation and control metadata. Every write that must be
 * unique is one statement (`ON CONFLICT`, `UPDATE … WHERE … RETURNING`), so
 * concurrent callbacks, webhook retries and proxy retries stay idempotent.
 */
import { sql, type Kysely, type Selectable } from "kysely";
import type { FactoryLinearDatabase } from "./database.js";

export type LinearInstallationRow = Selectable<FactoryLinearDatabase["factory_linear_installations"]>;
export type LinearActivityIntentRow = Selectable<FactoryLinearDatabase["factory_linear_activity_intents"]>;

export const LINEAR_RETENTION_MS = 24 * 60 * 60 * 1000;
export const LINEAR_OAUTH_STATE_TTL_MS = 10 * 60 * 1000;
/** Outstanding install attempts per owner. */
export const LINEAR_OAUTH_STATES_PER_OWNER = 10;

export class FactoryLinearRepositoryError extends Error {
  constructor(readonly code: "capacity" | "workspace_taken" | "state_invalid") {
    super(code);
    this.name = "FactoryLinearRepositoryError";
  }
}

export interface SaveInstallationInput {
  organizationId: string;
  organizationName: string;
  ownerId: string;
  installedBy: string;
  appUserId: string;
  /** The owner's own Linear user when it was found at install; null keeps one already learned for the same owner. */
  ownerLinearUserId?: string | null;
  encryptedAccessToken: string;
  encryptedRefreshToken: string | null;
  accessExpiresAt: Date | null;
}

export class FactoryLinearRepository {
  private readonly now: () => Date;

  constructor(private readonly db: Kysely<FactoryLinearDatabase>, options: { now?: () => Date } = {}) {
    this.now = options.now ?? (() => new Date());
  }

  async createOAuthState(hash: string, ownerId: string): Promise<void> {
    const now = this.now();
    const open = await this.db.selectFrom("factory_linear_oauth_states").select((eb) => eb.fn.countAll<number>().as("count"))
      .where("owner_id", "=", ownerId).where("consumed_at", "is", null).where("expires_at", ">", now).executeTakeFirstOrThrow();
    if (Number(open.count) >= LINEAR_OAUTH_STATES_PER_OWNER) throw new FactoryLinearRepositoryError("capacity");
    await this.db.insertInto("factory_linear_oauth_states")
      .values({ hash, owner_id: ownerId, expires_at: new Date(now.getTime() + LINEAR_OAUTH_STATE_TTL_MS), consumed_at: null })
      .execute();
  }

  /** Consume a state once, only by the owner who created it and before it expires. */
  async consumeOAuthState(hash: string, ownerId: string): Promise<boolean> {
    const now = this.now();
    const row = await this.db.updateTable("factory_linear_oauth_states").set({ consumed_at: now })
      .where("hash", "=", hash).where("owner_id", "=", ownerId).where("consumed_at", "is", null).where("expires_at", ">", now)
      .returning("hash").executeTakeFirst();
    return Boolean(row);
  }

  /**
   * Save or refresh an installation. A workspace already installed by another
   * Matrix owner (and not revoked) is refused with `workspace_taken`.
   */
  async saveInstallation(input: SaveInstallationInput): Promise<LinearInstallationRow> {
    const now = this.now();
    const row = await this.db.insertInto("factory_linear_installations").values({
      organization_id: input.organizationId, owner_id: input.ownerId, installed_by: input.installedBy, app_user_id: input.appUserId,
      owner_linear_user_id: input.ownerLinearUserId ?? null, organization_name: input.organizationName.slice(0, 200), encrypted_access_token: input.encryptedAccessToken,
      encrypted_refresh_token: input.encryptedRefreshToken, access_expires_at: input.accessExpiresAt, state: "active", updated_at: now,
    }).onConflict((conflict) => conflict.column("organization_id").doUpdateSet((eb) => ({
      owner_id: eb.ref("excluded.owner_id"), installed_by: eb.ref("excluded.installed_by"), app_user_id: eb.ref("excluded.app_user_id"),
      // A reinstall by the same owner keeps the Linear user already learned; a new owner never inherits it.
      owner_linear_user_id: sql<string | null>`CASE WHEN factory_linear_installations.owner_id = excluded.owner_id
        THEN COALESCE(excluded.owner_linear_user_id, factory_linear_installations.owner_linear_user_id)
        ELSE excluded.owner_linear_user_id END`,
      organization_name: eb.ref("excluded.organization_name"), encrypted_access_token: eb.ref("excluded.encrypted_access_token"),
      encrypted_refresh_token: eb.ref("excluded.encrypted_refresh_token"), access_expires_at: eb.ref("excluded.access_expires_at"),
      state: "active", updated_at: eb.ref("excluded.updated_at"),
    })).where((eb) => eb.or([
      eb("factory_linear_installations.owner_id", "=", eb.ref("excluded.owner_id")),
      eb("factory_linear_installations.state", "=", "revoked"),
    ]))).returningAll().executeTakeFirst();
    if (!row) throw new FactoryLinearRepositoryError("workspace_taken");
    return row;
  }

  async getInstallation(organizationId: string): Promise<LinearInstallationRow | undefined> {
    return this.db.selectFrom("factory_linear_installations").selectAll()
      .where("organization_id", "=", organizationId).where("state", "=", "active").executeTakeFirst();
  }

  async listOwnerInstallations(ownerId: string): Promise<LinearInstallationRow[]> {
    return this.db.selectFrom("factory_linear_installations").selectAll()
      .where("owner_id", "=", ownerId).where("state", "=", "active").orderBy("organization_id").limit(16).execute();
  }

  /** Store refreshed tokens only when the row still holds the token that was refreshed (no lost update). */
  async replaceTokens(organizationId: string, previousAccess: string, next: { access: string; refresh: string | null; expiresAt: Date | null }): Promise<boolean> {
    const row = await this.db.updateTable("factory_linear_installations").set({
      encrypted_access_token: next.access, encrypted_refresh_token: next.refresh, access_expires_at: next.expiresAt, updated_at: this.now(),
    }).where("organization_id", "=", organizationId).where("encrypted_access_token", "=", previousAccess)
      .returning("organization_id").executeTakeFirst();
    return Boolean(row);
  }

  /** Bind the owner's own Linear user once, only while the workspace still belongs to that owner. */
  async recordOwnerLinearUser(organizationId: string, ownerId: string, linearUserId: string): Promise<void> {
    await this.db.updateTable("factory_linear_installations").set({ owner_linear_user_id: linearUserId })
      .where("organization_id", "=", organizationId).where("owner_id", "=", ownerId).where("owner_linear_user_id", "is", null)
      .execute();
  }

  async revokeInstallation(organizationId: string): Promise<void> {
    await this.db.updateTable("factory_linear_installations").set({ state: "revoked", updated_at: this.now() })
      .where("organization_id", "=", organizationId).execute();
  }

  /** True only for the first delivery of an event id. */
  async markEventSeen(organizationId: string, eventId: string): Promise<boolean> {
    const row = await this.db.insertInto("factory_linear_event_receipts")
      .values({ organization_id: organizationId, event_id: eventId, received_at: this.now() })
      .onConflict((conflict) => conflict.columns(["organization_id", "event_id"]).doNothing())
      .returning("event_id").executeTakeFirst();
    return Boolean(row);
  }

  /** Reserve an activity intent; returns the existing row on a retry with the same key. */
  async reserveActivity(organizationId: string, clientMessageId: string, ownerId: string): Promise<{ row: LinearActivityIntentRow; fresh: boolean }> {
    const inserted = await this.db.insertInto("factory_linear_activity_intents").values({
      organization_id: organizationId, client_message_id: clientMessageId, owner_id: ownerId,
      session_id: null, activity_id: null, state: "prepared", created_at: this.now(),
    }).onConflict((conflict) => conflict.columns(["organization_id", "client_message_id"]).doNothing())
      .returningAll().executeTakeFirst();
    if (inserted) return { row: inserted, fresh: true };
    const row = await this.db.selectFrom("factory_linear_activity_intents").selectAll()
      .where("organization_id", "=", organizationId).where("client_message_id", "=", clientMessageId).executeTakeFirstOrThrow();
    return { row, fresh: false };
  }

  async recordActivitySession(organizationId: string, clientMessageId: string, sessionId: string): Promise<void> {
    await this.db.updateTable("factory_linear_activity_intents").set({ session_id: sessionId })
      .where("organization_id", "=", organizationId).where("client_message_id", "=", clientMessageId).where("session_id", "is", null).execute();
  }

  async completeActivity(organizationId: string, clientMessageId: string, activityId: string | null): Promise<void> {
    await this.db.updateTable("factory_linear_activity_intents").set({ state: "sent", activity_id: activityId })
      .where("organization_id", "=", organizationId).where("client_message_id", "=", clientMessageId).execute();
  }

  /** Retention: receipts and intents 24 h, OAuth states once expired. */
  async cleanup(): Promise<void> {
    const now = this.now();
    const cutoff = new Date(now.getTime() - LINEAR_RETENTION_MS);
    await this.db.deleteFrom("factory_linear_event_receipts").where("received_at", "<", cutoff).execute();
    await this.db.deleteFrom("factory_linear_activity_intents").where("created_at", "<", cutoff).execute();
    await this.db.deleteFrom("factory_linear_oauth_states").where("expires_at", "<", now).execute();
  }
}
