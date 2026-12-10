import { createHash, randomUUID } from 'node:crypto';
import { sql, type Selectable } from 'kysely';
import type { ShareLink, ShareLinkDefaults } from '@matrix-os/contracts';
import {
  canonicalRabbitTemplateJson, RABBIT_TEMPLATE_MAX_BYTES, RabbitTemplateVersionSchema,
  type RabbitTemplateLink, type RabbitTemplateMachinePublishSchema, type RabbitTemplateVersion,
} from '@matrix-os/contracts/rabbits';
import { StoreError } from '@matrix-os/contracts/store';
import type { z } from 'zod/v4';
import type { PlatformDB } from '../db.js';
import { withAccountDeletionAdmission, withAccountDeletionOwnerLock } from '../account-deletion/admission.js';
import { DEFAULT_SHARE_LINK_SETTINGS } from '../team/share-link-defaults.js';
import { ORGANIZATION_POSITIVE_EVIDENCE_MAX_AGE_MS } from '../organizations/projection.js';
import { lockCurrentStoreMachine, type StoreMachine } from './machine-auth.js';
import type { StoreRabbitTemplateLinksTable } from './tables.js';

type RabbitTemplateRow = Selectable<StoreRabbitTemplateLinksTable>;
type LinkFields = Pick<RabbitTemplateRow, 'slug' | 'version_sha256' | 'template_json' | 'team_id' | 'require_sign_in' | 'expires_at' | 'revoked_at'>;
type PublishInput = z.infer<typeof RabbitTemplateMachinePublishSchema>;
export interface RabbitTemplatePolicy {
  isCurrentMember?(input: { organizationId: string; actorId: string }): Promise<boolean>;
  readDefaults?(db: PlatformDB, actorId: string): Promise<ShareLinkDefaults>;
  now?: () => Date;
}

const HOUR_MS = 60 * 60 * 1000;
const EXPIRY_MS = { '1h': HOUR_MS, '24h': 24 * HOUR_MS, '7d': 7 * 24 * HOUR_MS, '30d': 30 * 24 * HOUR_MS };

function hash(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

function storedVersion(row: Pick<RabbitTemplateRow, 'version_sha256' | 'template_json'>): RabbitTemplateVersion {
  if (hash(row.template_json) !== row.version_sha256) {
    throw new StoreError('unavailable', new Error('Stored Rabbit template digest mismatch'));
  }
  return RabbitTemplateVersionSchema.parse({ sha256: row.version_sha256, template: JSON.parse(row.template_json) });
}

function linkFromRow(row: LinkFields): RabbitTemplateLink {
  return {
    slug: row.slug,
    version: storedVersion(row),
    audience: row.team_id === null ? { kind: 'public' } : { kind: 'team', organizationId: row.team_id },
    requireSignIn: row.require_sign_in,
    expiresAt: row.expires_at === null ? null : new Date(row.expires_at).toISOString(),
    revokedAt: row.revoked_at === null ? null : new Date(row.revoked_at).toISOString(),
  };
}

/** Owner export includes revoked versions and omits machine credentials and retry metadata. */
export async function exportOwnerRabbitTemplateLinks(trx: PlatformDB, ownerId: string): Promise<Array<RabbitTemplateLink & { createdAt: string }>> {
  const present = await sql<{ present: boolean }>`SELECT to_regclass('store_rabbit_template_links') IS NOT NULL AS present`.execute(trx.executor);
  if (!present.rows[0]?.present) return [];
  const limit = 1000;
  const rows = await trx.executor.selectFrom('store_rabbit_template_links')
    .select(['slug', 'version_sha256', 'template_json', 'team_id', 'require_sign_in', 'created_at', 'expires_at', 'revoked_at'])
    .where('creator_id', '=', ownerId).orderBy('slug').limit(limit + 1).execute();
  if (rows.length > limit) throw new Error('Rabbit template export capacity exceeded');
  return rows.map(row => ({ ...linkFromRow(row), createdAt: new Date(row.created_at).toISOString() }));
}

/** Pair the projection's positive decision with the rows its reconciliation updates. */
async function lockCurrentTeamMembership(trx: PlatformDB, organizationId: string, actorId: string, now: Date): Promise<void> {
  const evidenceCutoff = new Date(now.getTime() - ORGANIZATION_POSITIVE_EVIDENCE_MAX_AGE_MS);
  const current = await sql`SELECT 1 FROM organizations o
    JOIN organization_memberships m ON m.organization_id = o.organization_id
    WHERE o.organization_id = ${organizationId} AND o.lifecycle = 'active' AND o.verified_at >= ${evidenceCutoff}
      AND m.actor_id = ${actorId} AND m.state = 'active'
    FOR SHARE OF o, m`.execute(trx.executor);
  if (!current.rows.length) throw new StoreError('not_found');
}

export function createRabbitTemplateRepository(db: PlatformDB, policy: RabbitTemplatePolicy, env: NodeJS.ProcessEnv) {
  const now = policy.now ?? (() => new Date());

  function activeLink(connection: PlatformDB, slug: string, at: Date) {
    return connection.executor.selectFrom('store_rabbit_template_links').where('slug', '=', slug)
      .where('revoked_at', 'is', null)
      .where(eb => eb.or([eb('expires_at', 'is', null), eb('expires_at', '>', at)]));
  }

  return {
    async publish(machine: StoreMachine, input: PublishInput): Promise<{ link: RabbitTemplateLink; created: boolean }> {
      const title = input.version.template.character.name;
      if (title.includes('\0')) throw new StoreError('invalid_request');
      const canonical = canonicalRabbitTemplateJson(input.version.template);
      if (Buffer.byteLength(canonical, 'utf8') > RABBIT_TEMPLATE_MAX_BYTES) throw new StoreError('too_large');
      if (hash(canonical) !== input.version.sha256) throw new StoreError('invalid_request');
      const teamId = input.audience.kind === 'team' ? input.audience.organizationId : null;
      if (teamId !== null && !await policy.isCurrentMember?.({ organizationId: teamId, actorId: machine.ownerId })) {
        throw new StoreError('not_found');
      }
      const requestedExpiry = typeof input.expiresAt === 'string' ? new Date(input.expiresAt).toISOString() : input.expiresAt;
      // Hash the requested settings. Changed defaults must leave an idempotent retry bound to the same link.
      const requestFingerprint = hash(JSON.stringify([input.version.sha256, teamId, input.requireSignIn ?? null,
        requestedExpiry === undefined ? 'default' : requestedExpiry]));
      const requestKey = {
        creator_id: machine.ownerId, source_machine_id: machine.machineId,
        source_slot: machine.runtimeSlot, client_request_id: input.clientRequestId,
      };
      return withAccountDeletionAdmission(db, machine.ownerId, async trx => {
        await lockCurrentStoreMachine(trx, machine);
        if (teamId !== null) await lockCurrentTeamMembership(trx, teamId, machine.ownerId, now());
        const findExisting = () => trx.kysely.selectFrom('store_rabbit_template_links').selectAll()
          .where('creator_id', '=', requestKey.creator_id).where('source_machine_id', '=', requestKey.source_machine_id)
          .where('source_slot', '=', requestKey.source_slot).where('client_request_id', '=', requestKey.client_request_id)
          .executeTakeFirst();
        const retry = (existing: RabbitTemplateRow) => {
          if (existing.request_fingerprint !== requestFingerprint) throw new StoreError('conflict');
          return { link: linkFromRow(existing), created: false };
        };
        const existing = await findExisting();
        if (existing) return retry(existing);
        const defaults = await policy.readDefaults?.(trx, machine.ownerId) ?? DEFAULT_SHARE_LINK_SETTINGS;
        const createdAt = now();
        const expiresAt = requestedExpiry === undefined
          ? defaults.expiry === 'never' ? null : new Date(createdAt.getTime() + EXPIRY_MS[defaults.expiry]).toISOString()
          : requestedExpiry;
        if (expiresAt !== null && new Date(expiresAt).getTime() <= createdAt.getTime()) throw new StoreError('not_found');

        // Owned-only accounts may not have a cloud profile yet. Preserve any existing
        // profile, and tie the link to the owner row removed by all erasure revisions.
        await sql`INSERT INTO users (clerk_id, handle, display_name, email, container_id)
          VALUES (${machine.ownerId}, ${machine.handle}, ${machine.handle},
            ${`${machine.handle}@matrix-os.local`}, ${`clerk:${machine.ownerId}`})
          ON CONFLICT (clerk_id) DO NOTHING`.execute(trx.executor);

        const inserted = await trx.kysely.insertInto('store_rabbit_template_links').values({
          ...requestKey, slug: randomUUID(), request_fingerprint: requestFingerprint, version_sha256: input.version.sha256,
          template_json: canonical, title, team_id: teamId,
          require_sign_in: teamId !== null || (input.requireSignIn ?? defaults.requireSignIn),
          created_at: createdAt.toISOString(), expires_at: expiresAt, revoked_at: null,
        }).onConflict(conflict => conflict.columns(['creator_id', 'source_machine_id', 'source_slot', 'client_request_id']).doNothing())
          .returningAll().executeTakeFirst();
        if (inserted) return { link: linkFromRow(inserted), created: true };
        const winner = await findExisting();
        if (!winner) throw new StoreError('conflict');
        return retry(winner);
      }, env);
    },

    async resolve(machine: StoreMachine, slug: string): Promise<RabbitTemplateVersion> {
      const audience = await activeLink(db, slug, now()).select('team_id').executeTakeFirst();
      if (!audience) throw new StoreError('not_found');
      // Both public sign-in settings allow this route's verified interactive runtime owner.
      if (audience.team_id !== null
        && !await policy.isCurrentMember?.({ organizationId: audience.team_id, actorId: machine.ownerId })) {
        throw new StoreError('not_found');
      }
      return withAccountDeletionOwnerLock(db, machine.ownerId, async (trx, admission) => {
        if (admission.runtimeAccess === 'blocked') throw new StoreError('not_found');
        await lockCurrentStoreMachine(trx, machine);
        if (audience.team_id !== null) await lockCurrentTeamMembership(trx, audience.team_id, machine.ownerId, now());
        // The authorization checks can wait on reconciliation or deletion. Read the
        // immutable link again and check the cutoff after the final query returns.
        const row = await activeLink(trx, slug, now()).select(['template_json', 'version_sha256', 'expires_at'])
          .forShare().executeTakeFirst();
        if (!row || (row.expires_at !== null && new Date(row.expires_at).getTime() <= now().getTime())) {
          throw new StoreError('not_found');
        }
        return storedVersion(row);
      }, env);
    },

    async list(ownerId: string, limit: number, cursor?: string): Promise<{ links: ShareLink[]; nextCursor?: string }> {
      const query = db.kysely.selectFrom('store_rabbit_template_links')
        .select(['slug', 'title', 'team_id', 'require_sign_in', 'expires_at'])
        .where('creator_id', '=', ownerId).where('revoked_at', 'is', null);
      const page = cursor === undefined ? query : query.where('slug', '>', cursor);
      const rows = await page.orderBy('slug').limit(limit + 1).execute();
      const links: ShareLink[] = rows.slice(0, limit).map(row => ({
        kind: 'rabbit_template', id: row.slug, title: row.title,
        access: row.team_id !== null ? 'Team' : row.require_sign_in ? 'Public · Sign-in required' : 'Public',
        expiresAt: row.expires_at === null ? null : new Date(row.expires_at).toISOString(),
        views: null,
      }));
      return rows.length > limit ? { links, nextCursor: links.at(-1)?.id } : { links };
    },

    async revoke(ownerId: string, slug: string): Promise<void> {
      const updated = await db.kysely.updateTable('store_rabbit_template_links').set({ revoked_at: now().toISOString() })
        .where('creator_id', '=', ownerId).where('slug', '=', slug).where('revoked_at', 'is', null)
        .returning('slug').executeTakeFirst();
      if (updated) return;
      const alreadyRevoked = await db.kysely.selectFrom('store_rabbit_template_links').select('slug')
        .where('creator_id', '=', ownerId).where('slug', '=', slug).where('revoked_at', 'is not', null).executeTakeFirst();
      if (!alreadyRevoked) throw new StoreError('not_found');
    },
  };
}
