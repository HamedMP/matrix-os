import type { Hono } from 'hono';
import type { Kysely } from 'kysely';
import { GROWTH_ERROR_MESSAGES, type MilestoneList } from '@matrix-os/contracts/growth';
import { isRequestPrincipalError, readPrincipalRuntimeConfig, requireRequestPrincipal } from '../request-principal.js';
import { growthUmbrellaOn } from './flags.js';
import { bootstrapGrowthMilestones, createMilestoneOutbox, type MilestoneOutbox } from './milestone-outbox.js';
import { loadGrowthPlatformClient, type GrowthPlatformClient } from './platform-client.js';
import type { StudioV2ModuleHandle, StudioV2StartupContext } from '../server/studio-v2-startup.js';

/**
 * WS-16 gateway composition (spec 2793 §9): one call from `server.ts`, one
 * close in its shutdown path. With the Studio v2 growth umbrella off, or no
 * owner database, nothing is mounted and `close` is a no-op.
 */
export interface GatewayGrowth {
  /** Present when growth is on: the activation detector (B2) reports through it. */
  milestones?: MilestoneOutbox;
  close(): Promise<void>;
}

export interface RegisterGrowthOptions {
  app: Hono<any>;
  db: Kysely<any> | null;
  env?: NodeJS.ProcessEnv;
  ownerIds?: readonly string[];
  platform?: GrowthPlatformClient;
  log?: (message: string) => void;
}

function unavailable() {
  return { error: GROWTH_ERROR_MESSAGES.unavailable, code: 'unavailable' as const };
}

export async function registerGrowth(options: RegisterGrowthOptions): Promise<GatewayGrowth> {
  const env = options.env ?? process.env;
  const log = options.log ?? ((message: string) => console.warn(message));
  if (!growthUmbrellaOn(env)) return { async close() {} };
  // Growth is on but its storage is missing or failed: answer 503, never 404.
  const mountUnavailable = (): GatewayGrowth => {
    options.app.all('/api/growth/*', (c) => c.json(unavailable(), 503));
    return { async close() {} };
  };
  if (!options.db) {
    log('[growth] no database; growth routes answer 503');
    return mountUnavailable();
  }
  try {
    await bootstrapGrowthMilestones(options.db);
  } catch (error: unknown) {
    log(`[growth] milestone outbox bootstrap failed: ${error instanceof Error ? error.name : 'unknown'}`);
    return mountUnavailable();
  }
  const platform = options.platform ?? loadGrowthPlatformClient(env);
  const milestones = createMilestoneOutbox({ db: options.db, platform, log });
  milestones.start();

  const ownerIds = [...(options.ownerIds ?? []), env.MATRIX_USER_ID, env.MATRIX_CLERK_USER_ID]
    .filter((id): id is string => Boolean(id));
  const principalConfig = readPrincipalRuntimeConfig(env);
  options.app.get('/api/growth/milestones', async (c) => {
    c.header('Cache-Control', 'no-store');
    try {
      const principal = requireRequestPrincipal(c, principalConfig);
      if (!(ownerIds.length ? ownerIds.includes(principal.userId) : principal.source === 'dev-default')) {
        return c.json({ error: GROWTH_ERROR_MESSAGES.forbidden, code: 'forbidden' }, 403);
      }
    } catch (error: unknown) {
      if (!isRequestPrincipalError(error)) throw error;
      return c.json({ error: GROWTH_ERROR_MESSAGES.unauthorized, code: 'unauthorized' }, 401);
    }
    try {
      if (!platform) return c.json(unavailable(), 503);
      const [durable, local] = await Promise.all([platform.listOwnerMilestones(), milestones.list()]);
      const body: MilestoneList = { milestones: durable, recentConfirmations: local.milestones, pending: local.pending };
      return c.json(body);
    } catch (error: unknown) {
      log(`[growth] milestone list failed: ${error instanceof Error ? error.name : 'unknown'}`);
      return c.json(unavailable(), 503);
    }
  });

  return {
    milestones,
    async close() { await milestones.close(); },
  };
}

/** Studio v2 composer entry (D18): mounts growth from `STUDIO_V2_MODULES`, closed in reverse order. */
export async function startGrowthStudio(ctx: StudioV2StartupContext): Promise<StudioV2ModuleHandle> {
  const growth = await registerGrowth({ app: ctx.app, db: ctx.chatKysely, env: ctx.env as NodeJS.ProcessEnv, ownerIds: ctx.ownerId ? ctx.ownerIds : [] });
  return { close: () => growth.close() };
}
