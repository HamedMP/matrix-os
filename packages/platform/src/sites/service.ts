import { randomUUID } from 'node:crypto';
import {
    SITE_PUBLISH_TIMEOUT_MS,
    SITE_VIEWER_SESSION_TTL_MS, SiteAccessClaimSchema,
    SiteAccessLinkSummarySchema, SiteAccessLinksQuerySchema,
    SiteAccessLinksResponseSchema,
    SiteDeploymentSchema, SiteIdSchema, SiteMetadataSchema, SiteRecordSchema, SitePublishingSchema,
    SITE_DEFAULT_SOCIAL_IMAGE_PATHS, SITE_SOCIAL_IMAGE_TYPES, SiteSocialImagePathSchema, SiteSocialSettingsSchema, SiteSocialUpdateSchema,
    SiteSlugAvailabilityQuerySchema, SiteSlugAvailabilitySchema, classifySiteSlug, siteSlugSuggestionCandidates,
    type SiteAccessLinkSummary, type SiteRecord, type SiteSlugAvailability, type SiteSocialSettings,
} from '@matrix-os/contracts';
import type { PlatformDB } from '../db.js';
import type { CustomerVpsObjectStore } from '../customer-vps-r2.js';
import { SiteError, type SiteOwner, type SitesTable } from './types.js';
import { sql, type Selectable, type Updateable } from 'kysely';
import { siteOwnerPrefix, withSiteOwnerAdmission, siteOwnerCanServe } from './account-lifecycle.js';
import { assertCurrentPublishingRuntime, createPublishAdmission } from './publish-admission.js';
import { loadSiteAsset } from './asset-stream.js';
import {
    buildSiteViewerCookie, createSiteAccessSecret, hashSiteAccessSecret,
    readSiteViewerCookie, siteAccessSecretMatches,
} from './access-links.js';
import { packagePrivateSiteHtml } from './private-package.js';
import { MATRIX_TELEMETRY_EVENTS } from '@matrix-os/observability';
import { emitSiteTelemetry, type SiteTelemetryCapture } from './telemetry.js';
import { authorizeEmailViewerSession } from './email-viewer-sessions.js';
import { revokeSiteEmailAuthorityForTransition } from './email-invitations.js';
type Storage = Omit<CustomerVpsObjectStore, 'getObject'> & {
    getObject(key: string, options?: { signal?: AbortSignal }): Promise<{ body: unknown; etag?: string; contentLength?: number }>;
    deleteObject?(key: string, options?: {
        signal?: AbortSignal;
    }): Promise<void>;
};
/** Matches the contract's `versions` cap; the oldest inactive versions beyond it are dropped. */
const MAX_RETAINED_VERSIONS = 50;
const key = (owner: string, site: string, version: string, path: string) => `${siteOwnerPrefix(owner)}${site}/${version}/${path}`;
function ownership(db: PlatformDB, owner: SiteOwner) {
    return db.executor.selectFrom('public_sites').selectAll().where('owner_id', '=', owner.ownerId).where('machine_id', '=', owner.machineId).where('app_slug', '=', owner.appSlug);
}
async function project(db: PlatformDB, row: Selectable<SitesTable>, emailCapability?: () => Promise<boolean>): Promise<SiteRecord> {
    const versions = await db.executor.selectFrom('public_site_versions').select(['id', 'created_at']).where('site_id', '=', row.id).orderBy('created_at', 'desc').orderBy('id', 'desc').limit(MAX_RETAINED_VERSIONS).execute();
    const active = row.active_version ? await db.executor.selectFrom('public_site_versions').select('config').where('id', '=', row.active_version).where('site_id', '=', row.id).executeTakeFirst() : undefined;
    return SiteRecordSchema.parse({ id: row.id, appSlug: row.app_slug, title: row.title, description: row.description, slug: row.slug,
        url: `https://matrix.page/${row.slug ?? row.id}`, revision: row.revision, status: row.status, accessMode: row.access_mode,
        activeVersion: row.active_version, publicData: row.access_mode === 'public' && row.public_data_enabled_at != null,
        versions: versions.map(v => ({ id: v.id, createdAt: v.created_at })), config: active?.config ?? SitePublishingSchema.parse({}),
        ...(emailCapability ? { capabilities: { privateEmailInvitations: await emailCapability() } } : {}) });
}
/**
 * Raster image paths in a build. Postgres expands the file list and returns
 * only matching paths; the full `files` value is never sent to the platform.
 */
async function socialImageOptions(db: PlatformDB, siteId: string, versionId: string | null): Promise<string[]> {
    if (!versionId) return [];
    const result = await sql<{ path: string }>`SELECT entry->>'path' AS path
        FROM public_site_versions v CROSS JOIN LATERAL jsonb_array_elements(v.files) AS entry
        WHERE v.id = ${versionId} AND v.site_id = ${siteId} AND entry->>'contentType' IN (${sql.join([...SITE_SOCIAL_IMAGE_TYPES])})
        ORDER BY 1 LIMIT 200`.execute(db.executor);
    return result.rows.map(row => row.path).filter(path => SiteSocialImagePathSchema.safeParse(path).success);
}
function socialSettings(row: Selectable<SitesTable>, imageOptions: string[]): SiteSocialSettings {
    return SiteSocialSettingsSchema.parse({ title: row.social_title, description: row.social_description,
        imagePath: row.social_image_path, imageOptions });
}
function accessLinkSummary(row: import('./types.js').SiteAccessLinksTable, now = Date.now()): SiteAccessLinkSummary {
    const expired = Date.parse(row.claimed_at ? row.session_expires_at! : row.claim_expires_at) <= now;
    return SiteAccessLinkSummarySchema.parse({
        id: row.id,
        status: expired ? 'expired' : row.claimed_at ? 'claimed' : 'unclaimed',
        createdAt: row.created_at,
        claimExpiresAt: row.claim_expires_at,
        claimedAt: row.claimed_at,
        sessionExpiresAt: row.session_expires_at,
    });
}
/**
 * One-time links (spec 2690) are retired: existing links drain until their
 * claim/session expiry, but no site may newly enter `private_link`. A write that
 * repeats `private_link` for a site already in that mode keeps the current mode,
 * so legacy sites stay editable from older clients during the drain.
 */
function assertNoNewPrivateLink(requested: SiteRecord['accessMode'] | undefined, current: SiteRecord['accessMode'] | undefined) {
    if (requested === 'private_link' && current !== 'private_link')
        throw new SiteError('gone');
}
async function claimAlias(db: PlatformDB, siteId: string, slug: string | null | undefined) {
    if (!slug)
        return;
    await db.executor.insertInto('public_site_aliases').values({ slug, site_id: siteId }).onConflict(oc => oc.column('slug').doNothing()).execute();
    const claimed = await db.executor.selectFrom('public_site_aliases').selectAll().where('slug', '=', slug).executeTakeFirst();
    if (claimed?.site_id !== siteId)
        throw new SiteError('conflict');
}
export function createSitesService(options: {
    db: PlatformDB;
    storage?: Storage;
    env?: NodeJS.ProcessEnv;
    captureEvent?: SiteTelemetryCapture;
    emailCapability?: () => Promise<boolean>;
    emailSessionSecret?: string;
}) {
    const { db, storage } = options;
    const captureEvent = options.captureEvent;
    const env = options.env ?? process.env;
    // Share four long-lived transaction slots across publishing and public submissions.
    // One owner cannot queue lock waiters; lifecycle work retains pool capacity.
    const writeAdmission = createPublishAdmission();
    // Separate bounded management capacity keeps revocation available while
    // publication/submission slots are occupied, without queuing owner waiters.
    const managementAdmission = createPublishAdmission();
    const privateFrames = new Map<string, { expiresAt: number; value: Promise<string> }>();
    const PRIVATE_FRAME_CACHE_MAX = 4;
    const PRIVATE_FRAME_CACHE_TTL_MS = 5 * 60_000;
    async function get(owner: SiteOwner) { await db.ready; const row = await ownership(db, owner).executeTakeFirst(); return row ? project(db, row, options.emailCapability) : null; }
    async function resolve(reference: string, scoped = db) {
        await scoped.ready;
        const row = await scoped.executor.selectFrom('public_sites').selectAll().where(eb => eb.or([
            eb('id', '=', reference), eb('id', 'in', scoped.executor.selectFrom('public_site_aliases').select('site_id').where('slug', '=', reference)),
        ])).where('status', '=', 'published')
            .where(eb => eb.exists(eb.selectFrom('user_machines').select('machine_id')
                .whereRef('user_machines.machine_id', '=', 'public_sites.machine_id')
                .whereRef('user_machines.clerk_user_id', '=', 'public_sites.owner_id')
                .where('deleted_at', 'is', null).where('status', '!=', 'deleted')))
            .executeTakeFirst();
        return row && await siteOwnerCanServe(scoped, row.owner_id, env) ? project(scoped, row, options.emailCapability) : null;
    }
    async function deploy(owner: SiteOwner, input: unknown, publication: { deadlineAt?: number; signal?: AbortSignal } = {}) {
        const now = Date.now();
        const deadlineAt = publication.deadlineAt ?? now + SITE_PUBLISH_TIMEOUT_MS;
        if (!Number.isSafeInteger(deadlineAt) || deadlineAt > now + SITE_PUBLISH_TIMEOUT_MS)
            throw new SiteError('invalid_request');
        const check = () => {
            if (publication.signal?.aborted || Date.now() >= deadlineAt)
                throw new SiteError('unavailable');
        };
        check();
        return writeAdmission(owner.ownerId, () => deployAdmitted(owner, input, deadlineAt, check, publication.signal));
    }
    async function deployAdmitted(owner: SiteOwner, input: unknown, deadlineAt: number, check: () => void, callerSignal?: AbortSignal) {
        if (!storage)
            throw new SiteError('unavailable');
        const parsed = SiteDeploymentSchema.safeParse(input);
        if (!parsed.success)
            throw new SiteError('invalid_request');
        const request = parsed.data;
        if (request.accessMode === 'private_link') {
            // Cheap pre-check so a refused first publication reserves no inventory and
            // uploads no bytes; the locked check below remains authoritative.
            await db.ready;
            assertNoNewPrivateLink(request.accessMode, (await ownership(db, owner).select('access_mode').executeTakeFirst())?.access_mode);
        }
        if (request.accessMode === 'private_email' && !await options.emailCapability?.())
            throw new SiteError('unavailable');
        const version = randomUUID();
        const uploaded: string[] = [];
        let dropped: string[] = [];
        let activationCompleted = false;
        check();
        const timeout = AbortSignal.timeout(Math.max(1, Math.min(25000, deadlineAt - Date.now())));
        const uploadSignal = callerSignal ? AbortSignal.any([callerSignal, timeout]) : timeout;
        // Commit owner inventory before any external upload. A rolled-back first
        // publication must still block account erasure if its bytes cannot be checked.
        await withSiteOwnerAdmission(db, owner.ownerId, async (trx) => {
            check();
            await assertCurrentPublishingRuntime(trx, owner);
            await trx.executor.insertInto('public_sites').values({ id: randomUUID(), owner_id: owner.ownerId, machine_id: owner.machineId, app_slug: owner.appSlug,
                title: request.title, description: request.description, slug: null, revision: 0, status: 'unpublished',
                access_mode: 'public', active_version: null, created_at: new Date().toISOString(),
            }).onConflict(oc => oc.columns(['owner_id', 'machine_id', 'app_slug']).doNothing()).execute();
            check();
        }, env);
        try {
            let operation: 'first_publish' | 'update' | 'republish' = 'first_publish';
            let previousAccessMode: SiteRecord['accessMode'] | undefined;
            const result = await withSiteOwnerAdmission(db, owner.ownerId, async (trx) => {
                check(); // The owner lock may have consumed the remaining publication budget.
                await sql `SET LOCAL lock_timeout = '10s'`.execute(trx.executor);
                await sql `SET LOCAL statement_timeout = '10s'`.execute(trx.executor);
                await assertCurrentPublishingRuntime(trx, owner);
                check();
                const row = await ownership(trx, owner).forUpdate().executeTakeFirstOrThrow();
                operation = row.active_version
                    ? row.status === 'unpublished' ? 'republish' : 'update'
                    : 'first_publish';
                previousAccessMode = row.access_mode;
                check();
                if (request.baseRevision !== undefined && row.revision !== request.baseRevision)
                    throw new SiteError('conflict');
                assertNoNewPrivateLink(request.accessMode, row.access_mode);
                await claimAlias(trx, row.id, request.slug);
                check();
                const files = [];
                for (const file of request.files) {
                    check();
                    const bytes = Buffer.from(file.body, 'base64');
                    const objectKey = key(owner.ownerId, row.id, version, file.path);
                    uploaded.push(objectKey);
                    await storage.putObject(objectKey, bytes, { signal: uploadSignal });
                    check();
                    files.push({ path: file.path, contentType: file.contentType, bytes: bytes.length });
                }
                await trx.executor.insertInto('public_site_versions').values({ id: version, site_id: row.id, created_at: new Date().toISOString(), config: sql `${JSON.stringify(request.config)}::jsonb`, files: sql `${JSON.stringify(files)}::jsonb` }).execute();
                check();
                if (request.accessMode !== undefined && request.accessMode !== 'private_link'
                    && row.access_mode === 'private_link')
                    await trx.executor.deleteFrom('public_site_access_links').where('site_id', '=', row.id).execute();
                if (row.access_mode === 'private_email' && request.accessMode !== undefined
                    && request.accessMode !== 'private_email')
                    await revokeSiteEmailAuthorityForTransition(trx, row.id, owner.ownerId,
                        'mode_changed', request.accessMode);
                // Publishing a public link is the owner's opt-in to visitor data (2694).
                const publishedPublic = (request.accessMode ?? row.access_mode) === 'public';
                const changed = await trx.executor.updateTable('public_sites').set({ title: request.title, description: request.description,
                    ...(request.slug !== undefined ? { slug: request.slug } : {}),
                    ...(request.accessMode !== undefined ? { access_mode: request.accessMode } : {}),
                    public_data_enabled_at: publishedPublic ? row.public_data_enabled_at ?? new Date().toISOString() : null,
                    active_version: version, status: 'published', revision: row.revision + 1 }).where('id', '=', row.id).where('revision', '=', row.revision).returningAll().executeTakeFirst();
                check();
                if (!changed)
                    throw new SiteError('conflict');
                // Also keep the version this publish replaced: its readers may still be loading
                // assets, and after a rollback it can be the oldest one.
                const live = row.active_version ? [version, row.active_version] : [version];
                const removed = await trx.executor.deleteFrom('public_site_versions').where('site_id', '=', row.id)
                    .where('id', 'in', trx.executor.selectFrom('public_site_versions').select('id')
                        .where('site_id', '=', row.id).where('id', 'not in', live)
                        .orderBy('created_at', 'desc').orderBy('id', 'desc').offset(MAX_RETAINED_VERSIONS - live.length))
                    .returning(['id', 'files']).execute();
                dropped = removed.flatMap(old => old.files.map(file => key(owner.ownerId, row.id, old.id, file.path)));
                const result = await project(trx, changed, options.emailCapability);
                check(); // Roll back activation if any awaited DB work crossed the deadline.
                activationCompleted = true;
                return result;
            }, env);
            // Only after a confirmed commit, and detached so it cannot delay or fail a live publish.
            void removeObjects(dropped, 'dropped version');
            emitSiteTelemetry(captureEvent, MATRIX_TELEMETRY_EVENTS.MATRIX_PAGE_PUBLISHED,
                { access_mode: result.accessMode, operation }, owner.ownerId);
            if (operation !== 'first_publish' && previousAccessMode !== undefined && previousAccessMode !== result.accessMode)
                emitSiteTelemetry(captureEvent, MATRIX_TELEMETRY_EVENTS.MATRIX_PAGE_ACCESS_MODE_CHANGED,
                    { previous_access_mode: previousAccessMode, access_mode: result.accessMode }, owner.ownerId);
            return result;
        }
        catch (error) {
            // A completed callback may have committed even if its acknowledgement failed.
            // Preserve these owner-scoped bytes for account cleanup rather than risk live assets.
            if (!activationCompleted)
                await removeObjects(uploaded, 'candidate');
            throw error;
        }
    }
    /** Bounded and best-effort: never rejects. Leftovers stay under the owner prefix that account erasure lists. */
    async function removeObjects(objectKeys: string[], kind: 'candidate' | 'dropped version') {
        if (!storage?.deleteObject || !objectKeys.length) return;
        const signal = AbortSignal.timeout(5000);
        await Promise.all(objectKeys.map(async (objectKey) => {
            try {
                await storage.deleteObject!(objectKey, { signal });
            }
            catch (error) {
                console.warn(`[sites] ${kind} cleanup failed`, error instanceof Error ? error.name : 'UnknownError');
            }
        }));
    }
    async function mutate(owner: SiteOwner, revision: number | undefined, apply: (trx: PlatformDB, row: Selectable<SitesTable>) => Promise<Updateable<SitesTable>>) {
        return managementAdmission(owner.ownerId, () => withSiteOwnerAdmission(db, owner.ownerId, async (trx) => {
            await sql `SET LOCAL lock_timeout = '10s'`.execute(trx.executor);
            await sql `SET LOCAL statement_timeout = '10s'`.execute(trx.executor);
            await assertCurrentPublishingRuntime(trx, owner);
            const row = await ownership(trx, owner).forUpdate().executeTakeFirst();
            if (!row)
                throw new SiteError('not_found');
            if (revision !== undefined && row.revision !== revision)
                throw new SiteError('conflict');
            const changes = await apply(trx, row);
            const next = await trx.executor.updateTable('public_sites').set({ ...changes, revision: row.revision + 1 }).where('id', '=', row.id).where('revision', '=', row.revision).returningAll().executeTakeFirst();
            if (!next)
                throw new SiteError('conflict');
            return project(trx, next, options.emailCapability);
        }, env));
    }
    async function patch(owner: SiteOwner, input: unknown) {
        const parsed = SiteMetadataSchema.safeParse(input);
        if (!parsed.success)
            throw new SiteError('invalid_request');
        const request = parsed.data;
        if (request.accessMode === 'private_email' && !await options.emailCapability?.())
            throw new SiteError('unavailable');
        let previousAccessMode: SiteRecord['accessMode'] | undefined;
        const result = await mutate(owner, request.baseRevision, async (trx, row) => {
            previousAccessMode = row.access_mode;
            assertNoNewPrivateLink(request.accessMode, row.access_mode);
            await claimAlias(trx, row.id, request.slug);
            if (request.accessMode !== undefined && request.accessMode !== 'private_link'
                && row.access_mode === 'private_link')
                await trx.executor.deleteFrom('public_site_access_links').where('site_id', '=', row.id).execute();
            if (row.access_mode === 'private_email' && request.accessMode !== undefined
                && request.accessMode !== 'private_email')
                await revokeSiteEmailAuthorityForTransition(trx, row.id, owner.ownerId,
                    'mode_changed', request.accessMode);
            const { baseRevision: _, accessMode, ...changes } = request;
            // Leaving public mode drops the visitor-data opt-in; only publishing public records it again.
            return { ...changes, ...(accessMode !== undefined ? { access_mode: accessMode } : {}),
                ...(accessMode !== undefined && accessMode !== 'public' ? { public_data_enabled_at: null } : {}) };
        });
        const accessModeChanged = previousAccessMode !== undefined && previousAccessMode !== result.accessMode;
        emitSiteTelemetry(captureEvent, MATRIX_TELEMETRY_EVENTS.MATRIX_PAGE_SETTINGS_UPDATED,
            { access_mode: result.accessMode, access_mode_changed: accessModeChanged }, owner.ownerId);
        if (accessModeChanged) emitSiteTelemetry(captureEvent, MATRIX_TELEMETRY_EVENTS.MATRIX_PAGE_ACCESS_MODE_CHANGED,
            { previous_access_mode: previousAccessMode!, access_mode: result.accessMode }, owner.ownerId);
        return result;
    }
    async function social(owner: SiteOwner) {
        await db.ready;
        const row = await ownership(db, owner).executeTakeFirst();
        if (!row) throw new SiteError('not_found');
        return socialSettings(row, await socialImageOptions(db, row.id, row.active_version));
    }
    /**
     * Preview overrides are presentation-only, so they do not bump the site
     * revision (an open Share popover keeps working). Last write wins; the row
     * lock orders the image check against concurrent redeploys.
     */
    async function updateSocial(owner: SiteOwner, input: unknown) {
        const parsed = SiteSocialUpdateSchema.safeParse(input);
        if (!parsed.success) throw new SiteError('invalid_request');
        const request = parsed.data;
        return managementAdmission(owner.ownerId, () => withSiteOwnerAdmission(db, owner.ownerId, async (trx) => {
            await sql `SET LOCAL lock_timeout = '10s'`.execute(trx.executor);
            await sql `SET LOCAL statement_timeout = '10s'`.execute(trx.executor);
            await assertCurrentPublishingRuntime(trx, owner);
            const row = await ownership(trx, owner).forUpdate().executeTakeFirst();
            if (!row) throw new SiteError('not_found');
            const imageOptions = await socialImageOptions(trx, row.id, row.active_version);
            // Keeping the already-saved image is allowed even if a redeploy dropped it;
            // renders omit it until a build restores the file.
            if (request.imagePath !== null && request.imagePath !== row.social_image_path
                && !imageOptions.includes(request.imagePath)) throw new SiteError('invalid_request');
            const next = await trx.executor.updateTable('public_sites').set({ social_title: request.title,
                social_description: request.description, social_image_path: request.imagePath })
                .where('id', '=', row.id).returningAll().executeTakeFirstOrThrow();
            return socialSettings(next, imageOptions);
        }, env));
    }
    /**
     * Visibility, overrides and the active-build image share one PostgreSQL snapshot.
     * Null means `site` is stale: the caller must not render any of its metadata.
     */
    async function publicSocial(site: SiteRecord): Promise<{ title: string | null; description: string | null; imagePath: string | null } | null> {
        const result = await sql<{ social_title: string | null; social_description: string | null; image_path: string | null }>`
            SELECT s.social_title, s.social_description,
                (SELECT entry->>'path' FROM public_site_versions v
                    CROSS JOIN LATERAL jsonb_array_elements(v.files) AS entry
                    CROSS JOIN LATERAL (SELECT ARRAY[s.social_image_path, ${sql.join([...SITE_DEFAULT_SOCIAL_IMAGE_PATHS])}]::text[] AS paths) AS preferred
                    WHERE v.id = s.active_version AND v.site_id = s.id
                        AND entry->>'path' = ANY(preferred.paths)
                        AND entry->>'contentType' IN (${sql.join([...SITE_SOCIAL_IMAGE_TYPES])})
                    ORDER BY array_position(preferred.paths, entry->>'path') LIMIT 1) AS image_path
            FROM public_sites s WHERE s.id = ${site.id}
                AND s.status = 'published' AND s.access_mode = 'public'
                AND s.revision = ${site.revision}
                AND s.active_version IS NOT DISTINCT FROM ${site.activeVersion}`.execute(db.executor);
        const row = result.rows[0];
        return row ? { title: row.social_title, description: row.social_description, imagePath: row.image_path } : null;
    }
    async function unpublish(owner: SiteOwner, revision?: number) {
        const result = await mutate(owner, revision, async (trx, row) => {
            await trx.executor.deleteFrom('public_site_access_links').where('site_id', '=', row.id).execute();
            if (row.access_mode === 'private_email' && row.status === 'published')
                await revokeSiteEmailAuthorityForTransition(trx, row.id, owner.ownerId, 'unpublished');
            return { status: 'unpublished' };
        });
        emitSiteTelemetry(captureEvent, MATRIX_TELEMETRY_EVENTS.MATRIX_PAGE_UNPUBLISHED,
            { access_mode: result.accessMode }, owner.ownerId);
        return result;
    }
    async function rollback(owner: SiteOwner, versionId: string, revision?: number) {
        const result = await mutate(owner, revision, async (trx, row) => {
            const version = await trx.executor.selectFrom('public_site_versions').select('id').where('site_id', '=', row.id).where('id', '=', versionId).executeTakeFirst();
            if (!version)
                throw new SiteError('not_found');
            return { active_version: versionId, status: 'published' };
        });
        emitSiteTelemetry(captureEvent, MATRIX_TELEMETRY_EVENTS.MATRIX_PAGE_ROLLED_BACK,
            { access_mode: result.accessMode }, owner.ownerId);
        return result;
    }
    async function asset(reference: string, version: string, path: string) {
        if (!storage)
            throw new SiteError('unavailable');
        const site = await resolve(reference);
        if (!site)
            throw new SiteError('not_found');
        const row = await db.executor.selectFrom('public_site_versions').selectAll().where('site_id', '=', site.id).where('id', '=', version).executeTakeFirst();
        const file = row?.files.find(f => f.path === path);
        if (!row || !file)
            throw new SiteError('not_found');
        const ownerRow = await db.executor.selectFrom('public_sites').select('owner_id').where('id', '=', site.id).executeTakeFirst();
        if (!ownerRow)
            throw new SiteError('not_found');
        const body = await loadSiteAsset(signal => storage.getObject(key(ownerRow.owner_id, site.id, version, path), { signal }), file.bytes);
        return { body, contentType: file.contentType, site: { ...site, activeVersion: version, config: SitePublishingSchema.parse(row.config) } };
    }
    async function privateFrame(reference: string, version: string, path: string) {
        if (!storage)
            throw new SiteError('unavailable');
        const site = await resolve(reference);
        if (!site || site.accessMode === 'public' || site.activeVersion !== version)
            throw new SiteError('not_found');
        const cacheKey = `${site.id}:${version}:${path}`;
        const cached = privateFrames.get(cacheKey);
        if (cached && cached.expiresAt > Date.now()) {
            privateFrames.delete(cacheKey);
            privateFrames.set(cacheKey, cached);
            return cached.value;
        }
        if (cached) privateFrames.delete(cacheKey);
        const value = (async () => {
            const row = await db.executor.selectFrom('public_site_versions').select('files')
                .where('site_id', '=', site.id).where('id', '=', version).executeTakeFirst();
            if (!row || row.files.length < 1 || row.files.length > 200
                || row.files.reduce((sum, file) => sum + file.bytes, 0) > 10 * 1024 * 1024)
                throw new SiteError('unavailable');
            const owner = await db.executor.selectFrom('public_sites').select('owner_id').where('id', '=', site.id).executeTakeFirst();
            if (!owner) throw new SiteError('not_found');
            const loaded: Array<{ path: string; contentType: string; body: Buffer }> = new Array(row.files.length);
            let cursor = 0;
            await Promise.all(Array.from({ length: Math.min(8, row.files.length) }, async () => {
                while (true) {
                    const index = cursor++;
                    const file = row.files[index];
                    if (!file) return;
                    loaded[index] = { ...file, body: await loadSiteAsset(
                        signal => storage.getObject(key(owner.owner_id, site.id, version, file.path), { signal }), file.bytes) };
                }
            }));
            return packagePrivateSiteHtml(loaded, path);
        })();
        privateFrames.set(cacheKey, { expiresAt: Date.now() + PRIVATE_FRAME_CACHE_TTL_MS, value });
        while (privateFrames.size > PRIVATE_FRAME_CACHE_MAX) privateFrames.delete(privateFrames.keys().next().value!);
        try { return await value; }
        catch (error) { privateFrames.delete(cacheKey); throw error; }
    }
    async function admitted<T>(reference: string, work: (site: SiteRecord, trx: PlatformDB) => Promise<T>, cookieHeader?: string) {
        const initial = await resolve(reference);
        if (!initial)
            throw new SiteError('not_found');
        const ownerRow = await db.executor.selectFrom('public_sites').select('owner_id').where('id', '=', initial.id).executeTakeFirst();
        if (!ownerRow)
            throw new SiteError('not_found');
        return writeAdmission(ownerRow.owner_id, () => withSiteOwnerAdmission(db, ownerRow.owner_id, async (trx) => {
            const site = await resolve(reference, trx);
            if (!site)
                throw new SiteError('not_found');
            const locked = await trx.executor.selectFrom('public_sites').selectAll().where('id', '=', site.id).forUpdate().executeTakeFirst();
            if (!locked || locked.status !== 'published')
                throw new SiteError('not_found');
            const projected = await project(trx, locked, options.emailCapability);
            if (projected.accessMode === 'private_email') {
                if (!options.emailSessionSecret || !await options.emailCapability?.()
                    || !await authorizeEmailViewerSession(trx, projected.id, cookieHeader, options.emailSessionSecret))
                    throw new SiteError('not_found');
            }
            if (projected.accessMode === 'private_link') {
                const credential = readSiteViewerCookie(cookieHeader, projected.id);
                const link = credential ? await trx.executor.selectFrom('public_site_access_links').selectAll()
                    .where('id', '=', credential.linkId).where('site_id', '=', projected.id).executeTakeFirst() : undefined;
                if (!credential || !link?.claimed_at || !link.session_token_hash || !link.session_expires_at
                    || Date.parse(link.session_expires_at) <= Date.now()
                    || !siteAccessSecretMatches(credential.token, link.session_token_hash)) throw new SiteError('not_found');
            }
            return work(projected, trx);
        }, env));
    }
    async function authorizeCredential(reference: string, cookieHeader: string | undefined,
        readCredential: typeof readSiteViewerCookie, scoped = db) {
        const site = await resolve(reference, scoped);
        if (!site || site.accessMode === 'public') return site;
        if (site.accessMode !== 'private_link') return null;
        const credential = readCredential(cookieHeader, site.id);
        if (!credential) return null;
        const row = await scoped.executor.selectFrom('public_site_access_links').selectAll()
            .where('id', '=', credential.linkId).where('site_id', '=', site.id).executeTakeFirst();
        if (!row?.claimed_at || !row.session_token_hash || !row.session_expires_at
            || Date.parse(row.session_expires_at) <= Date.now()
            || !siteAccessSecretMatches(credential.token, row.session_token_hash)) return null;
        return site;
    }
    async function authorize(reference: string, cookieHeader?: string, scoped = db) {
        return authorizeCredential(reference, cookieHeader, readSiteViewerCookie, scoped);
    }
    async function listAccessLinks(owner: SiteOwner, input: unknown = {}) {
        const parsed = SiteAccessLinksQuerySchema.safeParse(input);
        if (!parsed.success) throw new SiteError('invalid_request');
        await db.ready;
        const site = await ownership(db, owner).executeTakeFirst();
        if (!site) throw new SiteError('not_found');
        let query = db.executor.selectFrom('public_site_access_links').selectAll()
            .where('site_id', '=', site.id);
        if (parsed.data.cursor) {
            const [createdAt, id] = parsed.data.cursor.split('|');
            query = query.where(sql<boolean>`(created_at, id) < (${createdAt}, ${id})`);
        }
        const rows = await query.orderBy('created_at', 'desc').orderBy('id', 'desc')
            .limit(parsed.data.limit + 1).execute();
        const page = rows.slice(0, parsed.data.limit);
        const last = page.at(-1);
        return SiteAccessLinksResponseSchema.parse({
            links: page.map(row => accessLinkSummary(row)),
            nextCursor: rows.length > parsed.data.limit && last ? `${last.created_at}|${last.id}` : null,
        });
    }
    /**
     * Retired (ENG-490): new one-time links can no longer be minted. The route and
     * client surface stay so older gateways receive a clean, generic 410 instead of
     * a crash; listing, revocation and claims of existing links keep working.
     */
    async function createAccessLink(_owner: SiteOwner, _input: unknown): Promise<never> {
        throw new SiteError('gone');
    }
    async function revokeAccessLink(owner: SiteOwner, linkId: string) {
        const id = SiteIdSchema.safeParse(linkId);
        if (!id.success) throw new SiteError('invalid_request');
        await managementAdmission(owner.ownerId, () => withSiteOwnerAdmission(db, owner.ownerId, async trx => {
            await assertCurrentPublishingRuntime(trx, owner);
            const site = await ownership(trx, owner).forUpdate().executeTakeFirst();
            if (!site) throw new SiteError('not_found');
            const deleted = await trx.executor.deleteFrom('public_site_access_links').where('site_id', '=', site.id)
                .where('id', '=', id.data).returning('id').executeTakeFirst();
            if (!deleted) throw new SiteError('not_found');
        }, env));
        emitSiteTelemetry(captureEvent, MATRIX_TELEMETRY_EVENTS.MATRIX_PAGE_LINK_REVOKED,
            { access_mode: 'private_link' }, owner.ownerId);
    }
    /**
     * Read-only friendly-path check for the owner's share UI. Aliases are public
     * routing data (matrix.page/<slug> resolves for anyone), so reporting `taken`
     * reveals nothing private. The write path still claims aliases atomically.
     */
    async function slugAvailability(owner: SiteOwner, input: unknown): Promise<SiteSlugAvailability> {
        const parsed = SiteSlugAvailabilityQuerySchema.safeParse(input);
        if (!parsed.success) throw new SiteError('invalid_request');
        const slug = parsed.data.slug;
        const local = classifySiteSlug(slug);
        if (local !== 'valid') return SiteSlugAvailabilitySchema.parse({ status: local, suggestions: [] });
        await db.ready;
        const own = await ownership(db, owner).select('id').executeTakeFirst();
        const candidates = siteSlugSuggestionCandidates(slug, owner.appSlug === slug ? [] : [owner.appSlug]);
        const claimed = await db.executor.selectFrom('public_site_aliases').select(['slug', 'site_id'])
            .where('slug', 'in', [slug, ...candidates]).execute();
        const takenByOthers = new Set(claimed.filter(row => row.site_id !== own?.id).map(row => row.slug));
        if (!takenByOthers.has(slug)) return SiteSlugAvailabilitySchema.parse({ status: 'available', suggestions: [] });
        return SiteSlugAvailabilitySchema.parse({
            status: 'taken',
            suggestions: candidates.filter(candidate => !takenByOthers.has(candidate)).slice(0, 2),
        });
    }
    async function claimAccessLink(reference: string, input: unknown) {
        const parsed = SiteAccessClaimSchema.safeParse(input);
        if (!parsed.success) throw new SiteError('invalid_request');
        const initial = await resolve(reference);
        if (!initial || initial.accessMode !== 'private_link') throw new SiteError('not_found');
        const ownerRow = await db.executor.selectFrom('public_sites').select('owner_id').where('id', '=', initial.id).executeTakeFirst();
        if (!ownerRow) throw new SiteError('not_found');
        const result = await managementAdmission(ownerRow.owner_id, () => withSiteOwnerAdmission(db, ownerRow.owner_id, async trx => {
            const current = await resolve(reference, trx);
            if (!current || current.id !== initial.id) throw new SiteError('not_found');
            const site = await trx.executor.selectFrom('public_sites').selectAll().where('id', '=', current.id).forUpdate().executeTakeFirst();
            if (!site || site.status !== 'published' || site.access_mode !== 'private_link') throw new SiteError('not_found');
            const link = await trx.executor.selectFrom('public_site_access_links').selectAll()
                .where('id', '=', parsed.data.linkId).where('site_id', '=', site.id).forUpdate().executeTakeFirst();
            if (!link || link.claimed_at || Date.parse(link.claim_expires_at) <= Date.now()
                || !siteAccessSecretMatches(parsed.data.token, link.claim_token_hash)) throw new SiteError('not_found');
            const sessionToken = createSiteAccessSecret();
            const claimedAt = new Date();
            const changed = await trx.executor.updateTable('public_site_access_links').set({
                claimed_at: claimedAt.toISOString(), session_token_hash: hashSiteAccessSecret(sessionToken),
                session_expires_at: new Date(claimedAt.getTime() + SITE_VIEWER_SESSION_TTL_MS).toISOString(),
            }).where('id', '=', link.id).where('claimed_at', 'is', null).returningAll().executeTakeFirst();
            if (!changed) throw new SiteError('not_found');
            return { cookie: buildSiteViewerCookie(site.id, link.id, sessionToken), link: accessLinkSummary(changed) };
        }, env));
        emitSiteTelemetry(captureEvent, MATRIX_TELEMETRY_EVENTS.MATRIX_PAGE_LINK_CLAIMED,
            { access_mode: 'private_link' }, ownerRow.owner_id);
        return result;
    }
    return { get, resolve, authorize, deploy, patch, unpublish, rollback, asset, privateFrame, admitted,
        listAccessLinks, createAccessLink, revokeAccessLink, claimAccessLink, slugAvailability, social, updateSocial, publicSocial };
}
export type SitesService = ReturnType<typeof createSitesService>;
