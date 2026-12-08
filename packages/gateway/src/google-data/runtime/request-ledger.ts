import { createHash } from 'node:crypto';
import { sql, type Kysely, type Transaction } from 'kysely';
import { z } from 'zod/v4';
import { GmailAppGrantSchema, googleProcessingClaimDeadline, GoogleProcessingEnvelopeSchema } from './envelope.js';

// A whole signed claim or a runtime's report: only these fields are read.
const AppGrant = z.object(GmailAppGrantSchema.pick({ ownerId: true, appId: true, grantSource: true, grantRevision: true }).shape);

const CLOCK_SKEW_MS = 5000;
const LIFETIME_MS = 30000;
const MAX_IN_FLIGHT = 64;
const SIDE_ROWS = 10000;
const STALE = sql`interval '1 hour'`;
// Transaction-scoped advisory locks. Each serializes one table's row count with its insert across every instance.
const RECEIPTS = sql`SELECT pg_advisory_xact_lock(5510357)`, NEW_LEASE = sql`SELECT pg_advisory_xact_lock(5510359)`;
const NEW_GRANT = sql`SELECT pg_advisory_xact_lock(5510360)`, NEW_ATTEMPT = sql`SELECT pg_advisory_xact_lock(5510361)`;
// A recorded send outlives any retry of it. Rows: 100000 in all and 2000 an owner, more than Gmail lets one send in a day.
const ATTEMPT_ROWS = 100000, OWNER_ATTEMPTS = 2000;
const ATTEMPT_RETENTION = sql`interval '24 hours'`;
const AttemptKey = z.string().regex(/^[a-f0-9]{64}$/), AttemptOwner = z.string().min(1).max(160);
export type GmailSendAttempt = 'claimed' | 'sent' | 'uncertain';
export class GoogleRequestLedgerError extends Error {
  constructor(readonly code: 'unavailable' | 'replay' | 'capacity' = 'unavailable') { super('Google data request unavailable'); this.name = 'GoogleRequestLedgerError'; }
}
async function guarded<T>(work: () => Promise<T>): Promise<T> {
  try { return await work(); }
  catch (error) {
    if (error instanceof GoogleRequestLedgerError) throw error;
    if (!(error instanceof z.ZodError)) console.warn('[google-data] Request ledger unavailable:', error instanceof Error ? error.name : 'UnknownError');
    throw new GoogleRequestLedgerError();
  }
}
/** Only consume a machine-signature-verified request after current policy and
 * live owner/run/runtime/generation checks. Structural validation and one-use
 * consumption do not provide any of those authorities or approve collection.
 * Signers must generate fresh UUIDs. Expired receipts are retained through skew;
 * their original envelopes remain invalid after bounded metadata deletion. */
export function createGoogleRequestLedger<DB>(db: Kysely<DB>, options: { now?: () => Date; maxRows?: number; maxRowsPerOwner?: number; maxSideRows?: number } = {}) {
  const budget = z.object({ total: z.number().int().min(1).max(100000), owner: z.number().int().min(1).max(1000),
    side: z.number().int().min(1).max(100000) }).safeParse({
    total: options.maxRows ?? 100000, owner: options.maxRowsPerOwner ?? Math.min(options.maxRows ?? 100000, 1000),
    side: options.maxSideRows ?? SIDE_ROWS,
  });
  if (!budget.success) throw new GoogleRequestLedgerError();
  // Draft leases and grant revisions: a row cap per table, and for grants per owner, since a runtime names its own sources.
  const sideRows = budget.data.side, ownerGrants = Math.min(sideRows, 256);
  const attemptRows = options.maxSideRows === undefined ? ATTEMPT_ROWS : sideRows, ownerAttempts = Math.min(attemptRows, OWNER_ATTEMPTS);
  const now = options.now ?? (() => new Date());
  let timer: ReturnType<typeof setInterval> | undefined;
  let sweeping: Promise<unknown> | undefined;
  let closed = false, active = 0;
  let idle: Promise<void> | undefined, resolveIdle: (() => void) | undefined;
  const locked = async <T>(work: (tx: Transaction<DB>) => Promise<T>, ...locks: Array<typeof RECEIPTS>) => {
    if (closed) throw new GoogleRequestLedgerError();
    if (active >= MAX_IN_FLIGHT) throw new GoogleRequestLedgerError('capacity');
    if (active++ === 0) idle = new Promise<void>(resolve => { resolveIdle = resolve; });
    try {
      return await db.transaction().execute(async tx => {
        await sql`SET LOCAL statement_timeout = '5s'`.execute(tx);
        await sql`SET LOCAL lock_timeout = '2s'`.execute(tx);
        // Serialize count, expired deletion and insert across all gateway instances.
        for (const lock of locks.length ? locks : [RECEIPTS]) await lock.execute(tx);
        return work(tx);
      });
    } finally { if (--active === 0) { resolveIdle!(); idle = undefined; resolveIdle = undefined; } }
  };
  const clock = () => {
    const at = now().getTime();
    if (!Number.isSafeInteger(at) || at < 0) throw new GoogleRequestLedgerError();
    return at;
  };
  const cleanup = () => guarded(() => locked(async tx => {
    const result = await sql`DELETE FROM google_processing_requests WHERE retained_until<=${new Date(clock())} RETURNING request_id`.execute(tx);
    // A lease or grant revision matters for about a minute. An idle deployment drops the stale ones here by
    // their indexed age, at most 1000 of each a pass, in this same transaction. The age is tested again on the
    // row being deleted: one renewed after the inner read chose it, while the delete waited for its lock, stays.
    await sql`DELETE FROM gmail_draft_locks WHERE expires_at<now()-${STALE} AND lock_key IN (
      SELECT lock_key FROM gmail_draft_locks WHERE expires_at<now()-${STALE} ORDER BY expires_at LIMIT 1000)`.execute(tx);
    await sql`DELETE FROM google_app_grant_revisions WHERE updated_at<now()-${STALE} AND (owner_id,app_id,source) IN (
      SELECT owner_id,app_id,source FROM google_app_grant_revisions WHERE updated_at<now()-${STALE} ORDER BY updated_at LIMIT 1000)`.execute(tx);
    await sql`DELETE FROM gmail_send_attempts WHERE updated_at<now()-${ATTEMPT_RETENTION} AND attempt_key IN (
      SELECT attempt_key FROM gmail_send_attempts WHERE updated_at<now()-${ATTEMPT_RETENTION} ORDER BY updated_at LIMIT 1000)`.execute(tx);
    await sql`DELETE FROM google_erased_owners WHERE erased_at<now()-${STALE} AND owner_digest IN (
      SELECT owner_digest FROM google_erased_owners WHERE erased_at<now()-${STALE} ORDER BY erased_at LIMIT 1000)`.execute(tx);
    return result.rows.length;
  }));
  return {
    async migrate() {
      await guarded(() => locked(async tx => {
        await sql`CREATE TABLE IF NOT EXISTS google_processing_requests (
          request_id UUID PRIMARY KEY,owner_id TEXT NOT NULL,claim_digest TEXT NOT NULL CHECK(claim_digest~'^[a-f0-9]{64}$'),
          consumed_at TIMESTAMPTZ NOT NULL,expires_at TIMESTAMPTZ NOT NULL,retained_until TIMESTAMPTZ NOT NULL)`.execute(tx);
        await sql`CREATE INDEX IF NOT EXISTS google_processing_request_owner ON google_processing_requests(owner_id)`.execute(tx);
        await sql`CREATE INDEX IF NOT EXISTS google_processing_request_expiry ON google_processing_requests(retained_until)`.execute(tx);
        await sql`CREATE TABLE IF NOT EXISTS gmail_draft_locks (
          lock_key TEXT PRIMARY KEY CHECK(lock_key~'^[a-f0-9]{64}$'),holder UUID NOT NULL,expires_at TIMESTAMPTZ NOT NULL)`.execute(tx);
        await sql`CREATE TABLE IF NOT EXISTS google_app_grant_revisions (
          owner_id TEXT NOT NULL,app_id TEXT NOT NULL,source UUID NOT NULL,revision BIGINT NOT NULL CHECK(revision>0),
          updated_at TIMESTAMPTZ NOT NULL,PRIMARY KEY(owner_id,app_id,source))`.execute(tx);
        await sql`CREATE INDEX IF NOT EXISTS gmail_draft_lock_expiry ON gmail_draft_locks(expires_at)`.execute(tx);
        await sql`CREATE INDEX IF NOT EXISTS google_app_grant_revision_age ON google_app_grant_revisions(updated_at)`.execute(tx);
        // One row per confirmed send of one draft version: a hash of the account, draft and message ids, the
        // platform user it belongs to, and whether Gmail's reply arrived. No mailbox content, id or address.
        await sql`CREATE TABLE IF NOT EXISTS gmail_send_attempts (
          attempt_key TEXT PRIMARY KEY CHECK(attempt_key~'^[a-f0-9]{64}$'),owner_id TEXT NOT NULL,
          state TEXT NOT NULL CHECK(state IN('dispatched','sent')),updated_at TIMESTAMPTZ NOT NULL)`.execute(tx);
        await sql`CREATE INDEX IF NOT EXISTS gmail_send_attempt_age ON gmail_send_attempts(updated_at)`.execute(tx);
        await sql`CREATE INDEX IF NOT EXISTS gmail_send_attempt_owner ON gmail_send_attempts(owner_id)`.execute(tx);
        // The owner purge leaves a digest of the owner id here for an hour, longer than any report can be in flight.
        await sql`CREATE TABLE IF NOT EXISTS google_erased_owners (
          owner_digest TEXT PRIMARY KEY CHECK(owner_digest~'^[a-f0-9]{64}$'),erased_at TIMESTAMPTZ NOT NULL)`.execute(tx);
        await sql`CREATE INDEX IF NOT EXISTS google_erased_owner_age ON google_erased_owners(erased_at)`.execute(tx);
      }));
      await cleanup();
    },
    /** Takes a free or expired lease on the database clock. A crashed holder's lease expires by itself and the
     * recurring cleanup removes it. A lease whose row exists is taken or refused in one statement, with no lock.
     * A new row is counted and inserted under the table's admission lock, so instances cannot pass the row cap
     * together; at the cap it is refused. */
    async acquireDraftLock(key: string, holder: string, leaseMs: number): Promise<boolean> {
      return guarded(async () => {
        const known = (await sql<{ taken: boolean; present: boolean }>`WITH taken AS (
          UPDATE gmail_draft_locks SET holder=${holder}::uuid,expires_at=now()+${leaseMs}*interval '1 millisecond'
          WHERE lock_key=${key} AND expires_at<=now() RETURNING 1)
          SELECT EXISTS(SELECT 1 FROM taken) AS taken,EXISTS(SELECT 1 FROM gmail_draft_locks WHERE lock_key=${key}) AS present`.execute(db)).rows[0]!;
        if (known.taken || known.present) return known.taken;
        return locked(async tx => (await sql`INSERT INTO gmail_draft_locks(lock_key,holder,expires_at)
          SELECT ${key}::text,${holder}::uuid,now()+${leaseMs}*interval '1 millisecond'
          WHERE EXISTS(SELECT 1 FROM gmail_draft_locks WHERE lock_key=${key}) OR (SELECT count(*) FROM gmail_draft_locks)<${sideRows}
          ON CONFLICT(lock_key) DO UPDATE SET holder=EXCLUDED.holder,expires_at=EXCLUDED.expires_at
          WHERE gmail_draft_locks.expires_at<=now() RETURNING holder`.execute(tx)).rows.length === 1, NEW_LEASE);
      });
    },
    async releaseDraftLock(key: string, holder: string): Promise<void> {
      await guarded(() => sql`DELETE FROM gmail_draft_locks WHERE lock_key=${key} AND holder=${holder}`.execute(db));
    },
    /** Records a confirmed send of one draft version before it is dispatched, so that version is never sent
     * twice. `claimed`: this call may send. `sent`: Gmail confirmed an earlier attempt. `uncertain`: an earlier
     * attempt was dispatched and no reply arrived. Counted and inserted under the table's admission lock; at a
     * row cap the send is refused before dispatch. Rows are kept for 24 hours. */
    async claimSendAttempt(key: string, ownerId: string): Promise<GmailSendAttempt> {
      return guarded(() => {
        AttemptKey.parse(key); AttemptOwner.parse(ownerId);
        return locked(async tx => {
          const known = (await sql<{ state: string }>`SELECT state FROM gmail_send_attempts WHERE attempt_key=${key}`.execute(tx)).rows[0];
          if (known) return known.state === 'sent' ? 'sent' : 'uncertain';
          const added = await sql`INSERT INTO gmail_send_attempts(attempt_key,owner_id,state,updated_at)
            SELECT ${key}::text,${ownerId}::text,'dispatched',now()
            WHERE (SELECT count(*) FROM gmail_send_attempts)<${attemptRows}
              AND (SELECT count(*) FROM gmail_send_attempts WHERE owner_id=${ownerId})<${ownerAttempts}
            RETURNING attempt_key`.execute(tx);
          if (!added.rows.length) throw new GoogleRequestLedgerError('capacity');
          return 'claimed';
        }, NEW_ATTEMPT);
      });
    },
    /** `sent` keeps the attempt as confirmed. Otherwise nothing reached Gmail, or Gmail refused it, and the
     * claim is dropped so the owner can send again. An attempt left as claimed stays uncertain. */
    async settleSendAttempt(key: string, sent: boolean): Promise<void> {
      await guarded(() => (sent ? sql`UPDATE gmail_send_attempts SET state='sent',updated_at=now() WHERE attempt_key=${key}`
        : sql`DELETE FROM gmail_send_attempts WHERE attempt_key=${key} AND state='dispatched'`).execute(db));
    },
    /** Records the newest app-grant revision a runtime has signed or reported, and says whether `grantRevision`
     * is still it. A row matters only while a 30 s claim and its call live; the recurring cleanup removes rows
     * idle for an hour. A row that exists takes a newer revision in one statement, with no lock, so a withdrawal
     * for a call in flight is always recorded. A new row is counted and inserted under the table's admission
     * lock, so instances cannot pass a row cap together; at a cap it is refused, and its claim with it. */
    async appGrantCurrent(value: unknown): Promise<boolean> {
      return guarded(async () => {
        const { ownerId, appId, grantSource, grantRevision } = AppGrant.parse(value);
        const known = (await sql<{ revision: string }>`UPDATE google_app_grant_revisions
          SET revision=GREATEST(revision,${grantRevision}::bigint),updated_at=now()
          WHERE owner_id=${ownerId} AND app_id=${appId} AND source=${grantSource} RETURNING revision`.execute(db)).rows[0];
        // Creating a row first takes the owner's erasure fence, shared, then reads the tombstone the platform's
        // owner purge writes while it holds that fence exclusively. A report that passed authentication before
        // the purge either commits its row before the purge deletes, or sees the tombstone and writes nothing.
        // The fence is a short database lock of its own, not the owner lock a Gmail call holds.
        const row = known ?? await locked(async tx => (await sql<{ revision: string }>`INSERT INTO google_app_grant_revisions(owner_id,app_id,source,revision,updated_at)
          SELECT ${ownerId}::text,${appId}::text,${grantSource}::uuid,${grantRevision}::bigint,now()
          WHERE NOT EXISTS(SELECT 1 FROM google_erased_owners WHERE owner_digest=${createHash('sha256').update(ownerId).digest('hex')})
            AND (EXISTS(SELECT 1 FROM google_app_grant_revisions WHERE owner_id=${ownerId} AND app_id=${appId} AND source=${grantSource})
              OR (SELECT count(*) FROM google_app_grant_revisions)<${sideRows}
                AND (SELECT count(*) FROM google_app_grant_revisions WHERE owner_id=${ownerId})<${ownerGrants})
          ON CONFLICT(owner_id,app_id,source) DO UPDATE
            SET revision=GREATEST(google_app_grant_revisions.revision,EXCLUDED.revision),updated_at=now()
          RETURNING revision`.execute(tx)).rows[0], sql`SELECT pg_advisory_xact_lock_shared(5510358,hashtext(${ownerId}))`, NEW_GRANT);
        return Number(row?.revision) === grantRevision;
      });
    },
    async consume(value: unknown): Promise<void> {
      return guarded(async () => {
        const envelope = GoogleProcessingEnvelopeSchema.parse(value);
        const digest = createHash('sha256').update(JSON.stringify(envelope)).digest('hex');
        const assertCurrent = () => {
          const at = clock();
          if (envelope.issuedAt > at + CLOCK_SKEW_MS || envelope.expiresAt <= at
            || envelope.expiresAt <= envelope.issuedAt || envelope.expiresAt - envelope.issuedAt > LIFETIME_MS
            || envelope.expiresAt > googleProcessingClaimDeadline(envelope)) throw new GoogleRequestLedgerError();
          return at;
        };
        await locked(async tx => {
          // Queue/lock wait time never extends a signed request's authority.
          const at = assertCurrent();
          await sql`DELETE FROM google_processing_requests WHERE retained_until<=${new Date(at)}`.execute(tx);
          const counts = await sql<{ total: number; owned: number }>`SELECT count(*)::int AS total,count(*) FILTER(WHERE owner_id=${envelope.ownerId})::int AS owned FROM google_processing_requests`.execute(tx);
          if (counts.rows[0]!.total >= budget.data.total || counts.rows[0]!.owned >= budget.data.owner) throw new GoogleRequestLedgerError('capacity');
          const result = await sql`INSERT INTO google_processing_requests(request_id,owner_id,claim_digest,consumed_at,expires_at,retained_until)
            VALUES(${envelope.requestId},${envelope.ownerId},${digest},${new Date(at)},${new Date(envelope.expiresAt)},${new Date(envelope.expiresAt + CLOCK_SKEW_MS)})
            ON CONFLICT(request_id) DO NOTHING RETURNING request_id`.execute(tx);
          if (!result.rows.length) throw new GoogleRequestLedgerError('replay');
        });
        // A commit may outlive the envelope. Its receipt stays consumed, but the
        // caller must receive a refusal and cannot proceed to collection.
        assertCurrent();
      });
    },
    cleanup,
    startCleanup() {
      if (timer || closed) return;
      timer = setInterval(() => {
        if (!sweeping) sweeping = cleanup().catch(error => console.warn('[google-data] Request cleanup unavailable:', error instanceof Error ? error.name : 'UnknownError')).finally(() => { sweeping = undefined; });
      }, 60000);
      timer.unref();
    },
    async close() { closed = true; if (timer) clearInterval(timer); timer = undefined; await Promise.all([sweeping, idle]); },
  };
}
export type GoogleRequestLedger = ReturnType<typeof createGoogleRequestLedger>;
