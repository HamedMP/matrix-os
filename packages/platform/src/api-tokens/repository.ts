import { sql } from 'kysely';
import {
  MAX_ACTIVE_TOKENS, MAX_TOKEN_CREATES_PER_DAY, resolveTokenScopes,
  type ApiToken, type CreateApiTokenRequest, type TokenBundle,
} from '@matrix-os/contracts/public-api';
import type { PlatformDB } from '../db.js';
import { generateTokenSecret, hashTokenSecret, newTokenId } from './secret.js';

export class TokenLimitError extends Error {
  constructor(readonly limit: 'active' | 'daily') {
    super('Token limit reached');
    this.name = 'TokenLimitError';
  }
}

const ready = new WeakMap<PlatformDB, Promise<void>>();
/** Expand-only tables (spec 2773 data model), created on first use. */
export function ensureApiTokenSchema(db: PlatformDB): Promise<void> {
  let promise = ready.get(db);
  if (!promise) {
    promise = (async () => {
      await db.ready;
      await sql`
        CREATE TABLE IF NOT EXISTS api_tokens (
          id TEXT PRIMARY KEY,
          owner_clerk_id TEXT NOT NULL,
          name TEXT NOT NULL,
          bundle TEXT NOT NULL,
          audience TEXT NOT NULL DEFAULT 'user',
          org_id TEXT,
          secret_hash BYTEA NOT NULL UNIQUE,
          last4 TEXT NOT NULL,
          scopes TEXT[] NOT NULL,
          computers TEXT[],
          constraints JSONB,
          created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
          expires_at TIMESTAMPTZ NOT NULL,
          last_used_at TIMESTAMPTZ,
          revoked_at TIMESTAMPTZ,
          revoked_reason TEXT,
          created_via TEXT NOT NULL,
          revision INTEGER NOT NULL DEFAULT 1
        )
      `.execute(db.executor);
      await sql`CREATE INDEX IF NOT EXISTS idx_api_tokens_owner_active ON api_tokens (owner_clerk_id) WHERE revoked_at IS NULL`.execute(db.executor);
      await sql`
        CREATE TABLE IF NOT EXISTS api_token_events (
          id BIGSERIAL PRIMARY KEY,
          token_id TEXT NOT NULL,
          owner_clerk_id TEXT NOT NULL,
          kind TEXT NOT NULL,
          at TIMESTAMPTZ NOT NULL DEFAULT now()
        )
      `.execute(db.executor);
      await sql`CREATE INDEX IF NOT EXISTS idx_api_token_events_token ON api_token_events (token_id, at DESC)`.execute(db.executor);
    })().catch((error: unknown) => {
      ready.delete(db);
      throw error;
    });
    ready.set(db, promise);
  }
  return promise;
}

interface Row {
  id: string; name: string; bundle: string; audience: string; last4: string; scopes: string[]; computers: string[] | null;
  created_at: Date | string; expires_at: Date | string; last_used_at: Date | string | null; revoked_at: Date | string | null;
  owner_clerk_id: string;
}
const iso = (value: Date | string) => (value instanceof Date ? value : new Date(value)).toISOString();
function toToken(row: Row): ApiToken {
  return {
    id: row.id, name: row.name, bundle: row.bundle as TokenBundle, audience: row.audience === 'org' ? 'org' : 'user',
    scopes: row.scopes, computers: row.computers, last4: row.last4,
    createdAt: iso(row.created_at), expiresAt: iso(row.expires_at),
    lastUsedAt: row.last_used_at ? iso(row.last_used_at) : null, revokedAt: row.revoked_at ? iso(row.revoked_at) : null,
  };
}

/**
 * Owner-scoped token rows. Create checks both caps and inserts the row and its
 * event in one transaction under a per-owner advisory lock; revoke is one
 * revision-bumping UPDATE that only a live row matches.
 */
export function createApiTokenRepository(db: PlatformDB) {
  return {
    async create(owner: string, request: CreateApiTokenRequest & { expiresInDays: number }, createdVia: string): Promise<{ token: ApiToken; secret: string }> {
      await ensureApiTokenSchema(db);
      const secret = generateTokenSecret();
      const id = newTokenId();
      const scopes = resolveTokenScopes(request.bundle, request.scopes);
      const computers = request.computers === 'all' ? null : [...new Set(request.computers)].sort();
      return await db.executor.transaction().execute(async (trx) => {
        await sql`SELECT pg_advisory_xact_lock(hashtext(${`api_tokens:${owner}`}))`.execute(trx);
        const counts = await sql<{ active: string; today: string }>`
          SELECT
            (SELECT count(*) FROM api_tokens WHERE owner_clerk_id = ${owner} AND revoked_at IS NULL AND expires_at > now()) AS active,
            (SELECT count(*) FROM api_tokens WHERE owner_clerk_id = ${owner} AND created_at > now() - interval '1 day') AS today
        `.execute(trx);
        if (Number(counts.rows[0]!.active) >= MAX_ACTIVE_TOKENS) throw new TokenLimitError('active');
        if (Number(counts.rows[0]!.today) >= MAX_TOKEN_CREATES_PER_DAY) throw new TokenLimitError('daily');
        const inserted = await sql<Row>`
          INSERT INTO api_tokens (id, owner_clerk_id, name, bundle, secret_hash, last4, scopes, computers, expires_at, created_via)
          VALUES (${id}, ${owner}, ${request.name.trim()}, ${request.bundle}, ${hashTokenSecret(secret)}, ${secret.slice(-4)},
            ${scopes}, ${computers}, now() + make_interval(days => ${request.expiresInDays}), ${createdVia})
          RETURNING *
        `.execute(trx);
        await sql`INSERT INTO api_token_events (token_id, owner_clerk_id, kind) VALUES (${id}, ${owner}, 'created')`.execute(trx);
        return { token: toToken(inserted.rows[0]!), secret };
      });
    },

    /** Live and expired tokens (expired stay listed until removed); revoked ones are gone. */
    async list(owner: string): Promise<ApiToken[]> {
      await ensureApiTokenSchema(db);
      const rows = await sql<Row>`
        SELECT * FROM api_tokens WHERE owner_clerk_id = ${owner} AND revoked_at IS NULL ORDER BY created_at DESC LIMIT 200
      `.execute(db.executor);
      return rows.rows.map(toToken);
    },

    /** Idempotent: a second revoke returns the first result and writes no new event. */
    async revoke(owner: string, id: string, reason: string): Promise<'revoked' | 'already' | 'not_found'> {
      await ensureApiTokenSchema(db);
      return await db.executor.transaction().execute(async (trx) => {
        const updated = await sql<{ id: string }>`
          UPDATE api_tokens SET revoked_at = now(), revoked_reason = ${reason}, revision = revision + 1
          WHERE id = ${id} AND owner_clerk_id = ${owner} AND revoked_at IS NULL
          RETURNING id
        `.execute(trx);
        if (updated.rows.length > 0) {
          await sql`INSERT INTO api_token_events (token_id, owner_clerk_id, kind) VALUES (${id}, ${owner}, 'revoked')`.execute(trx);
          await sql`INSERT INTO api_token_revocation_jobs (token_id, owner_clerk_id) VALUES (${id}, ${owner})`.execute(trx);
          return 'revoked';
        }
        const existing = await sql<{ id: string }>`SELECT id FROM api_tokens WHERE id = ${id} AND owner_clerk_id = ${owner}`.execute(trx);
        return existing.rows.length > 0 ? 'already' : 'not_found';
      });
    },

    /**
     * The live token a secret names, or null. Marks it used: `last_used_at` and
     * at most one `exchanged` event per minute, in one statement.
     */
    async useSecret(secret: string): Promise<(ApiToken & { owner: string }) | null> {
      await ensureApiTokenSchema(db);
      const rows = await sql<Row>`
        SELECT * FROM api_tokens WHERE secret_hash = ${hashTokenSecret(secret)} AND revoked_at IS NULL AND expires_at > now()
      `.execute(db.executor);
      const row = rows.rows[0];
      if (!row) return null;
      await sql`
        WITH touched AS (
          UPDATE api_tokens SET last_used_at = now()
          WHERE id = ${row.id} AND (last_used_at IS NULL OR last_used_at < now() - interval '1 minute')
          RETURNING id, owner_clerk_id
        )
        INSERT INTO api_token_events (token_id, owner_clerk_id, kind) SELECT id, owner_clerk_id, 'exchanged' FROM touched
      `.execute(db.executor);
      return { ...toToken(row), owner: row.owner_clerk_id };
    },
  };
}
export type ApiTokenRepository = ReturnType<typeof createApiTokenRepository>;
