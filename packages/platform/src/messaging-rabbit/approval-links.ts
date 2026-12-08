import { createHash, randomBytes } from 'node:crypto';
import { sql, type Kysely, type Transaction } from 'kysely';
import { MESSAGING_APPROVAL_PATH, RoutineActionIdSchema, type MessagingApprovalOutcome } from '@matrix-os/contracts';
import { withAccountDeletionOwnerLock } from '../account-deletion/admission.js';
import type { PlatformDB } from '../db.js';

/** Spec 2795 C5 (R-W7, R-X3). */
export interface ApprovalLinkDatabase {
  messaging_approval_links: { token_hash: string; owner: string; machine_id: string; chat_id: string; run_id: string; approval_id: string; action_digest: string | null;
    title: string; risk: 'low' | 'medium' | 'high'; channel: 'whatsapp' | 'telegram'; state: 'pending' | 'submitting' | 'decided' | 'expired';
    lease_until: Date | string | null; decided_surface: string | null; decision: MessagingApprovalOutcome | null; revision: number;
    expires_at: Date | string; decided_at: Date | string | null; created_at: Date | string };
}
export type ApprovalLinkRow = ApprovalLinkDatabase['messaging_approval_links'];
export const APPROVAL_LINK_TTL_MS = 24 * 3_600_000;
export const APPROVAL_LINKS_PER_OWNER = 100;
export const APPROVAL_LEASE_MS = 30_000;
export const hashApprovalToken = (token: string) => createHash('sha256').update(token).digest('hex');

export class ApprovalLinkError extends Error {
  constructor(readonly code: 'capacity') { super('Approval link unavailable'); this.name = 'ApprovalLinkError'; }
}

/**
 * Single-use, owner-pinned approval links. A link moves pending → submitting (30 s lease) → decided, and a
 * failed relay returns it to pending when its lease passes. The token is shown once; only its hash is kept.
 */
export function createApprovalLinks(db: Kysely<ApprovalLinkDatabase>, now: () => Date = () => new Date()) {
  async function create(input: { owner: string; machineId: string; chatId: string; runId: string; approvalId: string; actionDigest?: string;
    title: string; risk: 'low' | 'medium'; channel: 'whatsapp' | 'telegram' }, transaction?: Transaction<ApprovalLinkDatabase>): Promise<{ token: string; expiresAt: Date }> {
    const write = async (trx: Kysely<ApprovalLinkDatabase>) => {
      await sql`SELECT pg_advisory_xact_lock(hashtext(${`approval-links:${input.owner}`}))`.execute(trx);
      const at = now();
      await trx.updateTable('messaging_approval_links').set({ state: 'expired' }).where('owner', '=', input.owner).where('state', '=', 'pending')
        .where('expires_at', '<=', at).execute();
      const live = await trx.selectFrom('messaging_approval_links').select(sql<string>`count(*)::text`.as('count')).where('owner', '=', input.owner)
        .where('state', 'in', ['pending', 'submitting']).executeTakeFirstOrThrow();
      if (Number(live.count) >= APPROVAL_LINKS_PER_OWNER) throw new ApprovalLinkError('capacity');
      // A re-sent prompt replaces the old link for the same approval; the old token stops working.
      await trx.updateTable('messaging_approval_links').set({ state: 'expired' }).where('owner', '=', input.owner).where('approval_id', '=', input.approvalId)
        .where('state', '=', 'pending').execute();
      const token = randomBytes(32).toString('base64url');
      const expiresAt = new Date(at.getTime() + APPROVAL_LINK_TTL_MS);
      await trx.insertInto('messaging_approval_links').values({ token_hash: hashApprovalToken(token), owner: input.owner, machine_id: input.machineId, chat_id: input.chatId,
        run_id: input.runId, approval_id: input.approvalId, action_digest: input.actionDigest ?? null, title: input.title.slice(0, 640), risk: input.risk, channel: input.channel,
        state: 'pending', lease_until: null, decided_surface: null, decision: null, revision: 1, expires_at: expiresAt, decided_at: null, created_at: at }).execute();
      return { token, expiresAt };
    };
    return transaction ? write(transaction) : db.transaction().execute(write);
  }

  /** Read-only: rendering a link (or a chat app's preview fetch) never consumes it. */
  async function view(token: string, owner: string): Promise<ApprovalLinkRow | null> {
    const row = await db.selectFrom('messaging_approval_links').selectAll().where('token_hash', '=', hashApprovalToken(token)).executeTakeFirst();
    if (!row || row.owner !== owner) return null;
    if (row.state !== 'decided' && RoutineActionIdSchema.safeParse(row.approval_id).success) return { ...row, state: 'expired' };
    return row;
  }

  /** The first decision wins: claim the link for one relay attempt. */
  async function claim(token: string, owner: string, decision: 'approve' | 'decline'): Promise<ApprovalLinkRow | null> {
    const at = now();
    const current = await view(token, owner);
    if (!current || current.state === 'expired') return null;
    return await db.updateTable('messaging_approval_links').set({ state: 'submitting', decision, lease_until: new Date(at.getTime() + APPROVAL_LEASE_MS), revision: sql<number>`revision + 1` })
      .where('token_hash', '=', hashApprovalToken(token)).where('owner', '=', owner).where('expires_at', '>', at)
      .where('risk', 'in', ['low', 'medium']).where('approval_id', '=', current.approval_id)
      .where((eb) => eb.or([eb('state', '=', 'pending'), eb.and([eb('state', '=', 'submitting'), eb('lease_until', '<', at)])]))
      .returningAll().executeTakeFirst() ?? null;
  }

  /**
   * Only the claim that owns `revision` may settle: a slower, expired claim cannot clear or complete a newer one.
   * `decision` is the canonical outcome when another surface decided first (R-X3); without it the claim's own stands.
   */
  async function settle(tokenHash: string, revision: number, outcome: 'decided' | 'retry', surface: string, decision?: MessagingApprovalOutcome): Promise<void> {
    if (outcome === 'retry') {
      await db.updateTable('messaging_approval_links').set({ state: 'pending', decision: null, lease_until: null }).where('token_hash', '=', tokenHash)
        .where('state', '=', 'submitting').where('revision', '=', revision).execute();
      return;
    }
    await db.updateTable('messaging_approval_links').set({ state: 'decided', lease_until: null, decided_surface: surface, decided_at: now(), ...(decision ? { decision } : {}) })
      .where('token_hash', '=', tokenHash).where('state', '=', 'submitting').where('revision', '=', revision).execute();
  }

  async function sweep(): Promise<void> {
    const at = now();
    // A crash between claim and settle: past its lease the link is usable again, or expired if its time is up.
    await db.updateTable('messaging_approval_links').set({ state: 'pending', decision: null, lease_until: null }).where('state', '=', 'submitting')
      .where('lease_until', '<', at).where('expires_at', '>', at).execute();
    await db.updateTable('messaging_approval_links').set({ state: 'expired' }).where('state', '=', 'submitting').where('lease_until', '<', at)
      .where('expires_at', '<=', at).execute();
    await db.updateTable('messaging_approval_links').set({ state: 'expired' }).where('state', '=', 'pending').where('expires_at', '<=', at).execute();
    await db.deleteFrom('messaging_approval_links').where('state', 'in', ['decided', 'expired']).where('created_at', '<', new Date(at.getTime() - 30 * 86_400_000)).execute();
  }
  return { create, view, claim, settle, sweep };
}
export type ApprovalLinks = ReturnType<typeof createApprovalLinks>;

export interface ApprovalLinkRequest { owner: string; connectionId: string; machineId: string; chatId: string; runId: string;
  approval: { approvalId: string; actionDigest?: string; title: string; risk: 'low' | 'medium' | 'high' } }

/**
 * R-W7: High-risk approvals require decision details the canonical approval does
 * not carry yet (amount, vendor, payment method and requester). Send the owner to Matrix.
 */
export function createApprovalLinkIssuer(links: Pick<ApprovalLinks, 'create'>, publicOrigin: string, platform: PlatformDB, env: NodeJS.ProcessEnv) {
  return (channel: 'whatsapp' | 'telegram') => async (input: ApprovalLinkRequest): Promise<string | null> => {
    const { risk, approvalId, title, actionDigest } = input.approval;
    if (risk === 'high' || RoutineActionIdSchema.safeParse(approvalId).success) return null;
    return withAccountDeletionOwnerLock(platform, input.owner, async (db, admission) => {
      if (!admission.newWorkAllowed) return null;
      const table = channel === 'whatsapp' ? 'whatsapp_connections' : 'telegram_connections';
      const connection = await sql`SELECT id FROM ${sql.table(table)}
        WHERE owner = ${input.owner} AND id = ${input.connectionId} FOR SHARE`.execute(db.executor);
      if (!connection.rows.length) return null;
      const { token } = await links.create({ owner: input.owner, machineId: input.machineId, chatId: input.chatId,
        runId: input.runId, channel, approvalId, title, risk, ...(actionDigest ? { actionDigest } : {}) },
        db.executor as unknown as Transaction<ApprovalLinkDatabase>);
      return `${publicOrigin}${MESSAGING_APPROVAL_PATH}/${token}`;
    }, env);
  };
}
