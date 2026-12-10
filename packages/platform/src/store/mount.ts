import type { Env, Hono, MiddlewareHandler } from 'hono';
import type { Kysely } from 'kysely';
import type { PlatformCollaborationComposition } from '../collaboration/wiring.js';
import type { TeamOrgDatabase } from '../team/database.js';
import { readShareLinkDefaults } from '../team/share-link-defaults.js';
import type { PlatformDB } from '../db.js';
import { selectProvisionIdentityForClerkUser } from '../provisioning-identity.js';
import type { CustomerVpsObjectStore } from '../customer-vps-r2.js';
import { PLATFORM_FEATURE_FLAGS, resolveRuntimeSwitch, type RuntimeSwitch, type ServerFeatureFlags } from '../feature-flags/server-flags.js';
import { resolveStoreArtifacts } from './artifact-store.js';
import { createStoreChecksWorker } from './checks-worker.js';
import { STORE_PERMALINK_PATH } from './catalog-repository.js';
import { createStoreMachineRoutes, createStorePermalinkRoutes, createStoreRoutes } from './routes.js';
import type { StoreSigner } from './signing.js';
import { seedStoreFromBundledGallery } from './startup.js';
import { createRabbitTemplateRoutes, type StoreRabbitTemplateOptions } from './rabbit-template-routes.js';

/**
 * The Matrix Store rollout switch (spec 2786), evaluated for the platform, never per owner.
 *
 * | Configured, flag known | Cold start / missing flag | No key configured |
 * | --- | --- | --- |
 * | flag | closed | open (local development and self-hosting) |
 *
 * Closed: the public catalog, machine routes and checks worker answer `paused` or idle. Operator
 * review under /admin/store stays available so pending versions can still be decided or withdrawn.
 */
export const STORE_PLATFORM_SUBJECT = 'platform:matrix-store';
const STORE_SWITCH: RuntimeSwitch = { flag: PLATFORM_FEATURE_FLAGS.matrixStore, whenUnconfigured: true, whenUnknown: false };

export function createStoreSwitch(flags: ServerFeatureFlags | undefined): () => Promise<boolean> {
  return () => resolveRuntimeSwitch(flags, STORE_SWITCH, { distinctId: STORE_PLATFORM_SUBJECT });
}

/**
 * The Store's two mutation switches (spec 2786), evaluated for the computer's owner (their Clerk
 * user id), so a rollout can start with internal owners and either can be paused on its own:
 *
 * | Flag | Configured, flag known | Cold start / missing flag | No key configured |
 * | --- | --- | --- | --- |
 * | `matrix-store-install` | flag | closed | open |
 * | `matrix-store-publish` | flag | closed | open |
 *
 * Each also needs the Store switch above. The platform enforces them on the routes that hand out
 * an artifact or accept a submission, and tells each computer's gateway their state
 * (`GET .../store/switches`), which is what pauses the gateway's own install and publish routes.
 */
export interface StoreMutationSwitches {
  install(ownerId: string): Promise<boolean>;
  publish(ownerId: string): Promise<boolean>;
}
const INSTALL_SWITCH: RuntimeSwitch = { flag: PLATFORM_FEATURE_FLAGS.matrixStoreInstall, whenUnconfigured: true, whenUnknown: false };
const PUBLISH_SWITCH: RuntimeSwitch = { flag: PLATFORM_FEATURE_FLAGS.matrixStorePublish, whenUnconfigured: true, whenUnknown: false };

export function createStoreMutationSwitches(flags: ServerFeatureFlags | undefined, open: () => Promise<boolean> = createStoreSwitch(flags)): StoreMutationSwitches {
  const resolve = (runtimeSwitch: RuntimeSwitch) => async (ownerId: string) => await open() && await resolveRuntimeSwitch(flags, runtimeSwitch, { distinctId: ownerId });
  return { install: resolve(INSTALL_SWITCH), publish: resolve(PUBLISH_SWITCH) };
}

function pausedWhenClosed<E extends Env>(open: () => Promise<boolean>): MiddlewareHandler<E> {
  return async (c, next) => {
    // The kill list is a safety channel: it keeps serving while the Store is paused.
    if (c.req.method === 'GET' && c.req.path.endsWith('/kill-list')) return next();
    // A paused Store is an answer a computer must be able to read (both switches off), not an outage.
    if (c.req.method === 'GET' && c.req.path.endsWith('/store/switches')) return next();
    if (!await open()) return c.json({ error: 'paused' }, 503);
    await next();
  };
}

export function storeRabbitTemplatePolicy(
  clerkAuth: StoreRabbitTemplateOptions['clerkAuth'],
  collaboration: PlatformCollaborationComposition | undefined,
  shareDefaultsAvailable: boolean,
  env: NodeJS.ProcessEnv,
): StoreRabbitTemplateOptions {
  const organizations = collaboration && 'organizations' in collaboration ? collaboration.organizations : undefined;
  return {
    clerkAuth,
    readCreatorIdentity: (db, actorId, signal) => selectProvisionIdentityForClerkUser(db, actorId, env, signal),
    isCurrentMember: organizations ? (input) => organizations.projection.isCurrentMember(input) : undefined,
    readDefaults: shareDefaultsAvailable
      ? (trx, actorId) => readShareLinkDefaults(trx.kysely as unknown as Kysely<TeamOrgDatabase>, actorId)
      : undefined,
  };
}

const SEED_DRAIN_MS = 10_000;

/**
 * Mounts the public catalog, the permalink resolver and the machine routes, starts the checks
 * worker and seeds the bundled catalog. Mount before session routing: the machine routes
 * authenticate themselves and keep their own body limits (submissions carry encoded artifacts),
 * and the public routes are rate-limited. Returns the shutdown: it stops the worker and waits for
 * the first-party seed (bounded), so the seed never runs or logs after the app has shut down.
 */
export function mountMatrixStore<E extends Env>(app: Hono<E>, deps: {
  db: PlatformDB; edgeSecret?: string; platformSecret: string; sitesObjectStore?: CustomerVpsObjectStore;
  env: NodeJS.ProcessEnv; signer: StoreSigner | null; featureFlags?: ServerFeatureFlags;
  rabbitTemplates?: StoreRabbitTemplateOptions;
  /** How long shutdown waits for an unfinished seed (a database that never becomes ready). */
  seedDrainMs?: number;
}): () => Promise<void> {
  const open = createStoreSwitch(deps.featureFlags);
  const { signer } = deps;
  const keyring = signer ? [{ id: signer.keyId, publicKeyPem: signer.publicKeyPem }] : [];
  const artifacts = resolveStoreArtifacts(deps.sitesObjectStore, deps.env);
  const switches = createStoreMutationSwitches(deps.featureFlags, open);
  const templates = createRabbitTemplateRoutes({
    db: deps.db, platformSecret: deps.platformSecret, edgeSecret: deps.edgeSecret, env: deps.env,
    policy: deps.rabbitTemplates ?? {}, open, publishEnabled: switches.publish,
  });
  // These private routes need their own auth, cache headers and body limits.
  app.route('/api/store/v2', templates.creatorRoutes);
  app.route('/internal/containers/:handle/store', templates.machineRoutes);
  app.use('/api/store/v2/*', pausedWhenClosed<E>(open));
  app.use('/internal/containers/:handle/store/*', pausedWhenClosed<E>(open));
  app.route('/api/store/v2', createStoreRoutes({ db: deps.db, edgeSecret: deps.edgeSecret, cursorSecret: deps.platformSecret || undefined, keyring, killSigner: signer }));
  app.route('/internal/containers/:handle/store', createStoreMachineRoutes({ db: deps.db, platformSecret: deps.platformSecret, artifacts, signer, switches }));
  // Listing permalinks (`<app origin>/store/listing/<id>`): what Share copies resolves here.
  app.use(`${STORE_PERMALINK_PATH}/*`, pausedWhenClosed<E>(open));
  app.route('/store', createStorePermalinkRoutes({ db: deps.db, edgeSecret: deps.edgeSecret }));
  let stopping = false;
  // The platform database always carries its migration promise; a bare test fixture may not, and the
  // Store then mounts without seeding rather than failing the whole app's construction.
  const ready: Promise<unknown> | undefined = typeof deps.db?.ready?.then === 'function' ? deps.db.ready : undefined;
  if (!ready) console.warn('[store] first-party seed skipped', 'database not ready');
  const seeding: Promise<void> = !ready ? Promise.resolve() : ready
    .then(async () => { if (!stopping) await seedStoreFromBundledGallery(deps.db); })
    .catch((error: unknown) => { if (!stopping) console.warn('[store] first-party seed failed', error instanceof Error ? error.name : 'UnknownError'); });
  const worker = artifacts ? createStoreChecksWorker({ db: deps.db, artifacts, signer, enabled: open }) : null;
  return async () => {
    stopping = true;
    await worker?.stop();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const bound = new Promise<void>(resolve => { timer = setTimeout(resolve, deps.seedDrainMs ?? SEED_DRAIN_MS); });
    try { await Promise.race([seeding, bound]); }
    finally { clearTimeout(timer); }
  };
}
