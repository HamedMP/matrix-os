import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import { sql, type Kysely, type Transaction } from 'kysely';
import { withAccountDeletionOwnerLock } from '../account-deletion/admission.js';
import type { PlatformDB } from '../db.js';
import { isWhatsAppSenderEligible, WhatsAppPhoneSchema } from './config.js';
import { encryptWhatsAppPayload, hashWhatsAppCode, hashWhatsAppSecret, whatsappEncryptionKey } from './crypto.js';
import { WHATSAPP_AGENT_CONSENT_VERSION, type WhatsAppDatabase } from './repository-types.js';

/**
 * Spec 2795 R-W3 (Figma 41.1): the owner enters a number in Settings, Matrix shows a code
 * `XXX-XXX`, and the user sends it first from that number (a `wa.me` link with the code
 * prefilled). Matrix never sends the first WhatsApp message. Codes are single use, expire
 * after 10 minutes and allow 5 attempts; a code from any other number counts as an attempt.
 */
export const MATRIX_CODE_TTL_MS = 10 * 60_000;
export const MATRIX_CODE_ATTEMPTS = 5;
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const CODE = /^([A-HJ-KM-NP-Z2-9]{3})-?([A-HJ-KM-NP-Z2-9]{3})$/;

type LinkDatabase = WhatsAppDatabase & {
  whatsapp_link_challenges: WhatsAppDatabase['whatsapp_link_challenges'] & { direction: string; declared_sender: string | null };
};
type DB = Transaction<LinkDatabase>;

export class MatrixCodeLinkError extends Error {
  constructor(readonly code: 'not_eligible' | 'already_linked' | 'capacity' | 'invalid') {
    super('Unable to start WhatsApp linking');
    this.name = 'MatrixCodeLinkError';
  }
}

/** `K7Q-4MD`, `k7q4md` and ` K7Q 4MD ` all read as the same code. */
export function normalizeMatrixCode(text: string | undefined): string | null {
  if (!text || text.length > 32) return null;
  const match = CODE.exec(text.trim().toUpperCase().replace(/\s+/g, ''));
  return match ? `${match[1]}-${match[2]}` : null;
}

function newCode(): string {
  const pick = () => ALPHABET[randomInt(0, ALPHABET.length)]!;
  return `${pick()}${pick()}${pick()}-${pick()}${pick()}${pick()}`;
}

export type MatrixCodeRedeem =
  | { status: 'not_code' }
  | { status: 'rejected' }
  | { status: 'linked'; owner: string; connectionId: string };

export function createWhatsAppMatrixCodeLinks(platform: PlatformDB, configuredKey: Buffer | string, now: () => number = Date.now,
  /** The webhook's enrollment policy (allowlist or eea_selfserve): a code is issued only for a number whose message it will admit. */
  admitted: (phone: string) => boolean = isWhatsAppSenderEligible, env: NodeJS.ProcessEnv = process.env) {
  const key = whatsappEncryptionKey(configuredKey);
  async function transaction<T>(db: PlatformDB, work: (trx: DB) => Promise<T>): Promise<T> {
    return db.transaction(async (scoped) => {
      const trx = scoped.executor as unknown as DB;
      // Same lock as the WhatsApp repository: links, connections and jobs change under one fence.
      await sql`SELECT pg_advisory_xact_lock(5460001)`.execute(trx);
      return work(trx);
    });
  }

  /** Settings: start (or restart) linking for this owner's declared number. */
  async function start(owner: string, phone: string): Promise<{ code: string; expiresAt: number }> {
    if (!/^[\w-]{1,128}$/.test(owner) || !WhatsAppPhoneSchema.safeParse(phone).success) throw new MatrixCodeLinkError('invalid');
    // Outside the EEA, or outside the allowlist while enrollment is allowlist-only: the webhook would drop the code.
    if (!isWhatsAppSenderEligible(phone) || !admitted(phone)) throw new MatrixCodeLinkError('not_eligible');
    return transaction(platform, async (trx) => {
      const time = now();
      const existing = await trx.selectFrom('whatsapp_connections').select(['owner', 'sender'])
        .where((eb) => eb.or([eb('owner', '=', owner), eb('sender', '=', phone)])).execute();
      if (existing.length) throw new MatrixCodeLinkError('already_linked');
      const live = await trx.selectFrom('whatsapp_link_challenges').select((eb) => eb.fn.countAll<number>().as('count'))
        .where('expires_at', '>', time).executeTakeFirstOrThrow();
      if (Number(live.count) >= 10_000) throw new MatrixCodeLinkError('capacity');
      // At most 5 codes per owner per 10 minutes, so one account cannot crowd out everyone else.
      const recent = await trx.selectFrom('whatsapp_link_challenges').select((eb) => eb.fn.countAll<number>().as('count'))
        .where('direction', '=', 'matrix_code').where('owner', '=', owner).where('created_at', '>', time - MATRIX_CODE_TTL_MS).executeTakeFirstOrThrow();
      if (Number(recent.count) >= 5) throw new MatrixCodeLinkError('capacity');
      // One live code per owner: a new request replaces the old one, which stops counting as live capacity.
      await trx.updateTable('whatsapp_link_challenges').set({ state: 'blocked', code_hash: null, expires_at: time })
        .where('direction', '=', 'matrix_code').where('owner', '=', owner).where('state', '=', 'claimed').execute();
      for (let attempt = 0; attempt < 5; attempt++) {
        const code = newCode();
        const codeHash = hashWhatsAppCode(code, key);
        const clash = await trx.selectFrom('whatsapp_link_challenges').select('token_hash').where('code_hash', '=', codeHash)
          .where('state', '=', 'claimed').where('expires_at', '>', time).executeTakeFirst();
        if (clash) continue;
        const token = randomBytes(32).toString('base64url');
        const expiresAt = time + MATRIX_CODE_TTL_MS;
        await trx.insertInto('whatsapp_link_challenges').values({ token_hash: hashWhatsAppSecret(token), request_id: `mc:${randomUUID()}`, sender: phone,
          token_cipher: encryptWhatsAppPayload({ direction: 'matrix_code' }, key), owner, code_hash: codeHash, attempts: 0, state: 'claimed',
          expires_at: expiresAt, created_at: time, direction: 'matrix_code', declared_sender: phone }).execute();
        return { code, expiresAt };
      }
      throw new MatrixCodeLinkError('capacity');
    });
  }

  /** Inbound: a message that looks like a code links only from the declared number. */
  async function redeem(sender: string, text: string | undefined, phone?: string): Promise<MatrixCodeRedeem> {
    const code = normalizeMatrixCode(text);
    if (!code) return { status: 'not_code' };
    const codeHash = hashWhatsAppCode(code, key);
    const senders = phone && phone !== sender ? [sender, phone] : [sender];
    const liveCodes = (db: Kysely<LinkDatabase>, time: number) => db.selectFrom('whatsapp_link_challenges')
      .where('direction', '=', 'matrix_code').where('state', '=', 'claimed').where('expires_at', '>', time);
    await platform.ready;
    // Find the owner before locking. Settings acquires the owner fence before the WhatsApp lock.
    const candidate = await liveCodes(platform.executor as unknown as Kysely<LinkDatabase>, now()).select(['owner', 'token_hash'])
      .where('declared_sender', 'in', senders).where('code_hash', '=', codeHash).orderBy('token_hash').limit(1).executeTakeFirst();
    const redeemLocked = (db: PlatformDB): Promise<MatrixCodeRedeem> => transaction(db, async (trx) => {
      const time = now();
      // Start from the verified sender's own live challenges, so a wrong guess from the declared number
      // is counted even though no stored code matches it. A code sent from another number is found by
      // its hash and counts against that challenge.
      const live = await liveCodes(trx, time).selectAll().where((eb) => eb.or([eb('declared_sender', 'in', senders), eb('code_hash', '=', codeHash)]))
        .orderBy('token_hash').forUpdate().execute();
      const challenge = live.find((row) => row.code_hash === codeHash && row.declared_sender !== null && senders.includes(row.declared_sender));
      if (!challenge || challenge.attempts >= MATRIX_CODE_ATTEMPTS || !challenge.owner) {
        if (live.length) await trx.updateTable('whatsapp_link_challenges').set({ attempts: sql<number>`attempts + 1`,
          state: sql<string>`CASE WHEN attempts + 1 >= ${MATRIX_CODE_ATTEMPTS} THEN 'blocked' ELSE 'claimed' END` })
          .where('token_hash', 'in', live.map((row) => row.token_hash)).where('state', '=', 'claimed').execute();
        return { status: 'rejected' };
      }
      if (!candidate || challenge.token_hash !== candidate.token_hash || challenge.owner !== candidate.owner) return { status: 'rejected' };
      const owner = challenge.owner;
      const conflicting = await trx.selectFrom('whatsapp_connections').select('owner')
        .where((eb) => eb.or([eb('owner', '=', owner), eb('sender', '=', sender)])).execute();
      if (conflicting.length) return { status: 'rejected' };
      const connectionId = randomUUID();
      await trx.insertInto('whatsapp_connections').values({ id: connectionId, owner, sender, chat_id: null, machine_id: null,
        consent_version: WHATSAPP_AGENT_CONSENT_VERSION, created_at: time }).execute();
      await trx.updateTable('whatsapp_link_challenges').set({ state: 'consumed', code_hash: null, token_cipher: '' })
        .where('token_hash', '=', challenge.token_hash).execute();
      return { status: 'linked', owner, connectionId };
    });
    if (!candidate?.owner) return redeemLocked(platform);
    return withAccountDeletionOwnerLock(platform, candidate.owner,
      (db, admission) => admission.newWorkAllowed ? redeemLocked(db) : Promise.resolve({ status: 'rejected' }), env);
  }

  /** Settings: the owner's live code, so a reload keeps the countdown. The code itself is never stored in clear. */
  async function pending(owner: string): Promise<{ expiresAt: number; maskedNumber: string } | null> {
    const db = platform.kysely as unknown as Kysely<LinkDatabase>;
    const row = await db.selectFrom('whatsapp_link_challenges').select(['expires_at', 'declared_sender']).where('direction', '=', 'matrix_code')
      .where('owner', '=', owner).where('state', '=', 'claimed').where('expires_at', '>', now()).orderBy('created_at', 'desc').executeTakeFirst();
    return row?.declared_sender ? { expiresAt: row.expires_at, maskedNumber: maskNumber(row.declared_sender) } : null;
  }

  return { start, redeem, pending };
}
export type WhatsAppMatrixCodeLinks = ReturnType<typeof createWhatsAppMatrixCodeLinks>;

/** "+49 •••• 2210": country code and last four only. */
export function maskNumber(phone: string): string {
  if (!/^[1-9]\d{6,14}$/.test(phone)) return 'your number';
  // EEA calling codes are two digits, except the 35x, 37x, 38x and 42x ranges.
  const cc = phone.slice(0, /^(35|37|38|42)/.test(phone) ? 3 : 2);
  return `+${cc} •••• ${phone.slice(-4)}`;
}
