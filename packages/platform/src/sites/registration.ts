import type { SubstrateRegistry } from '../substrates/registry.js';
import type { Hono } from 'hono';
import type { Agent } from 'undici';
import { sql } from 'kysely';
import type { PlatformDB } from '../db.js';
import type { CustomerVpsObjectStore } from '../customer-vps-r2.js';
import { createSitesService } from './service.js';
import { createSiteManagementRoutes } from './management-routes.js';
import { createSitePublicRoutes } from './public-routes.js';
import { createSiteSubmissionTransport } from './submission-transport.js';
import { createSiteDataTransport } from './data-transport.js';
import type { SiteTelemetryCapture } from './telemetry.js';
import type { ClerkAuth } from '../clerk-auth.js';
import { MATRIX_PAGE_ORIGIN } from '../clerk-parties.js';
/** Allowlist mode (spec 2691 amendment): no mail delivery is part of readiness. */
export interface SiteEmailReadiness {
    edgeExchange: boolean;
    clerkSatellite: boolean;
    lifecycleWebhook: boolean;
}
const CLERK_WEBHOOK_SECRET = /^whsec_[A-Za-z0-9+/]{16,}={0,2}$/;
/**
 * Edge and Clerk-satellite state live outside Platform (a hand-deployed Worker,
 * Clerk dashboard + DNS), so an operator sets them after the documented checks.
 * The lifecycle webhook is derived: a signing secret and the account-deletion
 * runtime are both required for `/webhooks/clerk/users` to accept events.
 */
export function deriveSiteEmailReadiness(env: NodeJS.ProcessEnv, wiring: { accountDeletionWired: boolean }): SiteEmailReadiness {
    return {
        edgeExchange: env.MATRIX_PAGE_EMAIL_EDGE_VERIFIED === 'true',
        clerkSatellite: env.MATRIX_PAGE_EMAIL_CLERK_SATELLITE_VERIFIED === 'true',
        lifecycleWebhook: wiring.accountDeletionWired && CLERK_WEBHOOK_SECRET.test(env.CLERK_USER_WEBHOOK_SIGNING_SECRET ?? ''),
    };
}
/** Schema is read from the authoritative migration marker, not an env claim. */
export async function readSiteEmailCapability(db: PlatformDB, env: NodeJS.ProcessEnv, readiness: SiteEmailReadiness): Promise<boolean> {
    await db.ready;
    if (env.MATRIX_PAGE_EMAIL_INVITATIONS_ENABLED !== 'true'
        || !readiness.edgeExchange || !readiness.clerkSatellite || !readiness.lifecycleWebhook
        || !env.SITES_EDGE_SECRET || env.SITES_EDGE_SECRET.length < 32
        || env.SITES_EDGE_SECRET.trim() !== env.SITES_EDGE_SECRET
        || !/^sk_(?:live|test)_[A-Za-z0-9_-]{8,512}$/.test(env.CLERK_SECRET_KEY ?? '')
        || !/^pk_(?:live|test)_[A-Za-z0-9_-]{8,512}$/.test(env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY ?? '')
        || !env.ACCOUNT_DELETION_SECRET || Buffer.byteLength(env.ACCOUNT_DELETION_SECRET) < 32) return false;
    const marker = await sql<{ generation: number; fingerprint: string }>`
      SELECT generation, fingerprint FROM platform_schema_revisions WHERE scope = 'sites'`.execute(db.executor);
    // Email invitation tables arrived at generation 3. Later generations build
    // on that revision, so they have them too; a different generation-3
    // fingerprint is a branch that never ran the invitation migration.
    const revision = marker.rows[0];
    return revision !== undefined && (revision.generation > 3
        || (revision.generation === 3 && revision.fingerprint === 'public-app-sites-email-invitations-v3'));
}
export function registerSiteRoutes(app: Hono<any>, options: {
    db: PlatformDB;
    platformSecret: string;
    storage?: CustomerVpsObjectStore;
    edgeSecret?: string;
    edgePreviousSecret?: string;
    dispatcher?: Agent;
    env?: NodeJS.ProcessEnv;
    captureEvent?: SiteTelemetryCapture;
    emailReadiness?: SiteEmailReadiness;
    clerkAuth?: ClerkAuth;
    substrates?: SubstrateRegistry;
}) {
    if (!app || !options?.db || !options.platformSecret)
        throw new Error('Sites registration requires application, database, and platform secret');
    const emailCapability = () => readSiteEmailCapability(options.db, options.env ?? process.env,
        options.emailReadiness ?? { edgeExchange: false, clerkSatellite: false, lifecycleWebhook: false });
    const env = options.env ?? process.env;
    const service = createSitesService({ ...options, emailCapability,
        emailSessionSecret: env.ACCOUNT_DELETION_SECRET });
    app.route('/internal/containers/:handle/sites', createSiteManagementRoutes({ ...options, service, emailEnabled: emailCapability }));
    const { clerkAuth } = options;
    const email = clerkAuth && env.CLERK_SECRET_KEY && env.ACCOUNT_DELETION_SECRET
        ? { db: options.db, enabled: emailCapability, secret: env.ACCOUNT_DELETION_SECRET,
            clerkSecretKey: env.CLERK_SECRET_KEY, publishableKey: env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY,
            // Matrix.page viewers sign in on matrix.page; no other platform route takes those sign-ins.
            verify: (token: string) => clerkAuth.verify(token, { alsoFrom: [MATRIX_PAGE_ORIGIN] }) }
        : undefined;
    app.route('/public/sites', createSitePublicRoutes({ service, edgeSecret: options.edgeSecret,
        edgePreviousSecret: options.edgePreviousSecret, submit: createSiteSubmissionTransport(options),
        captureEvent: options.captureEvent, email, data: { transport: createSiteDataTransport(options), env: options.env } }));
}

/** Proxy-only deployments do not mount Sites; explicit Sites startup still validates its secret. */
export function registerSiteRoutesIfConfigured(
    app: Hono<any>, options: Parameters<typeof registerSiteRoutes>[1],
) {
    if (!options.platformSecret && (options.env ?? process.env).MATRIX_PUBLIC_SITES_ENABLED !== 'true') return;
    registerSiteRoutes(app, options);
}
