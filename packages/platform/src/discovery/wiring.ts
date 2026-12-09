import type { Hono } from 'hono';
import type { Agent } from 'undici';
import type { PlatformDB } from '../db.js';
import type { SubstrateRegistry } from '../substrates/registry.js';
import { createDiscoveryRelay } from './relay.js';
import { createDiscoveryInternalRoutes, createDiscoveryPublicRoutes, PUBLIC_PREFIX, type DiscoveryCodeMailer } from './routes.js';
import { DiscoveryPublicStore } from './store.js';

export const DISCOVERY_SWEEP_MS = 60 * 60_000;

/**
 * Registers Discover's public-link routes on the platform (spec 2790 A3). One
 * line in main.ts. Returns a stop function for the hourly sweeper.
 */
export function registerDiscoveryPlatformRoutes(app: Hono<any>, options: {
  db: PlatformDB; platformSecret: string; env?: Readonly<Record<string, string | undefined>>;
  mailer?: DiscoveryCodeMailer | null; dispatcher?: Agent; substrates?: SubstrateRegistry;
}): () => void {
  const env = options.env ?? process.env;
  const store = new DiscoveryPublicStore(options.db, options.platformSecret);
  const relay = createDiscoveryRelay({ db: options.db, platformSecret: options.platformSecret, ...(options.dispatcher ? { dispatcher: options.dispatcher } : {}), ...(options.substrates ? { substrates: options.substrates } : {}) });
  const mailer = options.mailer ?? devCodeLogger(env);
  const routes = { db: options.db, platformSecret: options.platformSecret, store, relay, mailer, env };
  app.route(PUBLIC_PREFIX, createDiscoveryPublicRoutes(routes));
  app.route('/internal/containers/:handle/discovery', createDiscoveryInternalRoutes(routes));
  const timer = setInterval(() => {
    store.sweep(new Date()).catch((error: unknown) => console.warn('[discovery] sweep failed', error instanceof Error ? error.name : 'UnknownError'));
  }, DISCOVERY_SWEEP_MS);
  timer.unref?.();
  return () => clearInterval(timer);
}

/**
 * Local dev only, and only when explicitly asked (`MATRIX_DISCOVERY_DEV_CODE_LOG=1`):
 * prints the code so the flow can be tried without a mail provider. Refused in production.
 */
function devCodeLogger(env: Readonly<Record<string, string | undefined>>): DiscoveryCodeMailer | null {
  if (env.NODE_ENV === 'production' || env.MATRIX_DISCOVERY_DEV_CODE_LOG !== '1') return null;
  return {
    async sendCode({ code, slug }) {
      console.info(`[discovery] dev email code for link ${slug.slice(0, 6)}…: ${code}`);
    },
  };
}
