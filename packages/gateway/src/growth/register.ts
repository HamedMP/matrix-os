import type { Hono } from 'hono';
import type { Kysely } from 'kysely';
import { GROWTH_ERROR_MESSAGES, type MilestoneList } from '@matrix-os/contracts/growth';
import { requireRequestPrincipal } from '../request-principal.js';
import { growthUmbrellaOn } from './flags.js';
import { bootstrapGrowthMilestones, createMilestoneOutbox, type MilestoneOutbox } from './milestone-outbox.js';
import { loadGrowthPlatformClient, type GrowthPlatformClient } from './platform-client.js';
import { attachActivationDetector, createActivationDetector } from './activation-detector.js';
import type { TerminalAgentServices } from '../terminal-agent/services.js';
import { bodyLimit } from 'hono/body-limit';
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
  platform?: GrowthPlatformClient;
  /** Terminal agent services: the activation detector subscribes to their event hub (B2). */
  terminals?: Pick<TerminalAgentServices, 'events' | 'status' | 'inputActivity'> | null;
  log?: (message: string) => void;
}

function unavailable() {
  return { error: GROWTH_ERROR_MESSAGES.unavailable, code: 'unavailable' as const };
}

export async function registerGrowth(options: RegisterGrowthOptions): Promise<GatewayGrowth> {
  const env = options.env ?? process.env;
  const log = options.log ?? ((message: string) => console.warn(message));
  if (!growthUmbrellaOn(env) || !options.db) return { async close() {} };
  try {
    await bootstrapGrowthMilestones(options.db);
  } catch (error: unknown) {
    log(`[growth] milestone outbox bootstrap failed: ${error instanceof Error ? error.name : 'unknown'}`);
    return { async close() {} };
  }
  const milestones = createMilestoneOutbox({
    db: options.db, platform: options.platform ?? loadGrowthPlatformClient(env), log,
  });
  milestones.start();
  const detach = options.terminals ? attachActivationDetector(options.terminals.events, createActivationDetector({
    report: (report) => {
      void milestones.enqueue(report).catch((error: unknown) => {
        log(`[growth] milestone enqueue failed: ${error instanceof Error ? error.name : 'unknown'}`);
      });
    },
    evidence: {
      sentAt: (ref) => options.terminals?.status.sentAt?.(ref),
      lastInputAt: (ref) => options.terminals?.inputActivity.lastInputAt(ref),
    },
  }), log) : undefined;

  const owner = (c: Parameters<typeof requireRequestPrincipal>[0]) => {
    try {
      requireRequestPrincipal(c);
      return true;
    } catch (error: unknown) {
      void error;
      return false;
    }
  };

  // 81.5: the confirmed activation not yet celebrated. Never a celebration without a platform `firstTime`.
  options.app.get('/api/growth/celebration', async (c) => {
    if (!owner(c)) return c.json({ error: GROWTH_ERROR_MESSAGES.unauthorized, code: 'unauthorized' }, 401);
    try {
      return c.json({ celebration: await milestones.pendingCelebration() });
    } catch (error: unknown) {
      log(`[growth] celebration read failed: ${error instanceof Error ? error.name : 'unknown'}`);
      return c.json(unavailable(), 503);
    }
  });
  options.app.post('/api/growth/celebration/ack', bodyLimit({ maxSize: 2 * 1024,
    onError: (c) => c.json({ error: GROWTH_ERROR_MESSAGES.invalid_request, code: 'invalid_request' }, 400) }), async (c) => {
    if (!owner(c)) return c.json({ error: GROWTH_ERROR_MESSAGES.unauthorized, code: 'unauthorized' }, 401);
    try {
      await milestones.acknowledgeCelebration();
      return c.body(null, 204);
    } catch (error: unknown) {
      log(`[growth] celebration ack failed: ${error instanceof Error ? error.name : 'unknown'}`);
      return c.json(unavailable(), 503);
    }
  });

  options.app.get('/api/growth/milestones', async (c) => {
    if (!owner(c)) return c.json({ error: GROWTH_ERROR_MESSAGES.unauthorized, code: 'unauthorized' }, 401);
    try {
      const body: MilestoneList = await milestones.list();
      return c.json(body);
    } catch (error: unknown) {
      log(`[growth] milestone list failed: ${error instanceof Error ? error.name : 'unknown'}`);
      return c.json(unavailable(), 503);
    }
  });

  return {
    milestones,
    async close() {
      detach?.();
      await milestones.close();
    },
  };
}

/** Studio v2 composer entry (D18): mounts growth from `STUDIO_V2_MODULES`, closed in reverse order. */
export async function startGrowthStudio(ctx: StudioV2StartupContext): Promise<StudioV2ModuleHandle> {
  const growth = await registerGrowth({
    app: ctx.app, db: ctx.chatKysely, env: ctx.env as NodeJS.ProcessEnv, terminals: ctx.terminalAgents,
  });
  return { close: () => growth.close() };
}
