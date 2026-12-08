import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { sql } from 'kysely';
import type { PlatformDB } from '../db.js';

export const CODE_TTL_MS = 10 * 60_000;
export const CODE_MAX_ATTEMPTS = 5;
export const RESPONDENT_SESSION_TTL_MS = 4 * 60 * 60_000;
export const LINK_EXPIRY_DAYS = { min: 1, max: 30, default: 14 } as const;

const ALPHABET = 'abcdefghijklmnopqrstuvwxyz234567';

/** 128 random bits as 26 base32 characters; never derived from ids or names. */
export function newSlug(): string {
  const bytes = randomBytes(16);
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) { out += ALPHABET[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

export interface PublicLinkRow {
  slug: string;
  machine_id: string;
  handle: string;
  programme_id: string;
  interview_id: string;
  status: 'active' | 'paused' | 'revoked';
  expires_at: Date;
}

export type LinkState = 'active' | 'paused' | 'expired';

export function linkState(link: PublicLinkRow | undefined, now: Date): LinkState {
  if (!link || link.status === 'revoked' || new Date(link.expires_at).getTime() <= now.getTime()) return 'expired';
  return link.status === 'paused' ? 'paused' : 'active';
}

export class DiscoveryPublicStore {
  private readonly keys: { email: Buffer; code: Buffer; rate: Buffer; session: Buffer };
  constructor(private readonly db: PlatformDB, platformSecret: string) {
    const derive = (label: string) => createHmac('sha256', platformSecret).update(`discovery-public:${label}:v1`).digest();
    this.keys = { email: derive('email'), code: derive('code'), rate: derive('rate'), session: derive('session') };
  }

  /** The platform keeps only this HMAC of an outside respondent's email. */
  emailHmac(email: string): string {
    return createHmac('sha256', this.keys.email).update(email.trim().toLowerCase()).digest('hex');
  }

  private codeHash(slug: string, emailHmac: string, code: string): string {
    return createHmac('sha256', this.keys.code).update(`${slug}\0${emailHmac}\0${code}`).digest('hex');
  }

  async createLink(input: { machineId: string; handle: string; programmeId: string; interviewId: string; expiresInDays: number }, now: Date): Promise<{ slug: string; expiresAt: Date }> {
    const slug = newSlug();
    const expiresAt = new Date(now.getTime() + input.expiresInDays * 24 * 60 * 60_000);
    await sql`INSERT INTO discovery_public_links (slug, kind, machine_id, handle, programme_id, interview_id, status, expires_at, created_at)
      VALUES (${slug}, 'interview', ${input.machineId}, ${input.handle}, ${input.programmeId}, ${input.interviewId}, 'active', ${expiresAt}, ${now})`.execute(this.db.executor);
    return { slug, expiresAt };
  }

  async setLinkStatus(machineId: string, slug: string, status: 'active' | 'paused' | 'revoked'): Promise<boolean> {
    const result = await sql`UPDATE discovery_public_links SET status = ${status} WHERE slug = ${slug} AND machine_id = ${machineId} AND status <> 'revoked'`.execute(this.db.executor);
    return Number(result.numAffectedRows ?? 0) > 0;
  }

  async listLinks(machineId: string, interviewId: string): Promise<PublicLinkRow[]> {
    const result = await sql<PublicLinkRow>`SELECT slug, machine_id, handle, programme_id, interview_id, status, expires_at FROM discovery_public_links
      WHERE machine_id = ${machineId} AND interview_id = ${interviewId} AND status <> 'revoked' ORDER BY created_at DESC LIMIT 20`.execute(this.db.executor);
    return result.rows;
  }

  async getLink(slug: string): Promise<PublicLinkRow | undefined> {
    const result = await sql<PublicLinkRow>`SELECT slug, machine_id, handle, programme_id, interview_id, status, expires_at FROM discovery_public_links WHERE slug = ${slug}`.execute(this.db.executor);
    return result.rows[0];
  }

  /** Counts in Postgres (shared across platform instances), upserted with ON CONFLICT. */
  async allow(key: string, limit: number, windowMs: number, now: Date): Promise<boolean> {
    const keyHash = createHmac('sha256', this.keys.rate).update(key).digest('hex');
    const windowStart = new Date(Math.floor(now.getTime() / windowMs) * windowMs);
    const result = await sql<{ count: number }>`INSERT INTO discovery_rate_buckets (key_hash, window_start, count) VALUES (${keyHash}, ${windowStart}, 1)
      ON CONFLICT (key_hash, window_start) DO UPDATE SET count = discovery_rate_buckets.count + 1 RETURNING count`.execute(this.db.executor);
    return Number(result.rows[0]?.count ?? limit + 1) <= limit;
  }

  async issueCode(slug: string, emailHmac: string, now: Date): Promise<string> {
    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    const expiresAt = new Date(now.getTime() + CODE_TTL_MS);
    await sql`INSERT INTO discovery_email_codes (slug, email_hmac, code_hash, attempts, expires_at) VALUES (${slug}, ${emailHmac}, ${this.codeHash(slug, emailHmac, code)}, 0, ${expiresAt})
      ON CONFLICT (slug, email_hmac) DO UPDATE SET code_hash = EXCLUDED.code_hash, attempts = 0, expires_at = EXCLUDED.expires_at`.execute(this.db.executor);
    return code;
  }

  /** One attempt is spent in the same statement that reads the row, so parallel guesses cannot exceed 5. */
  async checkCode(slug: string, emailHmac: string, code: string, now: Date): Promise<boolean> {
    const result = await sql<{ code_hash: string }>`UPDATE discovery_email_codes SET attempts = attempts + 1
      WHERE slug = ${slug} AND email_hmac = ${emailHmac} AND attempts < ${CODE_MAX_ATTEMPTS} AND expires_at > ${now}
      RETURNING code_hash`.execute(this.db.executor);
    const row = result.rows[0];
    if (!row || !/^\d{6}$/.test(code)) return false;
    const ok = timingSafeEqual(Buffer.from(row.code_hash, 'hex'), Buffer.from(this.codeHash(slug, emailHmac, code), 'hex'));
    if (ok) await sql`DELETE FROM discovery_email_codes WHERE slug = ${slug} AND email_hmac = ${emailHmac}`.execute(this.db.executor);
    return ok;
  }

  async createSession(slug: string, participantId: string, now: Date): Promise<{ id: string; secret: string }> {
    const id = randomBytes(16).toString('hex');
    const secret = randomBytes(32).toString('base64url');
    await sql`INSERT INTO discovery_respondent_sessions (id, slug, secret_hash, participant_id, expires_at)
      VALUES (${id}, ${slug}, ${this.secretHash(secret)}, ${participantId}, ${new Date(now.getTime() + RESPONDENT_SESSION_TTL_MS)})`.execute(this.db.executor);
    return { id, secret };
  }

  private secretHash(secret: string): string {
    return createHmac('sha256', this.keys.session).update(secret).digest('hex');
  }

  async readSession(slug: string, id: string, secret: string, now: Date): Promise<string | null> {
    if (!/^[a-f0-9]{32}$/.test(id)) return null;
    const result = await sql<{ secret_hash: string; participant_id: string }>`SELECT secret_hash, participant_id FROM discovery_respondent_sessions
      WHERE id = ${id} AND slug = ${slug} AND expires_at > ${now}`.execute(this.db.executor);
    const row = result.rows[0];
    if (!row) return null;
    const matches = timingSafeEqual(Buffer.from(row.secret_hash, 'hex'), Buffer.from(this.secretHash(secret), 'hex'));
    return matches ? row.participant_id : null;
  }

  /** Hourly cleanup of expired codes, sessions and old rate windows. */
  async sweep(now: Date): Promise<void> {
    await sql`DELETE FROM discovery_email_codes WHERE expires_at <= ${now}`.execute(this.db.executor);
    await sql`DELETE FROM discovery_respondent_sessions WHERE expires_at <= ${now}`.execute(this.db.executor);
    await sql`DELETE FROM discovery_rate_buckets WHERE window_start < ${new Date(now.getTime() - 24 * 60 * 60_000)}`.execute(this.db.executor);
  }
}

export function sha256Hex(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}
