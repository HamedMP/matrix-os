/**
 * Linear agent installation and control metadata. Every write that must be
 * unique is one statement (`ON CONFLICT`, `UPDATE … WHERE … RETURNING`), so
 * concurrent callbacks, webhook retries and proxy retries stay idempotent.
 */
import { sql, type Kysely, type Selectable } from "kysely";
import type { FactoryLinearDatabase } from "./database.js";

export type LinearInstallationRow = Selectable<FactoryLinearDatabase["factory_linear_installations"]>;
export type LinearEventReceiptRow = Selectable<FactoryLinearDatabase["factory_linear_event_receipts"]>;
export type LinearActivityIntentRow = Selectable<FactoryLinearDatabase["factory_linear_activity_intents"]>;

export const LINEAR_RETENTION_MS = 24 * 60 * 60 * 1000;
export const LINEAR_OAUTH_STATE_TTL_MS = 10 * 60 * 1000;
/** Covers a token refresh plus two Linear calls at their 10 s timeouts, with margin. */
export const LINEAR_ACTIVITY_LEASE_MS = 60 * 1000;
/**
 * How long the accepting instance owns an acknowledged event: the ordering wait,
 * the 60 s relay window and three Linear calls at their 10 s timeouts, with margin.
 * After that any instance recovers it.
 */
export const LINEAR_DELIVERY_LEASE_MS = 5 * 60 * 1000;
/** Recoveries of one event (each after its holder stopped mid-delivery) before it is dropped. */
export const LINEAR_DELIVERY_MAX_ATTEMPTS = 5;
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

  /** Runs `work` in a transaction, joining the one this repository is already on. */
  private inTransaction<T>(work: (trx: Kysely<FactoryLinearDatabase>) => Promise<T>): Promise<T> {
    return this.db.isTransaction ? work(this.db) : this.db.transaction().execute(work);
  }

  /** The same repository on another executor (an admitted transaction); it never owns or closes it. */
  withExecutor(db: Kysely<FactoryLinearDatabase>): FactoryLinearRepository {
    return new FactoryLinearRepository(db, { now: this.now });
  }

  async createOAuthState(hash: string, ownerId: string): Promise<void> {
    const now = this.now();
    // The owner lock serializes the count and the insert, so parallel installs cannot pass the cap together.
    await this.inTransaction(async (trx) => {
      await sql`SELECT pg_advisory_xact_lock(hashtext(${`factory-linear-oauth:${ownerId}`}))`.execute(trx);
      const open = await trx.selectFrom("factory_linear_oauth_states").select((eb) => eb.fn.countAll<number>().as("count"))
        .where("owner_id", "=", ownerId).where("consumed_at", "is", null).where("expires_at", ">", now).executeTakeFirstOrThrow();
      if (Number(open.count) >= LINEAR_OAUTH_STATES_PER_OWNER) throw new FactoryLinearRepositoryError("capacity");
      await trx.insertInto("factory_linear_oauth_states")
        .values({ hash, owner_id: ownerId, expires_at: new Date(now.getTime() + LINEAR_OAUTH_STATE_TTL_MS), consumed_at: null })
        .execute();
    });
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
      encrypted_refresh_token: input.encryptedRefreshToken, access_expires_at: input.accessExpiresAt, state: "active", installed_at: now, updated_at: now,
    }).onConflict((conflict) => conflict.column("organization_id").doUpdateSet((eb) => ({
      owner_id: eb.ref("excluded.owner_id"), installed_by: eb.ref("excluded.installed_by"), app_user_id: eb.ref("excluded.app_user_id"),
      // A reinstall by the same owner keeps the Linear user already learned; a new owner never inherits it.
      owner_linear_user_id: sql<string | null>`CASE WHEN factory_linear_installations.owner_id = excluded.owner_id
        THEN COALESCE(excluded.owner_linear_user_id, factory_linear_installations.owner_linear_user_id)
        ELSE excluded.owner_linear_user_id END`,
      organization_name: eb.ref("excluded.organization_name"), encrypted_access_token: eb.ref("excluded.encrypted_access_token"),
      encrypted_refresh_token: eb.ref("excluded.encrypted_refresh_token"), access_expires_at: eb.ref("excluded.access_expires_at"),
      state: "active", installed_at: eb.ref("excluded.installed_at"), updated_at: eb.ref("excluded.updated_at"),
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

  /**
   * Revoke unless the workspace was (re)installed after `signedAt`, so an older
   * revocation never undoes a reinstall. Compared against `installed_at`, which
   * token refreshes leave alone (rows saved before that column use `updated_at`).
   */
  async revokeInstallation(organizationId: string, signedAt: Date): Promise<boolean> {
    const row = await this.db.updateTable("factory_linear_installations").set({ state: "revoked", updated_at: this.now() })
      .where("organization_id", "=", organizationId)
      .where((eb) => eb(eb.fn.coalesce("installed_at", "updated_at"), "<=", signedAt))
      .returning("organization_id").executeTakeFirst();
    return Boolean(row);
  }

  /**
   * True only for the first delivery of an event id. With `pending`, the same
   * statement stores the sealed event for delivery and leases it to this
   * instance, so an acknowledged event survives a crash before delivery.
   */
  async markEventSeen(organizationId: string, eventId: string, pending?: { sealedEvent: string; sessionId: string | null; ownerId: string }): Promise<boolean> {
    const now = this.now();
    const row = await this.db.insertInto("factory_linear_event_receipts")
      .values({
        organization_id: organizationId, event_id: eventId, received_at: now,
        session_id: pending?.sessionId ?? null, encrypted_event: pending?.sealedEvent ?? null, owner_id: pending?.ownerId ?? null,
        delivery_claimed_until: pending ? new Date(now.getTime() + LINEAR_DELIVERY_LEASE_MS) : null,
      })
      .onConflict((conflict) => conflict.columns(["organization_id", "event_id"]).doNothing())
      .returning("event_id").executeTakeFirst();
    return Boolean(row);
  }

  /** Delivered (or answered as unreachable): drop the sealed event, keep the dedupe receipt. */
  async completeEventDelivery(organizationId: string, eventId: string): Promise<void> {
    await this.db.updateTable("factory_linear_event_receipts").set({ encrypted_event: null, delivery_claimed_until: null })
      .where("organization_id", "=", organizationId).where("event_id", "=", eventId).execute();
  }

  /** Whether an earlier event of the same agent session is still waiting for delivery. */
  async hasEarlierPendingEvent(organizationId: string, sessionId: string, eventId: string): Promise<boolean> {
    const row = await this.db.selectFrom("factory_linear_event_receipts as earlier")
      .select("earlier.event_id")
      .where("earlier.organization_id", "=", organizationId).where("earlier.session_id", "=", sessionId)
      .where("earlier.encrypted_event", "is not", null).where("earlier.event_id", "!=", eventId)
      .where((eb) => eb("earlier.received_at", "<", eb.selectFrom("factory_linear_event_receipts as mine").select("mine.received_at")
        .where("mine.organization_id", "=", organizationId).where("mine.event_id", "=", eventId)))
      .limit(1).executeTakeFirst();
    return Boolean(row);
  }

  /**
   * Lease up to `limit` pending events whose holder stopped (lease expired),
   * oldest first. Events recovered too often are dropped with their text.
   */
  async claimPendingEvents(limit: number): Promise<LinearEventReceiptRow[]> {
    const now = this.now();
    return this.db.transaction().execute(async (trx) => {
      const dropped = await trx.updateTable("factory_linear_event_receipts").set({ encrypted_event: null, delivery_claimed_until: null })
        .where("encrypted_event", "is not", null).where("delivery_claimed_until", "<", now)
        .where("delivery_attempts", ">=", LINEAR_DELIVERY_MAX_ATTEMPTS).returning("event_id").execute();
      if (dropped.length > 0) console.warn("[factory-linear] dropped undeliverable events", dropped.length);
      const due = trx.selectFrom("factory_linear_event_receipts").select(["organization_id", "event_id"])
        .where("encrypted_event", "is not", null)
        .where((eb) => eb.or([eb("delivery_claimed_until", "is", null), eb("delivery_claimed_until", "<", now)]))
        .orderBy("received_at").limit(limit).forUpdate().skipLocked().$asTuple("organization_id", "event_id");
      const rows = await trx.updateTable("factory_linear_event_receipts")
        .set((eb) => ({ delivery_claimed_until: new Date(now.getTime() + LINEAR_DELIVERY_LEASE_MS), delivery_attempts: eb("delivery_attempts", "+", 1) }))
        .where((eb) => eb(eb.refTuple("organization_id", "event_id"), "in", due))
        .returningAll().execute();
      return rows.sort((a, b) => new Date(a.received_at).getTime() - new Date(b.received_at).getTime());
    });
  }

  /** Hand back a claimed event the forwarder could not start: due again at once, and not counted as an attempt. */
  async releaseEventClaim(organizationId: string, eventId: string): Promise<void> {
    await this.db.updateTable("factory_linear_event_receipts")
      .set((eb) => ({ delivery_claimed_until: null, delivery_attempts: sql<number>`GREATEST(${eb.ref("delivery_attempts")} - 1, 0)` }))
      .where("organization_id", "=", organizationId).where("event_id", "=", eventId).where("encrypted_event", "is not", null).execute();
  }

  /** Forget a receipt whose event was not accepted, so Linear's retry is forwarded. */
  async forgetEvent(organizationId: string, eventId: string): Promise<void> {
    await this.db.deleteFrom("factory_linear_event_receipts")
      .where("organization_id", "=", organizationId).where("event_id", "=", eventId).execute();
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

  /**
   * Give one request exclusive use of a prepared intent until the lease ends.
   * Undefined means another request holds it, or it was already sent.
   */
  async claimActivity(organizationId: string, clientMessageId: string, ownerId: string): Promise<LinearActivityIntentRow | undefined> {
    const now = this.now();
    return this.db.updateTable("factory_linear_activity_intents")
      .set({ claimed_until: new Date(now.getTime() + LINEAR_ACTIVITY_LEASE_MS) })
      .where("organization_id", "=", organizationId).where("client_message_id", "=", clientMessageId)
      .where("owner_id", "=", ownerId).where("state", "=", "prepared")
      .where((eb) => eb.or([eb("claimed_until", "is", null), eb("claimed_until", "<", now)]))
      .returningAll().executeTakeFirst();
  }

  async releaseActivity(organizationId: string, clientMessageId: string): Promise<void> {
    await this.db.updateTable("factory_linear_activity_intents").set({ claimed_until: null })
      .where("organization_id", "=", organizationId).where("client_message_id", "=", clientMessageId).where("state", "=", "prepared").execute();
  }

  async getActivity(organizationId: string, clientMessageId: string): Promise<LinearActivityIntentRow | undefined> {
    return this.db.selectFrom("factory_linear_activity_intents").selectAll()
      .where("organization_id", "=", organizationId).where("client_message_id", "=", clientMessageId).executeTakeFirst();
  }

  async recordActivitySession(organizationId: string, clientMessageId: string, sessionId: string): Promise<void> {
    await this.db.updateTable("factory_linear_activity_intents").set({ session_id: sessionId })
      .where("organization_id", "=", organizationId).where("client_message_id", "=", clientMessageId).where("session_id", "is", null).execute();
  }

  async completeActivity(organizationId: string, clientMessageId: string, activityId: string | null): Promise<void> {
    await this.db.updateTable("factory_linear_activity_intents").set({ state: "sent", activity_id: activityId, claimed_until: null })
      .where("organization_id", "=", organizationId).where("client_message_id", "=", clientMessageId).execute();
  }

  /** Retention: receipts and intents 24 h, OAuth states once expired. */
  async cleanup(): Promise<void> {
    const now = this.now();
    const cutoff = new Date(now.getTime() - LINEAR_RETENTION_MS);
    await this.db.transaction().execute(async (trx) => {
      await trx.deleteFrom("factory_linear_event_receipts").where("received_at", "<", cutoff).execute();
      await trx.deleteFrom("factory_linear_activity_intents").where("created_at", "<", cutoff).execute();
      await trx.deleteFrom("factory_linear_oauth_states").where("expires_at", "<", now).execute();
    });
  }
}
