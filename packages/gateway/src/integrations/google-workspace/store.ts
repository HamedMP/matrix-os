import { randomUUID } from "node:crypto";
import { sql, type Kysely, type Transaction } from "kysely";
import type { ConnectedServicesTable, PlatformDatabase } from "../../platform-db.js";
import { assertZoomConsentCurrent, revokeZoomConsent } from "../zoom-connect-apps/grant-fence.js";
import { isGoogleWorkspaceService, WORKSPACE_OAUTH_SERVICES, workspaceAccountId, type WorkspaceOAuthService } from "./types.js";
import { claimOutsideLinearExchange, indexLinearGrant, linearIssuance, linearRetirement,
  reserveLinearExchange, stageLinearRetirement, type LinearGrantRefs } from "../linear/retirement.js";

const workspaceServices = sql.join(WORKSPACE_OAUTH_SERVICES.map(service => sql.lit(service)));

interface PendingConsent { owner: string; encrypted: string }
interface ConsumedConsent extends PendingConsent { createdAt: Date }
interface WorkspaceGrant {
  subject: string; encrypted: string; revision: string;
  status: ConnectedServicesTable["status"]; revoking: boolean; refreshing: boolean; lostRotation: boolean; identityPending: boolean;
  revocationRotationPending: boolean;
}
interface ConsentInput {
  linearRefs?: LinearGrantRefs;
  owner: string; service: WorkspaceOAuthService; subject: string; email: string | null; label?: string; displayName?: string;
  scopes: readonly string[]; consentStartedAt?: Date; encrypt(connectionId: string): string; linearExchange?: string;
}

async function lockOwner(tx: Transaction<PlatformDatabase>, owner: string) {
  const row = await tx.selectFrom("users").select("id").where("id", "=", owner).where("status", "=", "active")
    .forUpdate().executeTakeFirst();
  if (!row) throw new Error("Integration owner unavailable");
}

/** Called in the approval transaction. A concurrent refresh or disconnect
 * can already hold the grant lock while waiting on connected_services. */
export async function lockDiscordGrantForSend(tx: Transaction<PlatformDatabase>, owner: string, id: string, revision: string) {
  const result = await sql`SELECT 1 FROM matrix_google_workspace_credentials
    WHERE user_id=${owner} AND connection_id=${id} AND service='discord' AND revision=${revision}
      AND NOT revoking AND NOT identity_pending
      AND (refresh_lease_until IS NULL OR refresh_lease_until <= clock_timestamp())
    FOR UPDATE SKIP LOCKED`.execute(tx);
  return result.rows.length === 1;
}

export function createGoogleWorkspaceStore(db: Kysely<PlatformDatabase>) {
  return {
    ...linearIssuance(db),
    retireLinear: linearRetirement(db),
    async reserveLinearExchange(owner: string, sameClient: (id: string, encrypted: string) => boolean) {
      return db.transaction().execute(async tx => {
        await lockOwner(tx, owner);
        return reserveLinearExchange(tx, owner, sameClient);
      });
    },
    async cancelLinearExchange(owner: string, revision: string) {
      await sql`DELETE FROM matrix_linear_exchange_leases WHERE user_id=${owner} AND revision=${revision} AND issued IS NULL`.execute(db);
    },
    async migrate() {
      await db.transaction().execute(async tx => {
        await sql`SELECT pg_advisory_xact_lock(731111105)`.execute(tx);
        await sql`CREATE TABLE IF NOT EXISTS matrix_google_workspace_consent (
          state_hash TEXT PRIMARY KEY, user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          encrypted TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL, expires_at TIMESTAMPTZ NOT NULL
        )`.execute(tx);
        await sql`CREATE INDEX IF NOT EXISTS matrix_google_workspace_owner_consent
          ON matrix_google_workspace_consent(user_id, created_at DESC)`.execute(tx);
        await sql`CREATE INDEX IF NOT EXISTS matrix_google_workspace_consent_expiry
          ON matrix_google_workspace_consent(expires_at)`.execute(tx);
        // Subject leases survive a disconnect and relink while a create is still in flight.
        await sql`CREATE TABLE IF NOT EXISTS matrix_google_contacts_creates (
          subject_hash TEXT PRIMARY KEY, claim UUID NOT NULL, expires_at TIMESTAMPTZ NOT NULL
        )`.execute(tx);
        await sql`CREATE TABLE IF NOT EXISTS matrix_google_workspace_credentials (
          connection_id UUID PRIMARY KEY REFERENCES connected_services(id) ON DELETE CASCADE,
          user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          service TEXT NOT NULL CONSTRAINT matrix_google_workspace_credentials_service_check_v2
            CHECK (service IN (${workspaceServices})),
          subject TEXT NOT NULL, encrypted TEXT NOT NULL, revision UUID NOT NULL,
          revoking BOOLEAN NOT NULL DEFAULT FALSE,
          UNIQUE(user_id, service, subject)
        )`.execute(tx);
        await sql`ALTER TABLE matrix_google_workspace_credentials ADD COLUMN IF NOT EXISTS identity_pending BOOLEAN NOT NULL DEFAULT FALSE`.execute(tx);
        await sql`ALTER TABLE matrix_google_workspace_credentials ADD COLUMN IF NOT EXISTS revocation_rotation_pending BOOLEAN`.execute(tx);
        await sql`UPDATE matrix_google_workspace_credentials SET revocation_rotation_pending=revoking
          WHERE revocation_rotation_pending IS NULL`.execute(tx);
        await sql`ALTER TABLE matrix_google_workspace_credentials
          ALTER COLUMN revocation_rotation_pending SET DEFAULT FALSE,
          ALTER COLUMN revocation_rotation_pending SET NOT NULL`.execute(tx);
        const existing = await sql<{ definition: string }>`SELECT pg_get_constraintdef(oid) AS definition FROM pg_constraint
          WHERE conrelid = 'matrix_google_workspace_credentials'::regclass
            AND conname = 'matrix_google_workspace_credentials_service_check_v2' AND contype = 'c'
            AND conkey = ARRAY[(SELECT attnum FROM pg_attribute
              WHERE attrelid = 'matrix_google_workspace_credentials'::regclass AND attname = 'service' AND NOT attisdropped)]`.execute(tx);
        const definition = existing.rows[0]?.definition ?? "";
        // Preserve the service literals installed by other versions of this migration.
        const existingServices = Array.from(definition.matchAll(/'([a-z0-9][a-z0-9_-]{0,62})'/g), match => match[1]!);
        const additions = WORKSPACE_OAUTH_SERVICES.filter(service => !existingServices.includes(service));
        if (additions.length > 0) {
          const widenedServices = sql.join([...existingServices, ...additions].map(service => sql.lit(service)));
          // Keep the name known to older releases so rollback leaves the wider constraint in place.
          await sql`ALTER TABLE matrix_google_workspace_credentials
            DROP CONSTRAINT IF EXISTS matrix_google_workspace_credentials_service_check_v2,
            DROP CONSTRAINT IF EXISTS matrix_google_workspace_credentials_service_check,
            ADD CONSTRAINT matrix_google_workspace_credentials_service_check_v2
              CHECK (service IN (${widenedServices}))`.execute(tx);
        }
        await sql`CREATE TABLE IF NOT EXISTS matrix_linear_exchange_leases (
          user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE, revision UUID NOT NULL, expires_at TIMESTAMPTZ NOT NULL
        )`.execute(tx);
        await sql`ALTER TABLE matrix_linear_exchange_leases ADD COLUMN IF NOT EXISTS issued TEXT`.execute(tx);
        await sql`ALTER TABLE matrix_google_workspace_credentials ADD COLUMN IF NOT EXISTS linear_refs TEXT[]`.execute(tx);
        await sql`ALTER TABLE matrix_google_workspace_credentials
          ADD COLUMN IF NOT EXISTS linear_rotation_pending BOOLEAN NOT NULL DEFAULT FALSE`.execute(tx);
        await sql`CREATE INDEX IF NOT EXISTS matrix_linear_grant_refs ON matrix_google_workspace_credentials
          USING gin (linear_refs) WHERE service='linear'`.execute(tx);
        await sql`ALTER TABLE matrix_google_workspace_credentials
          ADD COLUMN IF NOT EXISTS linear_pending_revocations TEXT[] NOT NULL DEFAULT '{}'`.execute(tx);
        await sql`ALTER TABLE matrix_google_workspace_credentials ADD COLUMN IF NOT EXISTS revoke_lease_until TIMESTAMPTZ`.execute(tx);
        await sql`ALTER TABLE matrix_google_workspace_credentials ADD COLUMN IF NOT EXISTS refresh_lease_until TIMESTAMPTZ`.execute(tx);
        await sql`ALTER TABLE matrix_google_workspace_credentials ADD COLUMN IF NOT EXISTS linear_rotation_until TIMESTAMPTZ`.execute(tx);
        // Older writers set a 30-second lease at dispatch. Never restart their recovery clock at migration.
        await sql`UPDATE matrix_google_workspace_credentials
          SET linear_rotation_until=COALESCE(refresh_lease_until + interval '29 minutes 30 seconds', '-infinity'::timestamptz)
          WHERE service='linear' AND linear_rotation_pending AND linear_rotation_until IS NULL`.execute(tx);
        await sql`ALTER TABLE matrix_google_workspace_credentials
          DROP CONSTRAINT IF EXISTS matrix_workspace_oauth_service_check`.execute(tx);
        await sql`ALTER TABLE matrix_google_workspace_credentials ADD COLUMN IF NOT EXISTS authorization_started_at TIMESTAMPTZ`.execute(tx);
        await sql`CREATE TABLE IF NOT EXISTS matrix_zoom_deauthorization (
          subject_hash TEXT PRIMARY KEY, deauthorized_at TIMESTAMPTZ NOT NULL, expires_at TIMESTAMPTZ NOT NULL
        )`.execute(tx);
        await sql`CREATE INDEX IF NOT EXISTS matrix_zoom_deauthorization_expiry ON matrix_zoom_deauthorization(expires_at)`.execute(tx);
        // A provider can revoke a subject's entire app grant. Different owners must never share it.
        await sql`CREATE UNIQUE INDEX IF NOT EXISTS matrix_google_workspace_subject_grant
          ON matrix_google_workspace_credentials(service, subject)`.execute(tx);
      });
    },
    async saveConsent(input: PendingConsent & { hash: string; now: Date; expiresAt: Date }) {
      await db.transaction().execute(async tx => {
        await lockOwner(tx, input.owner);
        await sql`DELETE FROM matrix_google_workspace_consent WHERE user_id = ${input.owner} AND (
          expires_at <= ${input.now} OR state_hash IN (
            SELECT state_hash FROM matrix_google_workspace_consent WHERE user_id = ${input.owner}
            ORDER BY created_at DESC, state_hash DESC OFFSET 7
          )
        )`.execute(tx);
        await sql`INSERT INTO matrix_google_workspace_consent (state_hash,user_id,encrypted,created_at,expires_at)
          VALUES (${input.hash},${input.owner},${input.encrypted},${input.now},${input.expiresAt})`.execute(tx);
      });
    },
    async inspectConsent(hash: string, owner: string, now: Date) {
      const rows = await sql<PendingConsent>`SELECT user_id AS owner, encrypted FROM matrix_google_workspace_consent
        WHERE state_hash=${hash} AND user_id=${owner} AND expires_at>${now}`.execute(db);
      return rows.rows[0] ?? null;
    },
    async bindConsentTenant(hash: string, owner: string, now: Date, prior: string, encrypted: string) {
      const result = await sql`UPDATE matrix_google_workspace_consent SET encrypted=${encrypted}
        WHERE state_hash=${hash} AND user_id=${owner} AND expires_at>${now} AND encrypted=${prior} RETURNING state_hash`.execute(db);
      return result.rows.length === 1;
    },
    async consumeConsent(hash: string, now: Date) {
      const rows = await sql<ConsumedConsent>`DELETE FROM matrix_google_workspace_consent
        WHERE state_hash=${hash} AND expires_at>${now} RETURNING user_id AS owner, encrypted, created_at AS "createdAt"`.execute(db);
      return rows.rows[0] ?? null;
    },
    async sweepConsent(now: Date) {
      await db.transaction().execute(async tx => {
        await sql`DELETE FROM matrix_google_workspace_consent WHERE state_hash IN (
          SELECT state_hash FROM matrix_google_workspace_consent WHERE expires_at <= ${now} ORDER BY expires_at LIMIT 500
        )`.execute(tx);
        await sql`DELETE FROM matrix_google_contacts_creates WHERE expires_at <= clock_timestamp()`.execute(tx);
      });
    },
    async tryClaimContactCreate(subjectHash: string) {
      const claim = randomUUID();
      // Keep the 10s provider deadline inside the lease without holding a DB connection during IO.
      const result = await sql`INSERT INTO matrix_google_contacts_creates (subject_hash, claim, expires_at)
        VALUES (${subjectHash}, ${claim}, clock_timestamp() + interval '30 seconds')
        ON CONFLICT (subject_hash) DO UPDATE SET claim=EXCLUDED.claim, expires_at=EXCLUDED.expires_at
          WHERE matrix_google_contacts_creates.expires_at <= clock_timestamp()
        RETURNING claim`.execute(db);
      if (!result.rows.length) return null;
      return async () => {
        await sql`DELETE FROM matrix_google_contacts_creates
          WHERE subject_hash=${subjectHash} AND claim=${claim}`.execute(db);
      };
    },
    async sweepZoomDeauthorizations(now: Date) {
      await sql`DELETE FROM matrix_zoom_deauthorization WHERE subject_hash IN (
        SELECT subject_hash FROM matrix_zoom_deauthorization WHERE expires_at <= ${now} ORDER BY expires_at LIMIT 500
      )`.execute(db);
    },
    async deauthorizeZoom(subject: string, deauthorizedAt: Date) {
      await revokeZoomConsent(db, subject, deauthorizedAt);
    },
    async connect(input: ConsentInput): Promise<ConnectedServicesTable> {
      return db.transaction().execute(async tx => {
        await lockOwner(tx, input.owner);
        if (input.service === "linear") {
          if (!input.linearExchange) throw new Error("Missing integration exchange");
          const lease = await sql`DELETE FROM matrix_linear_exchange_leases
            WHERE user_id=${input.owner} AND revision=${input.linearExchange} AND issued IS NOT NULL AND expires_at > clock_timestamp()
            RETURNING user_id`.execute(tx);
          if (!lease.rows.length) throw new Error("Integration exchange expired");
        }
        if (input.service === "zoom") {
          if (!input.consentStartedAt) throw new Error("Integration authorization unavailable");
          await assertZoomConsentCurrent(tx, input.subject, input.consentStartedAt);
        }
        const current = await sql<{ id: string; revoking: boolean; refreshing: boolean }>`SELECT connection_id AS id, revoking,
          (linear_rotation_pending OR COALESCE(refresh_lease_until > clock_timestamp(), FALSE)) AS refreshing
          FROM matrix_google_workspace_credentials WHERE user_id = ${input.owner} AND service = ${input.service}
            AND subject = ${input.subject} FOR UPDATE`.execute(tx);
        const prior = current.rows[0];
        if (prior?.revoking || prior?.refreshing) throw new Error("Integration operation pending");
        const id = prior?.id ?? randomUUID();
        if (prior && input.service === "linear") await stageLinearRetirement(tx, input.owner, id);
        const changes = {
          account_email: input.email, scopes: [...input.scopes], status: "active" as const, connected_at: sql<Date>`now()`,
          ...(input.label !== undefined ? { account_label: input.label } : {}),
        };
        const row = prior
          ? await tx.updateTable("connected_services").set(changes).where("id", "=", id).where("user_id", "=", input.owner)
            .where("pipedream_account_id", "=", workspaceAccountId(id, input.service)).where("service", "=", input.service).returningAll().executeTakeFirstOrThrow()
          : await tx.insertInto("connected_services").values({ ...changes, account_label: input.label ?? input.displayName ?? input.email ?? input.subject,
            id, user_id: input.owner, service: input.service, pipedream_account_id: workspaceAccountId(id, input.service), last_used_at: null,
          }).returningAll().executeTakeFirstOrThrow();
        await sql`INSERT INTO matrix_google_workspace_credentials (connection_id,user_id,service,subject,encrypted,revision,authorization_started_at)
          VALUES (${id},${input.owner},${input.service},${input.subject},${input.encrypt(id)},${randomUUID()},${input.consentStartedAt ?? null})
          ON CONFLICT (connection_id) DO UPDATE SET encrypted=EXCLUDED.encrypted, revision=EXCLUDED.revision,
            authorization_started_at=EXCLUDED.authorization_started_at, identity_pending=FALSE,
            linear_rotation_until=NULL`.execute(tx);
        if (input.service === "linear") await indexLinearGrant(tx, input.owner, id, input.linearRefs);
        return row;
      });
    },
    // Settings can recover or disconnect an interrupted rotation. Never add
    // these rows to the active inventory used for actions or tool discovery.
    async listExpiredDiscord(owner: string) {
      const result = await sql<ConnectedServicesTable & { refresh_pending: boolean }>`
        SELECT c.*, (w.identity_pending AND NOT w.revoking) AS refresh_pending
        FROM connected_services c JOIN matrix_google_workspace_credentials w
          ON w.connection_id=c.id AND w.user_id=c.user_id AND w.service=c.service
        WHERE c.user_id=${owner} AND c.service='discord' AND c.status='expired'
        ORDER BY c.connected_at DESC`.execute(db);
      return result.rows.filter(row => row.pipedream_account_id === workspaceAccountId(row.id, "discord"));
    },
    async getGrant(owner: string, service: WorkspaceOAuthService, id: string) {
      const result = await sql<WorkspaceGrant>`SELECT w.subject, w.encrypted, w.revision, w.revoking, c.status, w.identity_pending AS "identityPending",
        w.revocation_rotation_pending AS "revocationRotationPending",
        (NOT w.linear_rotation_pending AND w.linear_rotation_until IS NOT NULL) AS "lostRotation",
        (w.linear_rotation_pending OR COALESCE(w.refresh_lease_until > clock_timestamp(), FALSE)) AS refreshing
        FROM matrix_google_workspace_credentials w JOIN connected_services c ON c.id=w.connection_id
          AND c.service=w.service AND c.user_id=w.user_id
        WHERE w.user_id=${owner} AND w.service=${service} AND c.id=${id}
          AND c.pipedream_account_id=${workspaceAccountId(id, service)}`.execute(db);
      return result.rows[0] ?? null;
    },
    async beginRefresh(owner: string, service: WorkspaceOAuthService, id: string, revision: string) {
      const claimRevision = randomUUID();
      const claim = (executor: Kysely<PlatformDatabase>) => sql`UPDATE matrix_google_workspace_credentials
        SET revision=${claimRevision}, refresh_lease_until=clock_timestamp() + interval '30 seconds',
          linear_rotation_pending=(service='linear'),
          linear_rotation_until=CASE WHEN service='linear' THEN clock_timestamp() + interval '30 minutes' END
        WHERE connection_id=${id} AND user_id=${owner} AND service=${service} AND revision=${revision} AND NOT revoking
          AND NOT linear_rotation_pending AND linear_rotation_until IS NULL
          AND (refresh_lease_until IS NULL OR refresh_lease_until <= clock_timestamp()) RETURNING connection_id`.execute(executor);
      const result = service === "linear" ? await claimOutsideLinearExchange(db, owner, claim) : await claim(db);
      return result?.rows.length === 1 ? claimRevision : null;
    },
    async releaseRefresh(owner: string, service: WorkspaceOAuthService, id: string, revision: string) {
      await sql`UPDATE matrix_google_workspace_credentials SET refresh_lease_until=NULL, linear_rotation_pending=FALSE, linear_rotation_until=NULL
        WHERE connection_id=${id} AND user_id=${owner} AND service=${service} AND revision=${revision}`.execute(db);
    },
    async savePendingRefresh(owner: string, service: WorkspaceOAuthService, id: string, revision: string, encrypted: string) {
      return db.transaction().execute(async tx => {
        const result = await sql`UPDATE matrix_google_workspace_credentials
          SET encrypted=${encrypted}, identity_pending=TRUE
          WHERE connection_id=${id} AND user_id=${owner} AND service=${service} AND revision=${revision}
            AND NOT revoking AND refresh_lease_until > clock_timestamp() RETURNING connection_id`.execute(tx);
        if (!result.rows.length) return false;
        // The expired status blocks older runtimes from using unverified tokens.
        const connection = await tx.updateTable("connected_services").set({ status: "expired" })
          .where("id", "=", id).where("user_id", "=", owner).where("service", "=", service)
          .where("status", "!=", "revoked")
          .where("pipedream_account_id", "=", workspaceAccountId(id, service)).returning("id").executeTakeFirst();
        if (!connection) throw new Error("Integration refresh unavailable");
        return true;
      });
    },
    async refresh(owner: string, service: WorkspaceOAuthService, id: string, revision: string, encrypted: string, scopes: readonly string[],
      linearRefs?: LinearGrantRefs) {
      return db.transaction().execute(async tx => {
        const result = await sql`UPDATE matrix_google_workspace_credentials
          SET encrypted=${encrypted}, revision=${randomUUID()}, refresh_lease_until=NULL, identity_pending=FALSE
          WHERE connection_id=${id} AND user_id=${owner} AND service=${service}
            AND revision=${revision} AND NOT revoking AND NOT linear_rotation_pending
            AND (service<>'linear' OR refresh_lease_until > clock_timestamp()) RETURNING connection_id`.execute(tx);
        if (!result.rows.length) return false;
        const connection = await tx.updateTable("connected_services")
          .set({ scopes: [...scopes], status: "active" })
          .$if(service === "linear", q => q.where("status", "=", "expired"))
          .where("id", "=", id).where("user_id", "=", owner).where("service", "=", service)
          .where("status", "!=", "revoked")
          .where("pipedream_account_id", "=", workspaceAccountId(id, service)).returning("id").executeTakeFirst();
        if (!connection) throw new Error("Integration refresh unavailable");
        if (service === "linear") await indexLinearGrant(tx, owner, id, linearRefs);
        return true;
      });
    },
    async markExpired(owner: string, service: WorkspaceOAuthService, id: string, revision: string) {
      await db.transaction().execute(async tx => {
        const result = await sql`UPDATE matrix_google_workspace_credentials SET identity_pending=FALSE
          WHERE connection_id=${id} AND user_id=${owner} AND service=${service} AND revision=${revision}
            AND NOT revoking RETURNING connection_id`.execute(tx);
        if (!result.rows.length) return;
        await tx.updateTable("connected_services").set({ status: "expired" }).where("id", "=", id).where("user_id", "=", owner)
          .where("pipedream_account_id", "=", workspaceAccountId(id, service)).where("status", "=", "active").execute();
      });
    },
    async beginRevoke(owner: string, service: WorkspaceOAuthService, id: string, revision: string) {
      // A racing reconnect may have staged more cleanup since the disconnect request began.
      const claimRevision = randomUUID();
      const claim = (executor: Kysely<PlatformDatabase>) => sql`UPDATE matrix_google_workspace_credentials
        SET revoking=TRUE, revision=${claimRevision}, revoke_lease_until=clock_timestamp() + interval '30 seconds'
        WHERE connection_id=${id} AND user_id=${owner} AND service=${service} AND revision=${revision}
          AND (refresh_lease_until IS NULL OR refresh_lease_until <= clock_timestamp())
          AND NOT linear_rotation_pending
          AND (service <> 'linear' OR cardinality(linear_pending_revocations) = 0)
          AND (revoke_lease_until IS NULL OR revoke_lease_until <= clock_timestamp()) RETURNING connection_id`.execute(executor);
      // Only a successful claim fences this owner's account. Keep it visible for disconnect retries.
      const claimAndExpire = async (tx: Kysely<PlatformDatabase>) => {
        const result = await claim(tx);
        if (result.rows.length) {
          await tx.updateTable("connected_services").set({ status: "expired" })
            .where("id", "=", id).where("user_id", "=", owner).where("service", "=", service)
            .where("pipedream_account_id", "=", workspaceAccountId(id, service)).where("status", "=", "active").execute();
        }
        return result;
      };
      const result = service === "linear" ? await claimOutsideLinearExchange(db, owner, claimAndExpire)
        : isGoogleWorkspaceService(service) ? await db.transaction().execute(claimAndExpire) : await claim(db);
      return result?.rows.length === 1 ? claimRevision : null;
    },
    async setRevocationRotationPending(owner: string, service: WorkspaceOAuthService, id: string, revision: string, pending: boolean) {
      const result = await sql`UPDATE matrix_google_workspace_credentials SET revocation_rotation_pending=${pending}
        WHERE connection_id=${id} AND user_id=${owner} AND service=${service} AND revision=${revision}
          AND revoking AND revoke_lease_until > clock_timestamp() RETURNING connection_id`.execute(db);
      return result.rows.length === 1;
    },
    async saveRotatedRevocation(owner: string, service: WorkspaceOAuthService, id: string, revision: string, encrypted: string) {
      const result = await sql`UPDATE matrix_google_workspace_credentials SET encrypted=${encrypted}, revocation_rotation_pending=FALSE
        WHERE connection_id=${id} AND user_id=${owner} AND service=${service} AND revision=${revision}
          AND revoking AND revoke_lease_until > clock_timestamp() RETURNING connection_id`.execute(db);
      return result.rows.length === 1;
    },
    async remove(owner: string, service: WorkspaceOAuthService, id: string, revision: string) {
      return db.transaction().execute(async tx => {
        const result = await sql`DELETE FROM matrix_google_workspace_credentials WHERE connection_id=${id}
          AND user_id=${owner} AND service=${service} AND revision=${revision} AND revoking RETURNING connection_id`.execute(tx);
        if (!result.rows.length) return false;
        const row = await tx.deleteFrom("connected_services").where("id", "=", id).where("user_id", "=", owner)
          .where("pipedream_account_id", "=", workspaceAccountId(id, service)).returning("id").executeTakeFirst();
        if (!row) throw new Error("Integration cleanup unavailable");
        return true;
      });
    },
  };
}

export type GoogleWorkspaceStore = ReturnType<typeof createGoogleWorkspaceStore>;
